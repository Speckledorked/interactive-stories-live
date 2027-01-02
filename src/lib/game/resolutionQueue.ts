// src/lib/game/resolutionQueue.ts
// Async scene resolution: takes the ~150s AI-GM-plus-world-turn pipeline
// off the request path. Action submission enqueues a ResolutionJob and
// returns immediately; the job runs in its own invocation (the internal
// worker route, self-invoked over HTTP), and the UI follows along via the
// Pusher events resolveScene already broadcasts.
//
// Recovery model: there is no cron on this deployment target, so stuck
// jobs are recovered opportunistically by player traffic — the scene GET
// route calls recoverStaleJobs() best-effort. A lost kick re-kicks, a
// crashed RUNNING job returns to PENDING (up to MAX_ATTEMPTS), and the
// scene itself is always retryable because resolveScene reverts scene
// status on failure.

import { prisma } from '@/lib/prisma'
import { ResolutionJobStatus } from '@prisma/client'
import { reportError } from '@/lib/monitoring'
import { alertStuckJobs } from '@/lib/jobs/stuckJobAlert'
import { kickInternalWorker, internalJobSecret } from '@/lib/jobs/kickInternalWorker'
import { OutOfCreditError, outOfCredit, creditLeft } from '@/lib/ai/providerCredit'
import { classifyStaleJob as classifyStaleJobCore, runStaleJobRecovery } from '@/lib/jobs/staleJobRecovery'

// Re-exported for the many call sites that already import this from here
// (the internal-worker routes, the other job queues) — canonical home is
// now kickInternalWorker.ts, alongside the fetch mechanics that use it.
export { internalJobSecret }

export const MAX_ATTEMPTS = 3
// A RUNNING job older than this is presumed dead (resolveScene's own
// internal timeout is 150s; world turn adds more — 6 minutes is generous).
export const RUNNING_STALE_MS = 6 * 60 * 1000
// A PENDING job should be picked up within seconds of its kick; one this
// old means the kick was lost (network blip, cold start failure).
export const PENDING_STALE_MS = 45 * 1000

// What lastError holds while a job is only waiting for AI credit. Shown on the
// admin dashboard.
export const SAVED_TURN = 'Saved until there is AI credit'
const RESUME_BATCH = 10

// Long enough that the request which saved the action has queued its own job.
const UNANSWERED_MS = 15 * 1000

/** How a turn was asked for. */
export interface Asked {
  /** Do not wait for whoever has not acted. */
  force?: boolean
  /** This is the scene's last turn: it closes once the turn is told. */
  ending?: boolean
}

export interface EnqueueResult {
  jobId: string
  deduped: boolean
}

/**
 * Create (or reuse) the resolution job for a scene and kick the worker.
 * One live job per scene: if a PENDING/RUNNING job already exists, this
 * is a no-op returning it — double-submits and racing players collapse
 * onto the same job. What was asked for is added to that job, so a host
 * moving on, or a player ending the scene, is obeyed either way.
 *
 * Nothing is charged here. Players are charged once the turn has resolved
 * (processResolutionJob below), and checked before they act.
 */
export async function enqueueSceneResolution(
  campaignId: string,
  sceneId: string,
  asked: Asked = {}
): Promise<EnqueueResult> {
  const wants = { ...(asked.force && { force: true }), ...(asked.ending && { ending: true }) }
  const existing = await prisma.resolutionJob.findFirst({
    where: { sceneId, status: { in: ['PENDING', 'RUNNING'] } },
    select: { id: true },
  })
  if (existing) {
    // Only while it is still live. One that finished since has read what it
    // was asked already, so it needs a job of its own.
    const told = Object.keys(wants).length === 0 || (await prisma.resolutionJob.updateMany({
      where: { id: existing.id, status: { in: ['PENDING', 'RUNNING'] } }, data: wants,
    })).count > 0
    if (told) return { jobId: existing.id, deduped: true }
  }

  const job = await prisma.resolutionJob.create({
    data: { campaignId, sceneId, ...wants },
  })
  await kickJob(job.id)
  return { jobId: job.id, deduped: false }
}

/**
 * Hand the job to its own invocation via the internal worker route. See
 * kickInternalWorker.ts for the delivery/fallback mechanics — a non-OK
 * response or a failed delivery here falls back to processResolutionJob
 * inline (#120), since either means the job was never actually handed off
 * and its `attempts` counter never incremented.
 */
export async function kickJob(jobId: string): Promise<void> {
  await kickInternalWorker('/api/internal/resolve-job', { jobId }, () => processResolutionJob(jobId))
}

/**
 * The scene reopens as soon as its story is written, while the job behind it
 * is still billing and moving the world on. An action sent in that gap folds
 * onto a job that has already done its telling, so nothing answers it. Called
 * when a job finishes, and from scene traffic for any that were missed.
 *
 * A scene whose last job FAILED is left for a person to retry. Never throws.
 */
export async function answerWaitingActions(campaignId: string, waitingSinceMs = 0): Promise<void> {
  try {
    const waiting = await prisma.scene.findMany({
      where: {
        campaignId, status: 'AWAITING_ACTIONS', isPaused: false,
        playerActions: { some: { status: 'pending', createdAt: { lte: new Date(Date.now() - waitingSinceMs) } } },
      },
      orderBy: { id: 'asc' },
      select: { id: true },
    })
    for (const { id } of waiting) {
      const last = await prisma.resolutionJob.findFirst({
        where: { sceneId: id }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { status: true },
      })
      if (last && last.status !== 'COMPLETED') continue
      const { ExchangeManager } = await import('./exchange-manager')
      if (await new ExchangeManager(campaignId, id).canResolveExchange()) await enqueueSceneResolution(campaignId, id)
    }
  } catch (error) {
    console.error('Could not look for unanswered actions (non-critical):', error)
  }
}

/**
 * Put a job back to wait for credit, without using up one of its attempts,
 * and tell the players their turn is safe: the first time, and whenever they
 * were just told it was being answered.
 */
async function saveTurn(
  job: { id: string; campaignId: string; sceneId: string; lastError: string | null },
  started: boolean
): Promise<ProcessResult> {
  await prisma.resolutionJob.update({
    where: { id: job.id },
    data: { status: 'PENDING', lastError: SAVED_TURN, attempts: { decrement: 1 } },
  })
  if (started || job.lastError !== SAVED_TURN) {
    try {
      const { default: PusherServer } = await import('@/lib/realtime/pusher-server')
      const { campaignChannel } = await import('@/lib/realtime/channels')
      await PusherServer()?.trigger(campaignChannel(job.campaignId), 'scene:turn-saved', { sceneId: job.sceneId })
    } catch (error) {
      console.error('Could not announce a saved turn (non-critical):', error)
    }
  }
  return { status: 'saved' }
}

/** Whether any turn in this campaign is waiting for credit. */
export async function hasSavedTurn(campaignId: string): Promise<boolean> {
  const saved = await prisma.resolutionJob.findFirst({
    where: { campaignId, status: 'PENDING', lastError: SAVED_TURN },
    select: { id: true },
  })
  return saved !== null
}

/**
 * Once there is credit again, answer every saved turn in every campaign,
 * whether or not anyone is looking at it. Never throws.
 */
export async function resumeSavedTurns(): Promise<void> {
  try {
    const saved = await prisma.resolutionJob.findMany({
      where: { status: 'PENDING', lastError: SAVED_TURN },
      orderBy: { createdAt: 'asc' },
      select: { id: true },
      take: RESUME_BATCH,
    })
    if (saved.length === 0) return
    if ((await creditLeft()) === null || (await outOfCredit())) return
    await Promise.all(saved.map(({ id }) => kickJob(id)))
  } catch (error) {
    console.error('Could not resume saved turns (non-critical):', error)
  }
}

export interface ProcessResult {
  status: 'completed' | 'failed' | 'retry_scheduled' | 'skipped' | 'saved'
  error?: string
}

/**
 * Run one job to completion. Atomic claim (PENDING → RUNNING) means
 * concurrent kicks and recovery sweeps can all call this safely — only
 * one caller wins. On failure the job returns to PENDING while attempts
 * remain (recovery traffic re-kicks it), else FAILED. Scene-state safety
 * is resolveScene's own job: it reverts the scene to AWAITING_ACTIONS
 * and broadcasts scene:resolution-failed internally.
 */
export async function processResolutionJob(jobId: string): Promise<ProcessResult> {
  const claimed = await prisma.resolutionJob.updateMany({
    where: { id: jobId, status: 'PENDING' },
    data: { status: 'RUNNING', startedAt: new Date(), attempts: { increment: 1 } },
  })
  if (claimed.count === 0) {
    return { status: 'skipped' }
  }

  // The claim above already flipped this row to RUNNING. A failure reading
  // it back (a transient DB blip, not a missing row) must not leave that
  // claimed row stranded — with no catch here it would sit RUNNING,
  // unexplained, for a full RUNNING_STALE_MS before recovery even notices
  // it (#120). Best-effort revert to PENDING so ordinary recovery retries
  // it immediately instead.
  let job: Awaited<ReturnType<typeof prisma.resolutionJob.findUnique>>
  try {
    job = await prisma.resolutionJob.findUnique({ where: { id: jobId } })
  } catch (error) {
    console.error(`Failed to read back claimed resolution job ${jobId}:`, error)
    await prisma.resolutionJob.update({ where: { id: jobId }, data: { status: 'PENDING' } }).catch(e => console.error('Failed to revert stranded claim:', e))
    return { status: 'retry_scheduled', error: error instanceof Error ? error.message : String(error) }
  }
  if (!job) return { status: 'skipped' }

  try {
    if (await outOfCredit()) return await saveTurn(job, false)
    const { resolveScene } = await import('./sceneResolver')
    const { runWorldTurnIfDue } = await import('./worldTurn')

    await resolveScene(job.campaignId, job.sceneId, job.force, job.ending)
    // Settle this turn now rather than at scene end, so a scene that is
    // never ended is still paid for. Never throws.
    const { chargeForSceneResolution } = await import('./resolutionBilling')
    await chargeForSceneResolution(job.campaignId, job.sceneId)
    // Paced by in-game time: only runs when the fiction has actually
    // advanced far enough since the last world turn (see tick/pacing.ts).
    await runWorldTurnIfDue(job.campaignId)

    const done = await prisma.resolutionJob.update({
      where: { id: jobId },
      data: { status: 'COMPLETED', finishedAt: new Date(), lastError: null },
      select: { ending: true },
    })
    console.log(`✅ Resolution job ${jobId} completed`)
    // Read now and not before the turn, since it may have been asked for while
    // the turn was being told. Whoever acted meanwhile gets their answer first.
    if (done.ending) {
      const { endScene } = await import('./sceneEnding')
      if (!(await endScene(job.campaignId, job.sceneId))) {
        await enqueueSceneResolution(job.campaignId, job.sceneId, { force: true, ending: true })
      }
    }
    await answerWaitingActions(job.campaignId)
    return { status: 'completed' }
  } catch (error) {
    if (error instanceof OutOfCreditError) return await saveTurn(job, true)
    const message = error instanceof Error ? error.message : String(error)
    const retryable = job.attempts < MAX_ATTEMPTS
    await prisma.resolutionJob.update({
      where: { id: jobId },
      data: {
        status: retryable ? 'PENDING' : 'FAILED',
        lastError: message.slice(0, 1000),
        ...(retryable ? {} : { finishedAt: new Date() }),
      },
    }).catch(e => console.error('Failed to record job failure:', e))
    console.error(`❌ Resolution job ${jobId} attempt ${job.attempts} failed:`, message)
    if (!retryable) {
      await reportError('resolution-job-failed', error, {
        jobId, campaignId: job.campaignId, sceneId: job.sceneId, attempts: job.attempts,
      })
    }
    return retryable ? { status: 'retry_scheduled', error: message } : { status: 'failed', error: message }
  }
}

// ---------------------------------------------------------------------------
// Opportunistic recovery (pure decision + traffic-driven sweep)
// ---------------------------------------------------------------------------

export interface JobForRecovery {
  id: string
  status: ResolutionJobStatus
  attempts: number
  updatedAt: Date
  startedAt: Date | null
}

export type RecoveryDecision = 'kick' | 'reset_and_kick' | 'fail' | 'wait'

/** Pure: what to do with one live job during a recovery sweep. */
export function classifyStaleJob(job: JobForRecovery, nowMs: number): RecoveryDecision {
  return classifyStaleJobCore(job, nowMs, {
    pendingStaleMs: PENDING_STALE_MS,
    runningStaleMs: RUNNING_STALE_MS,
    maxAttempts: MAX_ATTEMPTS,
  })
}

/**
 * Best-effort recovery of this campaign's stuck jobs, piggybacked on
 * scene GET traffic (players staring at a stuck scene are refreshing —
 * that's the retry loop). Never throws.
 */
export async function recoverStaleJobs(campaignId: string): Promise<void> {
  await runStaleJobRecovery(campaignId, {
    model: prisma.resolutionJob,
    thresholds: { pendingStaleMs: PENDING_STALE_MS, runningStaleMs: RUNNING_STALE_MS, maxAttempts: MAX_ATTEMPTS },
    label: 'Resolution job',
    abandonContext: 'resolution-job-abandoned',
    kick: kickJob,
  })
  await answerWaitingActions(campaignId, UNANSWERED_MS)
}

/**
 * Global counterpart to recoverStaleJobs: recovery above only looks at ONE
 * campaign's jobs and only runs when someone requests that campaign's
 * scene. A job stuck in a campaign nobody is currently looking at has no
 * traffic to trigger that — this scans across ALL campaigns and fires a
 * one-time alert (see lib/jobs/stuckJobAlert.ts), piggybacked on the
 * internal worker route so it runs on any real app usage.
 */
export async function sweepGloballyStuckResolutionJobs(): Promise<void> {
  await alertStuckJobs(prisma.resolutionJob as any, 'resolution-job-stuck')
}

// "Update this world": everything an older world is missing, one step to a
// worker run, so it carries on after the admin has closed the page. A step
// that fails is noted and the rest still happen.
//
// A step can also wait (for a wiki to be read). The job then sits PENDING and
// is looked at again when the import gets somewhere or an admin looks at it.

import { prisma } from '@/lib/prisma'
import { alertStuckJobs } from '@/lib/jobs/stuckJobAlert'
import { runStaleJobRecovery } from '@/lib/jobs/staleJobRecovery'
import { recoverStaleLoreJobs } from '@/lib/lore/loreQueue'
import { recoverStaleReseedJobs } from '@/lib/lore/reseedQueue'
import { NotificationService } from '@/lib/notifications/notification-service'
import { kickWorldUpdate } from './kick'
import { missingFrom } from './missing'
import { runStep, StepProblem, type StepsJson } from './run'
import { STEP_LABELS, UPDATE_STEPS, type UpdateStep, type WorldUpdateView } from './steps'

/** A step whose worker died this often is given up on, not the whole update. */
const TRIES_PER_STEP = 2
const THRESHOLDS = { pendingStaleMs: 10_000, runningStaleMs: 6 * 60_000, maxAttempts: 6 }
const LIVE = { in: ['PENDING', 'RUNNING'] as Array<'PENDING' | 'RUNNING'> }

const json = (steps: UpdateStep[]) => steps as unknown as StepsJson

/** How long the page goes on offering to retry a failure nobody has acted on. */
const RETRY_OFFERED_MS = 7 * 24 * 60 * 60 * 1000

const latest = (campaignId: string) => prisma.worldUpdateJob.findFirst({ where: { campaignId }, orderBy: { createdAt: 'desc' } })

/** What a job set out to do and how each part went. One that died has failed at whatever it had not done. */
function stepsOf(job: { status: string; steps: unknown }): UpdateStep[] {
  const steps = job.steps as UpdateStep[]
  return job.status !== 'FAILED' ? steps : steps.map((s) => (s.state === 'waiting' ? { key: s.key, state: 'failed', note: 'It was cut off.', again: true } : s))
}

export async function worldUpdateView(campaignId: string): Promise<WorldUpdateView> {
  let last = await latest(campaignId)
  if (last?.status === 'PENDING' || last?.status === 'RUNNING') {
    await recoverStaleLoreJobs(campaignId)
    await recoverStaleReseedJobs(campaignId)
    await runStaleJobRecovery(campaignId, {
      model: prisma.worldUpdateJob, thresholds: THRESHOLDS, label: 'World update', abandonContext: 'world-update-abandoned', kick: kickWorldUpdate,
    })
    last = await latest(campaignId)
  }
  const live = last?.status === 'PENDING' || last?.status === 'RUNNING'
  const steps = last ? stepsOf(last) : []
  const retry = !live && steps.some((s) => s.state === 'failed' && s.again)
  const { missing, prompt } = live ? { missing: [], prompt: true } : await missingFrom(campaignId)
  return {
    missing, retry,
    prompt: prompt || (retry && Date.now() - (last!.finishedAt ?? last!.updatedAt).getTime() < RETRY_OFFERED_MS),
    // Imports and sitters are the worker's own notes.
    job: last && { live, steps: steps.map(({ key, state, note, again }) => ({ key, state, note, again })), finishedAt: last.finishedAt?.toISOString() ?? null },
  }
}

export type StartResult = 'started' | 'running' | 'nothing' | 'seeding'

/** `retry`: only what failed last time and could work now, with whatever is built on it. */
export async function startWorldUpdate(campaignId: string, userId: string, retry = false): Promise<StartResult> {
  let keys = (await missingFrom(campaignId)).missing
  if (retry) {
    const last = await latest(campaignId)
    const failed = new Set(last ? stepsOf(last).filter((s) => s.state === 'failed' && s.again).map((s) => s.key) : [])
    if (failed.has('lore')) failed.add('world')
    if (failed.has('world')) failed.add('map')
    keys = UPDATE_STEPS.filter((key) => failed.has(key))
  }
  if (keys.length === 0) return 'nothing'
  const started = await prisma.$transaction(async (tx) => {
    // Two presses at once must not make two updates.
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`world-update:${campaignId}`}))::text`
    const campaign = await tx.campaign.findUnique({ where: { id: campaignId }, select: { pendingWorldSeed: true } })
    if (campaign?.pendingWorldSeed) return 'seeding' as const
    if (await tx.worldUpdateJob.count({ where: { campaignId, status: LIVE } }) > 0) return 'running' as const
    return tx.worldUpdateJob.create({
      data: { campaignId, startedBy: userId, steps: json(keys.map((key) => ({ key, state: 'waiting' }))) }, select: { id: true },
    })
  })
  if (typeof started === 'string') return started
  await kickWorldUpdate(started.id)
  return 'started'
}

/** Whoever pressed the button may have long since closed the page. Never throws. */
async function tell(job: { campaignId: string; startedBy: string }, steps: UpdateStep[]): Promise<void> {
  try {
    const campaign = await prisma.campaign.findUnique({ where: { id: job.campaignId }, select: { title: true } })
    const failed = steps.filter((s) => s.state === 'failed')
    await NotificationService.createNotification({
      type: 'WORLD_EVENT', userId: job.startedBy, campaignId: job.campaignId,
      title: failed.length === 0 ? 'Your world is up to date' : 'Part of your world update did not work',
      message: failed.length === 0
        ? `${campaign?.title ?? 'Your world'} now has everything the game can add to it.`
        : `${failed.map((s) => `${STEP_LABELS[s.key]}: ${s.note}`).join(' ')}${failed.some((s) => s.again) ? ' You can try again from the campaign page.' : ''}`,
      actionUrl: `/campaigns/${job.campaignId}`,
    })
  } catch (error) {
    console.error('Could not say how a world update went:', error)
  }
}

export type RunResult = 'completed' | 'continued' | 'waiting' | 'skipped'

/** Do the next step. The atomic claim means any number of kicks are safe. */
export async function processWorldUpdate(jobId: string): Promise<RunResult> {
  const claimed = await prisma.worldUpdateJob.updateMany({
    where: { id: jobId, status: 'PENDING' }, data: { status: 'RUNNING', startedAt: new Date(), attempts: { increment: 1 } },
  })
  if (claimed.count === 0) return 'skipped'
  const job = await prisma.worldUpdateJob.findUnique({ where: { id: jobId } })
  if (!job) return 'skipped'

  const steps = job.steps as unknown as UpdateStep[]
  const at = steps.findIndex((s) => s.state === 'waiting')
  if (at >= 0) {
    try {
      if (job.attempts > TRIES_PER_STEP) throw new Error('It kept being cut off')
      const outcome = await runStep(job.campaignId, steps[at])
      if ('more' in outcome) {
        steps[at] = { ...steps[at], ...outcome.more }
        await prisma.worldUpdateJob.update({ where: { id: jobId }, data: { status: 'PENDING', attempts: 0, steps: json(steps) } })
        if (outcome.now) await kickWorldUpdate(jobId)
        return 'waiting'
      }
      steps[at] = { key: steps[at].key, state: 'done', note: outcome.note }
    } catch (error) {
      console.error(`World update ${jobId}: "${steps[at].key}" failed, going on without it:`, error)
      const problem = error instanceof StepProblem ? error : null
      steps[at] = { key: steps[at].key, state: 'failed', note: problem?.message ?? 'Something went wrong on the way.', again: problem?.again ?? true }
      await prisma.worldUpdateJob.update({ where: { id: jobId }, data: { lastError: `${steps[at].key}: ${error instanceof Error ? error.message : error}`.slice(0, 1000) } })
    }
  }

  if (!steps.some((s) => s.state === 'waiting')) {
    await prisma.worldUpdateJob.update({ where: { id: jobId }, data: { status: 'COMPLETED', finishedAt: new Date(), steps: json(steps) } })
    await tell(job, steps)
    return 'completed'
  }
  await prisma.worldUpdateJob.update({ where: { id: jobId }, data: { status: 'PENDING', attempts: 0, steps: json(steps) } })
  await kickWorldUpdate(jobId)
  return 'continued'
}

/** See resolutionQueue.sweepGloballyStuckResolutionJobs. */
export async function sweepGloballyStuckWorldUpdates(): Promise<void> {
  await alertStuckJobs(prisma.worldUpdateJob as any, 'world-update-stuck')
}

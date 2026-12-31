// src/lib/lore/loreQueue.ts
// Async lore import: a paste, a URL fetch, or a whole wiki crawl can take
// anywhere from under a second to a couple of minutes, so importing runs
// off the request path exactly like scene resolution does (see
// lib/game/resolutionQueue.ts, which this mirrors). Creating a
// LoreImportJob returns immediately; the job runs in its own invocation of
// the internal worker route, and the admin UI polls job status.
//
// Recovery model: same as resolutionQueue — no cron on this deployment
// target, so stuck jobs are recovered opportunistically by admin traffic
// polling job status.

import { prisma } from '@/lib/prisma'
import type { LoreImportJob, LoreImportJobStatus } from '@prisma/client'
import { reportError } from '@/lib/monitoring'
import { runLoreImport } from './loreImportService'
import { WIKI_PAGES_BEFORE_RESEED } from './limits'
import { clearPendingWorldSeed } from './reseedWorld'
import { settleAfterImport } from '@/lib/game/worldIdentity'
import { kickReseedJob } from './reseedQueue'
import { wakeWorldUpdate } from '@/lib/game/worldUpdate/kick'
import { alertStuckJobs } from '@/lib/jobs/stuckJobAlert'
import { kickInternalWorker } from '@/lib/jobs/kickInternalWorker'
import { classifyStaleJob as classifyStaleJobCore, runStaleJobRecovery } from '@/lib/jobs/staleJobRecovery'

export const MAX_ATTEMPTS = 3
// A wiki crawl can legitimately run for minutes; a RUNNING job older than
// this is presumed dead rather than just slow.
export const RUNNING_STALE_MS = 8 * 60 * 1000
export const PENDING_STALE_MS = 45 * 1000
// How long one worker run keeps starting new batches. The route allows 300s;
// the gap is room for a slow last batch.
export const STAGE_BUDGET_MS = 180 * 1000

/**
 * Kick off (or reuse) the import job's worker invocation. Callers create
 * the LoreImportJob row themselves (via prisma.loreImportJob.create, from
 * the API route that also validates the request body) — this just hands
 * an already-created job to the worker. A non-OK response or a failed
 * delivery falls back to processLoreImportJob inline (see
 * kickInternalWorker.ts) — previously this file only handled a thrown
 * delivery error, silently swallowing a non-OK response (e.g. a rotated
 * INTERNAL_JOB_SECRET); this brings it in line with resolutionQueue.ts's
 * kickJob, which already had both (#120).
 */
export async function kickLoreImportJob(jobId: string): Promise<void> {
  await kickInternalWorker('/api/internal/process-lore-import', { jobId }, () => processLoreImportJob(jobId))
}

export interface ProcessResult {
  status: 'completed' | 'continued' | 'failed' | 'retry_scheduled' | 'skipped'
  error?: string
}

/**
 * Run one job to completion. Atomic claim (PENDING → RUNNING) means
 * concurrent kicks and recovery sweeps can all call this safely — only one
 * caller wins.
 */
export async function processLoreImportJob(jobId: string): Promise<ProcessResult> {
  const claimed = await prisma.loreImportJob.updateMany({
    where: { id: jobId, status: 'PENDING' },
    data: { status: 'RUNNING', startedAt: new Date(), attempts: { increment: 1 } },
  })
  if (claimed.count === 0) {
    return { status: 'skipped' }
  }

  const job = await prisma.loreImportJob.findUnique({ where: { id: jobId } })
  if (!job) return { status: 'skipped' }

  // A retry with no saved page list re-runs the source from scratch, so
  // clear whatever the failed attempt stored. A wiki crawl that got as far
  // as choosing its pages resumes from pagesDone and keeps everything.
  if (job.attempts > 1 && !(job.plannedPages?.length > 0)) {
    await prisma.loreEntry.deleteMany({ where: { jobId } })
  }

  try {
    const outcome = await runLoreImport(job, Date.now() + STAGE_BUDGET_MS)

    if (outcome.status === 'more') {
      if (needsReseed(job) && outcome.pagesDone >= WIKI_PAGES_BEFORE_RESEED) {
        await startAutoReseed(job)
      }
      // attempts counts failures in a row, and this run succeeded.
      await prisma.loreImportJob.update({
        where: { id: jobId },
        data: { status: 'PENDING', attempts: 0, lastError: null },
      })
      await kickNextStage(jobId)
      await wakeWorldUpdate(job.campaignId)
      return { status: 'continued' }
    }

    await prisma.loreImportJob.update({
      where: { id: jobId },
      data: { status: 'COMPLETED', finishedAt: new Date(), lastError: null, plannedPages: [], pageKinds: {} },
    })
    console.log(`✅ Lore import job ${jobId} completed`)

    if (needsReseed(job)) await startAutoReseed(job)
    else if (job.autoReseedOnComplete) {
      await settleAfterImport(job.campaignId).catch((e) => console.error('Reading attributes from the finished import failed:', e))
    }
    await wakeWorldUpdate(job.campaignId)

    return { status: 'completed' }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const retryable = job.attempts < MAX_ATTEMPTS
    await prisma.loreImportJob.update({
      where: { id: jobId },
      data: {
        status: retryable ? 'PENDING' : 'FAILED',
        lastError: message.slice(0, 1000),
        ...(retryable ? {} : { finishedAt: new Date() }),
      },
    }).catch(e => console.error('Failed to record lore import job failure:', e))
    console.error(`❌ Lore import job ${jobId} attempt ${job.attempts} failed:`, message)
    if (!retryable) {
      await wakeWorldUpdate(job.campaignId)
      await reportError('lore-import-job-failed', error, {
        jobId, campaignId: job.campaignId, sourceType: job.sourceType, attempts: job.attempts,
      })
      // A permanently failed creation-time import unlocks the campaign on
      // its provisional world rather than holding players hostage.
      if (needsReseed(job)) {
        await clearPendingWorldSeed(job.campaignId).catch(e =>
          console.error('Failed to clear pendingWorldSeed after failed import:', e)
        )
      }
    }
    return retryable ? { status: 'retry_scheduled', error: message } : { status: 'failed', error: message }
  }
}

type ReseedFlags = Pick<LoreImportJob, 'autoReseedOnComplete' | 'reseedStartedAt'>

/** Is this import still the one responsible for the campaign's play lock? */
function needsReseed(job: ReseedFlags): boolean {
  return job.autoReseedOnComplete && !job.reseedStartedAt
}

/**
 * Campaigns created WITH a lore source become their canon world here: the
 * imported lore replaces the provisional generated world (see
 * lib/lore/reseedWorld.ts). Runs as its own ReseedJob rather than inline,
 * because its AI calls don't fit in whatever time this run has left.
 * releasesPlayLock means that job's own ending, good or bad, unlocks the
 * campaign.
 */
async function startAutoReseed(job: LoreImportJob): Promise<void> {
  try {
    // Marked first: if the next step fails, the lock is released below and
    // later runs of this crawl must not keep stopping to try again.
    await prisma.loreImportJob.update({ where: { id: job.id }, data: { reseedStartedAt: new Date() } })
    const reseedJob = await prisma.reseedJob.create({
      data: { campaignId: job.campaignId, releasesPlayLock: true },
    })
    await kickReseedJob(reseedJob.id)
  } catch (reseedError) {
    console.error(`❌ Failed to start auto-reseed for lore import ${job.id}:`, reseedError)
    await reportError('lore-auto-reseed-failed', reseedError, {
      jobId: job.id, campaignId: job.campaignId,
    })
    // Release the lock directly so a failed kick can't strand the campaign.
    await clearPendingWorldSeed(job.campaignId).catch(e =>
      console.error('Failed to clear pendingWorldSeed:', e)
    )
  }
}

const STAGE_KICK_RETRY_MS = 2000

/**
 * Hand the rest of a crawl to a fresh worker run. Unlike kickLoreImportJob
 * there is no inline fallback: this run has already spent its time. One
 * retry, then the job waits as PENDING for recoverStaleLoreJobs.
 */
async function kickNextStage(jobId: string): Promise<void> {
  const kick = (onFailed?: () => Promise<unknown>) =>
    kickInternalWorker('/api/internal/process-lore-import', { jobId }, onFailed)
  await kick(async () => {
    await new Promise(resolve => setTimeout(resolve, STAGE_KICK_RETRY_MS))
    await kick()
  })
}

// ---------------------------------------------------------------------------
// Opportunistic recovery (pure decision + traffic-driven sweep)
// ---------------------------------------------------------------------------

export interface JobForRecovery {
  id: string
  status: LoreImportJobStatus
  attempts: number
  updatedAt: Date
  startedAt: Date | null
}

export type RecoveryDecision = 'kick' | 'reset_and_kick' | 'fail' | 'wait'

/** Pure: what to do with one live job during a recovery sweep. */
export function classifyStaleLoreJob(job: JobForRecovery, nowMs: number): RecoveryDecision {
  return classifyStaleJobCore(job, nowMs, {
    pendingStaleMs: PENDING_STALE_MS,
    runningStaleMs: RUNNING_STALE_MS,
    maxAttempts: MAX_ATTEMPTS,
  })
}

/**
 * Best-effort recovery of this campaign's stuck lore import jobs,
 * piggybacked on the admin lore-list GET (an admin watching a stuck import
 * is the retry loop). Never throws.
 */
export async function recoverStaleLoreJobs(campaignId: string): Promise<void> {
  await runStaleJobRecovery<JobForRecovery & ReseedFlags>(campaignId, {
    model: prisma.loreImportJob,
    thresholds: { pendingStaleMs: PENDING_STALE_MS, runningStaleMs: RUNNING_STALE_MS, maxAttempts: MAX_ATTEMPTS },
    label: 'Lore import job',
    abandonContext: 'lore-import-job-abandoned',
    kick: kickLoreImportJob,
    extraSelect: { autoReseedOnComplete: true, reseedStartedAt: true },
    // An abandoned creation-time job must release the play lock, or
    // the campaign stays unplayable with nothing left running.
    onAbandon: async (job) => {
      if (needsReseed(job)) await clearPendingWorldSeed(campaignId)
    },
  })
}

/**
 * Global counterpart to recoverStaleLoreJobs — see
 * resolutionQueue.sweepGloballyStuckResolutionJobs for why this exists
 * separately from the per-campaign sweep above.
 */
export async function sweepGloballyStuckLoreJobs(): Promise<void> {
  await alertStuckJobs(prisma.loreImportJob as any, 'lore-import-job-stuck')
}

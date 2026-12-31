// Apart from queue.ts so the lore import can wake an update without either
// importing the other.

import { prisma } from '@/lib/prisma'
import { kickInternalWorker } from '@/lib/jobs/kickInternalWorker'

export async function kickWorldUpdate(jobId: string): Promise<void> {
  await kickInternalWorker('/api/internal/process-world-update', { jobId })
}

/** An import has got somewhere: an update may have been waiting for it. Never throws. */
export async function wakeWorldUpdate(campaignId: string): Promise<void> {
  try {
    const job = await prisma.worldUpdateJob.findFirst({ where: { campaignId, status: 'PENDING' }, select: { id: true } })
    if (job) await kickWorldUpdate(job.id)
  } catch (error) {
    console.error('Waking the world update failed (it is picked up again when an admin looks):', error)
  }
}

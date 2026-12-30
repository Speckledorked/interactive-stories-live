import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/lib/prisma', () => {
  const model = () => ({ updateMany: vi.fn(), findUnique: vi.fn(), findFirst: vi.fn() })
  return { prisma: { character: model(), nPC: model(), quest: { findFirst: vi.fn() } } }
})
vi.mock('@/lib/ai/imageGeneration', () => ({
  buildPortraitPrompt: vi.fn().mockReturnValue('a prompt'),
  generatePortraitImage: vi.fn(),
}))
vi.mock('@/lib/ai/moderation', () => ({ moderatePlayerText: vi.fn() }))
vi.mock('@/lib/blob/portraitStorage', () => ({ uploadPortrait: vi.fn(), deletePortrait: vi.fn() }))
vi.mock('@/lib/jobs/kickInternalWorker', () => ({ kickInternalWorker: vi.fn() }))

import { prisma } from '@/lib/prisma'
import { buildPortraitPrompt, generatePortraitImage } from '@/lib/ai/imageGeneration'
import { moderatePlayerText } from '@/lib/ai/moderation'
import { deletePortrait, uploadPortrait } from '@/lib/blob/portraitStorage'
import { kickInternalWorker } from '@/lib/jobs/kickInternalWorker'
import { generatePortrait, paintCurrentQuestGiver, requestPortrait } from '../portraits'
import { portraitState, PORTRAIT_STALE_MS } from '../portraitTypes'

const db = prisma as any
const wren = {
  campaignId: 'camp1', name: 'Wren', pronouns: 'she/her', appearance: 'Tall, grey-eyed', description: 'A thief',
  portraitUrl: null, portraitStatus: 'PENDING', campaign: { universe: 'Grimdark' },
}

beforeEach(() => {
  vi.resetAllMocks()
  db.character.updateMany.mockResolvedValue({ count: 1 })
  db.nPC.updateMany.mockResolvedValue({ count: 1 })
  ;(moderatePlayerText as any).mockResolvedValue({ flagged: false, categories: [] })
  ;(generatePortraitImage as any).mockResolvedValue({ imageBuffer: Buffer.from('x'), contentType: 'image/webp' })
  ;(uploadPortrait as any).mockResolvedValue('https://blob.example/new.webp')
})

describe('requestPortrait', () => {
  it('starts the worker once the row is claimed', async () => {
    expect(await requestPortrait('character', 'c1')).toBe(true)
    expect(kickInternalWorker).toHaveBeenCalledWith(
      '/api/internal/generate-portrait', { kind: 'character', id: 'c1' }, expect.any(Function)
    )
  })

  it('spends nothing when the claim is refused', async () => {
    db.nPC.updateMany.mockResolvedValue({ count: 0 })
    expect(await requestPortrait('npc', 'n1')).toBe(false)
    expect(kickInternalWorker).not.toHaveBeenCalled()
  })
})

describe('generatePortrait', () => {
  it('paints from appearance, stores it and clears the old file', async () => {
    db.character.findUnique.mockResolvedValue({ ...wren, portraitUrl: 'https://blob.example/old.webp' })
    await generatePortrait('character', 'c1')
    expect(buildPortraitPrompt).toHaveBeenCalledWith(expect.objectContaining({ looks: 'Tall, grey-eyed' }))
    expect(db.character.updateMany).toHaveBeenCalledWith({
      where: { id: 'c1' },
      data: { portraitUrl: 'https://blob.example/new.webp', portraitStatus: 'READY' },
    })
    expect(deletePortrait).toHaveBeenCalledWith('https://blob.example/old.webp')
  })

  it.each([
    ['flagged', { flagged: true, categories: ['sexual'] }],
    ['unchecked', { flagged: false, categories: [], unavailable: true }],
  ])('never sends %s text to be painted', async (_label, verdict) => {
    db.character.findUnique.mockResolvedValue(wren)
    ;(moderatePlayerText as any).mockResolvedValue(verdict)
    await generatePortrait('character', 'c1')
    expect(generatePortraitImage).not.toHaveBeenCalled()
    expect(db.character.updateMany).toHaveBeenCalledWith({ where: { id: 'c1' }, data: { portraitStatus: 'FAILED' } })
  })

  it('keeps the old portrait when a repaint fails', async () => {
    db.nPC.findUnique.mockResolvedValue({ ...wren, portraitUrl: 'https://blob.example/old.webp' })
    ;(generatePortraitImage as any).mockRejectedValue(new Error('down'))
    await generatePortrait('npc', 'n1')
    expect(db.nPC.updateMany).toHaveBeenCalledWith({ where: { id: 'n1' }, data: { portraitStatus: 'FAILED' } })
    expect(deletePortrait).not.toHaveBeenCalled()
  })

  it('ignores a repeat delivery after it has finished', async () => {
    db.character.findUnique.mockResolvedValue({ ...wren, portraitStatus: 'READY' })
    await generatePortrait('character', 'c1')
    expect(generatePortraitImage).not.toHaveBeenCalled()
  })
})

describe('paintCurrentQuestGiver', () => {
  it('only considers a discovered NPC who was never painted', async () => {
    db.quest.findFirst.mockResolvedValue({ givenByNpcId: 'n1' })
    db.nPC.findFirst.mockResolvedValue(null)
    await paintCurrentQuestGiver('camp1')
    expect(db.nPC.findFirst.mock.calls[0][0].where).toEqual({
      id: 'n1', campaignId: 'camp1', isDiscovered: true, portraitStatus: 'NONE',
    })
    expect(kickInternalWorker).not.toHaveBeenCalled()
  })

  it('paints them', async () => {
    db.quest.findFirst.mockResolvedValue({ givenByNpcId: 'n1' })
    db.nPC.findFirst.mockResolvedValue({ id: 'n1' })
    await paintCurrentQuestGiver('camp1')
    expect(kickInternalWorker).toHaveBeenCalledTimes(1)
  })

  it('does nothing for a quest nobody gave', async () => {
    db.quest.findFirst.mockResolvedValue({ givenByNpcId: null })
    await paintCurrentQuestGiver('camp1')
    expect(db.nPC.findFirst).not.toHaveBeenCalled()
  })
})

describe('portraitState', () => {
  it('reports a lost request as failed, so a waiting page stops waiting', () => {
    const now = Date.now()
    const row = { portraitUrl: null, portraitStatus: 'PENDING' }
    expect(portraitState({ ...row, portraitRequestedAt: new Date(now) }, now).status).toBe('PENDING')
    expect(portraitState({ ...row, portraitRequestedAt: new Date(now - PORTRAIT_STALE_MS - 1) }, now).status).toBe('FAILED')
  })
})

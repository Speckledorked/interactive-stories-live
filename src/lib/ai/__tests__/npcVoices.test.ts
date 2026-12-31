import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/lib/prisma', () => ({ prisma: { nPC: { findMany: vi.fn(), updateMany: vi.fn() }, campaign: { findUnique: vi.fn(async () => ({ universe: 'Harrow' })) } } }))
vi.mock('../provider', () => ({ chatApiKey: () => 'k', usingGateway: () => true }))
vi.mock('../chatCompletion', () => ({ callChatCompletion: vi.fn() }))
vi.mock('../cost-tracker', () => ({ recordAICost: vi.fn(async () => {}), estimateTokenCount: () => 1 }))

import { prisma } from '@/lib/prisma'
import { callChatCompletion } from '../chatCompletion'
import { giveVoices } from '../npcVoices'

const npc = (id: string, name: string, importance = 1, voice: string | null = null) => ({ id, name, importance, voice, description: null, goals: null })
const answer = (voices: object[]) =>
  vi.mocked(callChatCompletion).mockResolvedValue({ ok: true, content: JSON.stringify({ voices }), usage: {} } as any)

describe('giveVoices', () => {
  beforeEach(() => vi.clearAllMocks())

  it('gives one to whoever the scene named and whoever matters, and never replaces one', async () => {
    vi.mocked(prisma.nPC.findMany).mockResolvedValue([npc('q', 'Queen Ysa', 5), npc('v', 'Vane', 4, 'Slow. Formal.'), npc('p', 'Pip'), npc('x', 'Nobody Yet')] as any)
    answer([{ name: 'pip', voice: 'All in a rush.' }, { name: 'Vane', voice: 'Different now.' }, { name: 'Queen Ysa', voice: 7 }])
    await giveVoices('c1', 'Pip waves.')
    const prompt = vi.mocked(callChatCompletion).mock.calls[0][0].userPrompt
    expect(prompt.indexOf('- Pip')).toBeLessThan(prompt.indexOf('- Queen Ysa'))
    expect(prompt).toContain('Vane: Slow. Formal.')
    expect(prompt).not.toContain('Nobody Yet')
    expect(vi.mocked(prisma.nPC.updateMany).mock.calls).toEqual([[{ where: { id: 'p', voice: null }, data: { voice: 'All in a rush.' } }]])
  })

  it('costs nothing once everybody has one', async () => {
    vi.mocked(prisma.nPC.findMany).mockResolvedValue([npc('v', 'Vane', 4, 'Slow.')] as any)
    await giveVoices('c1', 'Vane nods.')
    expect(callChatCompletion).not.toHaveBeenCalled()
  })
})

// How a war started, from the first grievance to the declaration, against
// real Postgres. Opt-in:
//
//   RUN_DB_TESTS=1 npx vitest run eventTrace.liveDb

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { persistWorldEvents } from '../tick/worldEventLog'
import type { WorldChange } from '../tick/types'
import { simTurn } from '../turnClock'
import { loadWarOrigins } from '../warOrigins'

let userId = ''
vi.mock('@/lib/auth', () => ({ getUser: async () => ({ userId }) }))
import { GET } from '@/app/api/campaigns/[id]/world-chronicle/[eventId]/route'

const describeIfDb = process.env.RUN_DB_TESTS === '1' ? describe : describe.skip

describeIfDb('tracing a war (real database)', () => {
  let campaignId: string
  let ash: { id: string; name: string }
  let vale: { id: string; name: string }
  let hidden: { id: string; name: string }
  let gate: { id: string; name: string }

  const change = (on: { id: string; name: string }, field: string, over: Partial<WorldChange> = {}): WorldChange => ({
    entityType: 'FACTION', entityId: on.id, entityName: on.name, campaignId, field,
    previousValue: 'before', newValue: 'after', reason: 'GM only', significant: true, importance: 'NORMAL', ...over,
  })
  const save = (turn: number, ...changes: WorldChange[]) => persistWorldEvents(campaignId, simTurn(turn), changes)
  const find = (type: string, targetId: string) => prisma.worldEvent.findFirstOrThrow({ where: { campaignId, type, targetId } })
  const trace = async (eventId: string) => {
    const response = await GET(new NextRequest('http://localhost/x'), { params: { id: campaignId, eventId } })
    return { status: response.status, body: await response.json() }
  }

  beforeAll(async () => {
    campaignId = (await prisma.campaign.create({ data: { title: 'Trace Test', aiSystemPrompt: 'test', initialWorldSeed: 'test' } })).id
    userId = (await prisma.user.create({ data: { email: `trace-${campaignId}@test.invalid`, password: 'x' } })).id
    await prisma.campaignMembership.create({ data: { campaignId, userId, role: 'PLAYER' } })
    const faction = (name: string, isDiscovered = true) => prisma.faction.create({ data: { campaignId, name, isDiscovered } })
    ;[ash, vale, hidden] = [await faction('Ashcrown'), await faction('House Vale'), await faction('The Unseen', false)]
    gate = await prisma.location.create({ data: { campaignId, name: 'Ashen Gate', isDiscovered: true } })

    await save(1, change(ash, 'goal', { newValue: 'EXPAND' }))
    await save(2, change(ash, 'ambitionCommitted'))
    await save(6,
      change(ash, 'ambitionResolved', { newValue: 'succeeded', relatedIds: ['clock1'] }),
      change(vale, 'territoryContested', { relatedIds: [gate.id, ash.id] }))
    await save(8, change(ash, 'warDeclared', { relatedIds: [vale.id, gate.id] }))
    // Bookkeeping in the middle of a chain: no sentence, but no dead end.
    await save(9,
      change(vale, 'warJoined', { relatedIds: [ash.id, vale.id] }),
      change(ash, 'beliefVector'),
      change(ash, 'goal', { newValue: 'CONSOLIDATE', causes: [{ type: 'faction.beliefVector', target: [ash.id] }] }))
    // A hidden hand, with something behind it that nobody may learn through it.
    await save(10, change(vale, 'stability', { previousValue: '60', newValue: '30', causes: [] }))
    await save(11, change(hidden, 'warJoined', { causes: [{ type: 'faction.stability', target: [vale.id] }] }))
    await save(12, change(vale, 'debt', { causes: [{ type: 'faction.warJoined', target: [hidden.id] }] }))
  })
  afterAll(async () => {
    await prisma.campaign.delete({ where: { id: campaignId } }).catch(() => {})
    await prisma.user.delete({ where: { id: userId } }).catch(() => {})
    await prisma.$disconnect()
  })

  it('goes back to the first cause, in order, naming both sides', async () => {
    const { body } = await trace((await find('faction.warDeclared', ash.id)).id)
    expect(body.involving).toEqual(['House Vale', 'Ashen Gate'])
    expect(body.causes.map((s: any) => s.turnNumber)).toEqual([1, 2, 6, 6])
    expect(body.causes.at(-1)).toMatchObject({ involving: ['Ashen Gate'] })
    expect(body.effects.map((s: any) => s.turnNumber)).toContain(9)
    expect(JSON.stringify(body)).not.toContain('GM only')
  })

  it('steps through bookkeeping rather than stopping at it', async () => {
    const goal = await prisma.worldEvent.findFirstOrThrow({ where: { campaignId, type: 'faction.goal', newValue: 'CONSOLIDATE' } })
    const { body } = await trace(goal.id)
    expect(body.causes.map((s: any) => s.turnNumber)).toContain(8)
  })

  it('ends at what is hidden, and says nothing about it', async () => {
    expect((await trace((await find('faction.debt', vale.id)).id)).body).toEqual({ involving: [], causes: [], effects: [] })
    expect((await trace((await find('faction.warJoined', hidden.id)).id)).status).toBe(404)
    const seen = JSON.stringify((await trace((await find('faction.stability', vale.id)).id)).body)
    expect(seen).not.toContain('Unseen')
  })

  it('links once however often a turn is replayed', async () => {
    const links = () => prisma.worldEventCause.count({ where: { event: { campaignId } } })
    const before = await links()
    await save(8, change(ash, 'warDeclared', { relatedIds: [vale.id, gate.id] }))
    expect(await links()).toBe(before)
  })

  it('tells the storyteller how the war began', async () => {
    const origins = await loadWarOrigins(campaignId, [
      { id: 'w1', attackerFactionId: ash.id, defenderFactionId: vale.id, startedTurn: 8 },
    ])
    expect(origins.get('w1')).toContain('Ashcrown has set its sights on new ground.')
    expect(origins.get('w1')).toContain('(Ashen Gate)')
  })
})

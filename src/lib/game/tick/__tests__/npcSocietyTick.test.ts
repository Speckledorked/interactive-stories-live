// src/lib/game/tick/__tests__/npcSocietyTick.test.ts
// Phase 9 NPC society: pure decision functions for individual-level ties
// and joint schemes, derived from faction-level politics.

import { describe, it, expect } from 'vitest'
import { decideNpcSocialTie, decideJointScheme } from '../npcSocietyTick'
import { isActingPhase } from '../npcTick'

describe('decideNpcSocialTie', () => {
  it('makes colleagues in the same faction allies, regardless of faction-level relationship', () => {
    expect(decideNpcSocialTie({ factionId: 'f1' }, { factionId: 'f1' }, 'NEUTRAL')).toBe('ALLY')
    expect(decideNpcSocialTie({ factionId: 'f1' }, { factionId: 'f1' }, 'RIVAL')).toBe('ALLY')
  })

  it('inherits the tie from differing factions\' relationship', () => {
    expect(decideNpcSocialTie({ factionId: 'f1' }, { factionId: 'f2' }, 'RIVAL')).toBe('RIVAL')
    expect(decideNpcSocialTie({ factionId: 'f1' }, { factionId: 'f2' }, 'ALLY')).toBe('ALLY')
    expect(decideNpcSocialTie({ factionId: 'f1' }, { factionId: 'f2' }, 'NEUTRAL')).toBe('NEUTRAL')
  })

  it('is NEUTRAL when either NPC has no faction affiliation', () => {
    expect(decideNpcSocialTie({ factionId: null }, { factionId: 'f2' }, 'RIVAL')).toBe('NEUTRAL')
    expect(decideNpcSocialTie({ factionId: 'f1' }, { factionId: null }, 'ALLY')).toBe('NEUTRAL')
    expect(decideNpcSocialTie({ factionId: null }, { factionId: null }, 'NEUTRAL')).toBe('NEUTRAL')
  })
})

describe('decideJointScheme', () => {
  // isActingPhase is a stable hash of the npc id, not random — find a real
  // turn where both test NPCs land on "acting" simultaneously, the same
  // way the tick handler discovers convergence.
  function findConvergentTurn(idA: string, idB: string): number {
    for (let t = 0; t < 200; t++) {
      if (isActingPhase(idA, t) && isActingPhase(idB, t)) return t
    }
    throw new Error('no convergent turn found in range — pick different test ids')
  }

  const a = { id: 'npc-a', name: 'Lord Kessler', goals: 'secure the harbor trade' }
  const b = { id: 'npc-b', name: 'Captain Vane', goals: 'protect the docks' }

  it('spawns a scheme when both allies converge on the acting phase', () => {
    const turn = findConvergentTurn(a.id, b.id)
    const decision = decideJointScheme(a, b, turn, false)
    expect(decision.shouldSpawn).toBe(true)
    expect(decision.name).toContain('Lord Kessler')
    expect(decision.name).toContain('Captain Vane')
    expect(decision.maxTicks).toBeGreaterThan(0)
  })

  it('keeps both NPCs\' goals out of everything a player can read', () => {
    // Clocks default to isHidden: false, so description and consequence
    // are player-visible, and consequence becomes the summaryPublic of the
    // timeline event the Rumors feed renders. Goals are private intent —
    // one in production ends "without exposing himself as the hand behind
    // it" — so a rumor that quotes them publishes the very thing it is
    // reporting the existence of.
    const turn = findConvergentTurn(a.id, b.id)
    const decision = decideJointScheme(a, b, turn, false)

    for (const playerFacing of [decision.description, decision.consequence]) {
      expect(playerFacing).not.toContain('secure the harbor trade')
      expect(playerFacing).not.toContain('protect the docks')
    }
  })

  it('keeps the goals for the GM', () => {
    const turn = findConvergentTurn(a.id, b.id)
    const decision = decideJointScheme(a, b, turn, false)
    expect(decision.gmNotes).toContain('secure the harbor trade')
    expect(decision.gmNotes).toContain('protect the docks')
  })

  it('never splices a goal into the middle of a sentence', () => {
    // The production failure this guards: goals arrive as whole sentences,
    // with their own full stops and leading capitals, and joining two of
    // them inside one sentence rendered "...or his allies., and Use hidden
    // routes..." in the feed.
    const sentenceGoals = {
      ...a,
      goals: 'Protect the network he has built, before they can corner him or his allies.',
    }
    const turn = findConvergentTurn(sentenceGoals.id, b.id)
    const decision = decideJointScheme(sentenceGoals, b, turn, false)

    for (const text of [decision.description!, decision.consequence!]) {
      expect(text).not.toMatch(/\.,/)          // a full stop before a comma
      expect(text).not.toMatch(/, and [A-Z]/)  // a capital opening a mid-sentence clause
    }
  })

  it('never spawns a second scheme for a pair that has already had one', () => {
    // The flag means "ever", not "right now". It used to mean the latter,
    // which let a pair re-form an identical scheme the moment the previous
    // one resolved — every seventh turn at maxTicks 6. One live campaign
    // holds fifteen copies of the same "Join Forces" event between turns 49
    // and 161, which was the largest single source of repetition in its
    // rumor feed.
    const turn = findConvergentTurn(a.id, b.id)
    expect(decideJointScheme(a, b, turn, true).shouldSpawn).toBe(false)

    // And it stays false on every later convergent turn, not just this one.
    for (let t = turn; t < turn + 60; t++) {
      expect(decideJointScheme(a, b, t, true).shouldSpawn).toBe(false)
    }
  })

  it('does not spawn outside a convergent acting-phase turn', () => {
    // Turn 0: tempo-derived phase index is 0 ("observing") for any npc id.
    expect(isActingPhase(a.id, 0)).toBe(false)
    expect(decideJointScheme(a, b, 0, false).shouldSpawn).toBe(false)
  })

  it('falls back to generic phrasing for goalless NPCs', () => {
    // The fallback now lands in gmNotes, which is where the goals live.
    const turn = findConvergentTurn(a.id, b.id)
    const goalless = { ...a, goals: null }
    const decision = decideJointScheme(goalless, b, turn, false)
    expect(decision.gmNotes).toContain('their own ends')
  })
})

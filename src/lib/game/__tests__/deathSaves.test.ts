import { describe, expect, it } from 'vitest'
import { describeDeathSave, formatDeathSave, rollDeathSave, type Tending } from '../deathSaves'
import { parseClassifications } from '../resolution'
import { ActionClassificationSchema, AIGMResponseSchema } from '@/lib/contract/schema'
import { buildSystemPrompt, buildThisExchange } from '@/lib/ai/scenePrompt'

const dice = (...d: number[]) => () => (d.shift()! - 1) / 6 + 0.01
const bo = { id: 'bo', name: 'Bo', userId: 'u', deathSaves: 2 }
const roll = (a: number, b: number, tending: Tending[] = [], deathSaves = 2) => rollDeathSave({ ...bo, deathSaves }, tending, 4, dice(a, b))
const by = (outcome: Tending['outcome'], helper = 'Ash'): Tending => ({ patientId: 'bo', helper, outcome })

describe('rollDeathSave', () => {
  it('goes by the dice', () => {
    expect(roll(5, 5)).toMatchObject({ result: 'steadied', deathSaves: 0, total: 10 })
    expect(roll(3, 4)).toMatchObject({ result: 'holding', deathSaves: 1 })
    expect(roll(3, 4, [], 1)).toMatchObject({ result: 'steadied', deathSaves: 0 })
    expect(roll(1, 2, [], 1)).toMatchObject({ result: 'slipping', deathSaves: 2 })
    expect(roll(1, 2)).toMatchObject({ result: 'dead', deathSaves: 3 })
  })

  it('counts help, by how well it went', () => {
    expect(roll(3, 3).result).toBe('dead')
    expect(roll(3, 3, [by('miss')])).toMatchObject({ result: 'dead', help: 0, helpers: [] })
    expect(roll(3, 3, [by(null)])).toMatchObject({ result: 'holding', help: 2, helpers: ['Ash'] })
    expect(roll(3, 4, [by('strongHit')]).result).toBe('steadied')
    expect(roll(1, 1, [by('strongHit'), by('strongHit', 'Cy')]).help).toBe(4)
    expect(roll(3, 3, [{ ...by('strongHit'), patientId: 'someone else' }]).help).toBe(0)
  })
})

describe('what the narrator gets', () => {
  const settled = roll(3, 3, [by(null)])
  it('is told what it came to, without a number, and only when somebody is dying', () => {
    const told = buildThisExchange({ death_saves: [settled], player_actions: [] } as never)
    expect(told).toContain('Bo is still dying, and holds on through this exchange.')
    expect(told).toContain('Ash tried to save them')
    expect(describeDeathSave(settled)).not.toMatch(/\d/)
    expect(buildThisExchange({ death_saves: [], player_actions: [] } as never)).not.toContain('life_and_death')
  })

  it('has nothing to report it with', () => {
    expect(JSON.stringify(buildSystemPrompt({} as never))).not.toContain('death_save_result')
    const parsed = AIGMResponseSchema.safeParse({
      scene_text: 'x'.repeat(400), time_passage: { hours: 0 },
      world_updates: { pc_changes: [{ character_name_or_id: 'bo', changes: { death_save_result: 'success' } }] },
    })
    expect(parsed.success).toBe(true)
    expect(JSON.stringify(parsed.data)).not.toContain('death_save_result')
  })

  it('leaves a receipt', () => {
    expect(formatDeathSave(settled)).toBe('Between life and death: 2d6 (3+3) +2 help from Ash = 8 — holding on')
  })
})

describe('who an action tends to', () => {
  const read = (tends_to: unknown, dying?: string[]) =>
    parseClassifications({ classifications: [{ action_index: 0, move_name: 'no_roll', tends_to }] }, 1, { dying })[0].tends_to
  it('is somebody who is dying here, or nobody', () => {
    expect(read('bo', ['Bo'])).toBe('Bo')
    expect(read('Cy', ['Bo'])).toBeNull()
    expect(read('Bo')).toBeNull()
    expect(ActionClassificationSchema.parse({ action_index: 0, move_name: 'no_roll', tends_to: 5 }).tends_to).toBeNull()
  })
})

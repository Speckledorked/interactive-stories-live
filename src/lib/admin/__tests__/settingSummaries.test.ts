// Collapsing a setting only helps if its summary answers what the open
// control would have answered. These assert the summaries state the VALUE,
// not the field — an admin should be able to audit a campaign without
// opening anything.

import { describe, it, expect } from 'vitest'
import {
  gmInstructionsSummary,
  worldSeedSummary,
  moderationSummary,
  simulationSummary,
  hasPaidGenerators,
  SimulationSummaryInput,
} from '../settingSummaries'

const base: SimulationSummaryInput = {
  factionCap: null,
  npcCap: null,
  defaultFactionCap: 12,
  defaultNpcCap: 40,
  worldTurnHours: null,
  defaultWorldTurnHours: 6,
  timeScaleHoursPerRealHour: null,
  mapGenerationEnabled: false,
  sceneImageGenerationEnabled: false,
}

describe('game master instructions', () => {
  it('distinguishes empty from set, since empty is the common case', () => {
    expect(gmInstructionsSummary('')).toMatch(/Nothing added/)
    expect(gmInstructionsSummary(null)).toMatch(/Nothing added/)
    expect(gmInstructionsSummary('   ')).toMatch(/Nothing added/)
  })

  it('counts the direction and says where it lands', () => {
    expect(gmInstructionsSummary('Keep it bleak and terse')).toBe(
      '5 words of standing direction, applied to every scene'
    )
    expect(gmInstructionsSummary('Bleak')).toMatch(/^1 word /)
  })
})

describe('initial world seed', () => {
  it('says when it is read, which is the surprising part', () => {
    // Editing the seed changes nothing already generated. An admin who
    // does not know that will edit it and wonder why the world is the
    // same, so the collapsed line is where it has to be said.
    expect(worldSeedSummary('a ruined city of glass and debt')).toMatch(
      /read when generating the world, not each scene/
    )
  })

  it('reports an empty seed plainly', () => {
    expect(worldSeedSummary('')).toBe('No founding premise recorded')
  })
})

describe('content moderation', () => {
  it('states the effect of each level, not its name alone', () => {
    expect(moderationSummary('standard')).toMatch(/genre-typical violence allowed/)
    expect(moderationSummary('strict')).toMatch(/violence included/)
  })

  it('treats an unset or unknown level as standard, as the control does', () => {
    expect(moderationSummary(null)).toBe(moderationSummary('standard'))
    expect(moderationSummary('nonsense')).toBe(moderationSummary('standard'))
  })
})

describe('world simulation', () => {
  it('resolves blanks to the defaults actually in force', () => {
    // A blank field means "use the default", so showing nothing would
    // misreport the campaign. The summary shows what is running.
    expect(simulationSummary(base)).toContain('12 factions and 40 NPCs')
    expect(simulationSummary(base)).toContain('every 6 in-game hours')
  })

  it('prefers an explicit override to the default', () => {
    const summary = simulationSummary({ ...base, factionCap: 30, worldTurnHours: 1 })
    expect(summary).toContain('30 factions')
    expect(summary).toContain('every 1 in-game hour')
  })

  it('says how fast time passes between scenes', () => {
    expect(simulationSummary(base)).toContain('a day for a day')
    expect(simulationSummary({ ...base, timeScaleHoursPerRealHour: 7 })).toContain('about a week a day')
    expect(simulationSummary({ ...base, timeScaleHoursPerRealHour: 12 })).toContain('12 in-game days a day')
  })

  it('names a paid generator only when it is on', () => {
    expect(simulationSummary(base)).not.toMatch(/cost/)

    const maps = simulationSummary({ ...base, mapGenerationEnabled: true })
    expect(maps).toMatch(/battle maps generated per scene — a cost per scene/)

    const both = simulationSummary({
      ...base,
      mapGenerationEnabled: true,
      sceneImageGenerationEnabled: true,
    })
    expect(both).toMatch(/battle maps and scene illustrations/)
  })

  it('flags a campaign that is quietly paying per scene', () => {
    // This is the reason the summary exists: both toggles default off and
    // live four screens down, so a campaign can be paying on every scene
    // with nothing on the page saying so.
    expect(hasPaidGenerators(base)).toBe(false)
    expect(hasPaidGenerators({ ...base, sceneImageGenerationEnabled: true })).toBe(true)
    expect(hasPaidGenerators({ ...base, mapGenerationEnabled: true })).toBe(true)
  })
})

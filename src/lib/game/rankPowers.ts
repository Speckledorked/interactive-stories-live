// What somebody can tap when their rank is built on a power they do not have
// written down: on a premade character, or on a sheet already in play. Each is
// offered with whatever it builds on, so that choosing one is always enough.

import type { AdvancementTrack } from './advancementTrack'

export interface PowerNode {
  id: string; key: string; name: string; domain: string
  description?: string | null
  tier?: number
  prerequisites: Array<{ prerequisiteCapabilityId: string }>
}
export interface RankChoice { id: string; key: string; name: string; description: string | null; tier: number; domain: string; adds: string[] }

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

/**
 * Pure: the simplest powers of the kinds a rank here takes, lowest first, that
 * fit beside what is held. `nodes` must hold only what a player may know of:
 * a power that builds on something missing from it is left out.
 */
export function rankChoices(track: AdvancementTrack | null, nodes: PowerNode[], held: string[] = []): RankChoice[] {
  if (!track?.rankTakes?.length) return []
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const choices = nodes.filter((n) => !held.includes(n.id) && track.rankTakes!.some((d) => same(d, n.domain))).flatMap((node) => {
    const adds = new Set<string>()
    const open = [node.id]
    while (open.length > 0) {
      const id = open.pop()!
      if (adds.has(id) || held.includes(id)) continue
      const needed = byId.get(id)
      if (!needed) return []
      adds.add(id)
      open.push(...needed.prerequisites.map((p) => p.prerequisiteCapabilityId))
    }
    const all = new Set([...held, ...adds])
    const fits = track.slotGroups.every((g) => nodes.filter((n) => all.has(n.id) && n.domain === g.domain).length <= g.capacity)
    return fits ? [{ id: node.id, key: node.key, name: node.name, description: node.description ?? null, tier: node.tier ?? 1, domain: node.domain, adds: [...adds] }] : []
  })
  const fewest = Math.min(...choices.map((c) => c.adds.length))
  return choices.filter((c) => c.adds.length === fewest).sort((a, b) => a.tier - b.tier)
}

/** Pure: the one that suits a premade character best: what they have an eye for, then what their card speaks of. */
export function suits(choices: RankChoice[], card: { name?: string; description?: string; glimpseCapabilityKeys?: string[] }): RankChoice {
  const told = ` ${`${card.name ?? ''} ${card.description ?? ''}`.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ')} `
  const simplest = choices.filter((c) => c.tier === choices[0].tier)
  // Otherwise by name, so that it stays put and two cards seldom get the same.
  const turn = [...(card.name ?? '')].reduce((sum, letter) => sum + letter.codePointAt(0)!, 0)
  return choices.find((c) => card.glimpseCapabilityKeys?.includes(c.key)) ??
    choices.find((c) => told.includes(` ${c.name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `)) ??
    simplest[turn % simplest.length]
}

// Gives a world its own attributes and abilities: from its wiki where it has
// one, otherwise in words that belong to its setting. What people already
// have is kept and renamed, never taken away.

import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { readAbilities, readAttributes, type WorldAbility, type WorldAttributes, type WorldBrief } from '@/lib/ai/worldIdentity'
import { attributePages, isIn, powerPages } from '@/lib/lore/canonPages'
import { isStockAbility } from '@/lib/templates/campaign-templates'
import { parseAdvancementTrack, withKnownTakes } from './advancementTrack'
import { resolvePrerequisiteLinks, slugifyCapabilityKey } from './capabilities'
import { foldStats, governingStat, shownStats, type StatKey, type StoredStatLabels } from './statLabels'
import type { StatUsage } from './advancement'

const labelsOf = (statLabels: unknown) => shownStats(statLabels).map((k) => (statLabels as StoredStatLabels | null)?.[k]?.label).filter((l): l is string => !!l)
export const attributesFromLore = (statLabels: unknown) => shownStats(statLabels).some((k) => !!(statLabels as StoredStatLabels | null)?.[k]?.from)

/** Pure: counts of use, kept under the keys that are rolled with now. */
export function foldUsage(usage: StatUsage | null, statLabels: unknown): StatUsage {
  const out: StatUsage = {}
  for (const [key, u] of Object.entries(usage ?? {})) {
    const into = governingStat(key, statLabels)
    const had = out[into]
    const turns = [had?.lastGrowthTurn, u.lastGrowthTurn].filter((t): t is number => typeof t === 'number')
    out[into] = {
      uses: (had?.uses ?? 0) + u.uses, successes: (had?.successes ?? 0) + u.successes, failures: (had?.failures ?? 0) + u.failures,
      ...(turns.length > 0 ? { lastGrowthTurn: Math.max(...turns) } : {}),
    }
  }
  return out
}

/** Name the attributes, and move everybody's points and origin cards onto them. */
export async function applyAttributes(campaignId: string, labels: WorldAttributes): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const { statLabels: old } = await tx.campaign.findUniqueOrThrow({ where: { id: campaignId }, select: { statLabels: true } })
    await tx.campaign.update({ where: { id: campaignId }, data: { statLabels: labels as unknown as Prisma.InputJsonValue } })
    const [characters, cards] = await Promise.all([
      tx.character.findMany({ where: { campaignId }, select: { id: true, stats: true, statUsage: true, advancementVersion: true } }),
      tx.campaignArchetype.findMany({ where: { campaignId }, select: { id: true, suggestedStats: true } }),
    ])
    for (const c of characters) {
      if (!c.stats) continue
      const { count } = await tx.character.updateMany({
        where: { id: c.id, advancementVersion: c.advancementVersion },
        data: {
          stats: foldStats(c.stats as Record<string, number>, labels),
          ...(c.statUsage ? { statUsage: foldUsage(c.statUsage as unknown as StatUsage, labels) as unknown as Prisma.InputJsonValue } : {}),
          advancementVersion: { increment: 1 },
        },
      })
      if (count === 0) throw new Error('A character changed while the attributes were being set')
    }
    for (const card of cards) {
      if (card.suggestedStats) await tx.campaignArchetype.update({ where: { id: card.id }, data: { suggestedStats: foldStats(card.suggestedStats as Record<string, number>, labels, true) } })
    }
    // Move wording that names an attribute which is gone is written again.
    const names = labelsOf(labels).map((l) => l.toLowerCase())
    const gone = labelsOf(old).filter((l) => !names.includes(l.toLowerCase()))
    if (gone.length > 0) {
      const moves = await tx.move.findMany({ where: { campaignId, baseMoveKey: { not: null } }, select: { id: true, name: true, trigger: true, description: true, outcomes: true } })
      const stale = moves.filter((m) => gone.some((l) => isIn(l, JSON.stringify([m.name, m.trigger, m.description, m.outcomes]))))
      await tx.move.deleteMany({ where: { id: { in: stale.map((m) => m.id) } } })
    }
  }, { timeout: 20_000 })
}

export interface AbilityChanges { added: string[]; renamed: Array<[string, string]>; dropped: string[] }

/**
 * Stock abilities somebody carries take on the name of the one that stands in
 * their place, in the same row, so progress is kept. Ones nobody has, that
 * the lore knows nothing about, make way. The rest is added.
 */
async function applyAbilities(campaignId: string, found: WorldAbility[], madeUp: Set<string>): Promise<AbilityChanges> {
  return prisma.$transaction(async (tx) => {
    const rows = await tx.campaignCapability.findMany({
      where: { campaignId },
      select: { id: true, key: true, name: true, domain: true, tier: true, isNarrated: true, _count: { select: { characterStates: true } } },
    })
    const changes: AbilityChanges = { added: [], renamed: [], dropped: [] }
    const held = rows.filter((r) => r._count.characterStates > 0)
    const drop = rows.filter((r) => r._count.characterStates === 0 && !r.isNarrated && (isStockAbility(r) || madeUp.has(r.id)))
    const taken = new Set(rows.filter((r) => !drop.includes(r)).map((r) => r.key))
    let free = found.filter((a) => !taken.has(slugifyCapabilityKey(a.name)))
    await tx.campaignCapability.deleteMany({ where: { id: { in: drop.map((r) => r.id) } } })
    changes.dropped = drop.map((r) => r.name)

    const newKey = new Map<string, string>()
    for (const row of held.filter(isStockAbility).sort((a, b) => a.tier - b.tier)) {
      const next = free.find((a) => a.replaces === row.name) ?? free.find((a) => !a.replaces && a.tier === row.tier) ?? free.find((a) => !a.replaces) ?? free[0]
      if (!next) break
      free = free.filter((a) => a !== next)
      const key = slugifyCapabilityKey(next.name)
      await tx.campaignCapability.update({ where: { id: row.id }, data: { key, name: next.name, description: next.description || null, domain: next.domain, tier: next.tier, isSecret: next.isSecret } })
      // What they called it, and the hint they had of it, were about the old one.
      await tx.characterCapability.updateMany({ where: { capabilityId: row.id }, data: { framedLabel: null, hint: null } })
      await tx.capabilityPrerequisite.deleteMany({ where: { OR: [{ capabilityId: row.id }, { prerequisiteCapabilityId: row.id }] } })
      newKey.set(row.key, key)
      changes.renamed.push([row.name, next.name])
    }
    await tx.campaignCapability.createMany({
      data: free.map((a) => ({ campaignId, key: slugifyCapabilityKey(a.name), name: a.name, description: a.description || null, domain: a.domain, tier: a.tier, isSecret: a.isSecret })),
      skipDuplicates: true,
    })
    changes.added = free.map((a) => a.name)

    const now = await tx.campaignCapability.findMany({ where: { campaignId }, select: { id: true, key: true, name: true, domain: true, tier: true } })
    const requires = new Map(found.map((a) => [slugifyCapabilityKey(a.name), a.requires]))
    const fresh = new Set([...free.map((a) => slugifyCapabilityKey(a.name)), ...newKey.values()])
    const idOf = new Map(now.map((n) => [n.key, n.id]))
    const edges = resolvePrerequisiteLinks(now.map((n) => ({ ...n, requires: requires.get(n.key) }))).filter((l) => fresh.has(l.key))
    await tx.capabilityPrerequisite.createMany({ data: edges.map((l) => ({ capabilityId: idOf.get(l.key)!, prerequisiteCapabilityId: idOf.get(l.prerequisiteKey)! })), skipDuplicates: true })

    const cards = await tx.campaignArchetype.findMany({ where: { campaignId }, select: { id: true, glimpseCapabilityKeys: true, startingCapabilityKeys: true } })
    const current = (keys: string[]) => [...new Set(keys.map((k) => newKey.get(k) ?? k).filter((k) => idOf.has(k)))]
    for (const card of cards) {
      const [glimpsed, starting] = [current(card.glimpseCapabilityKeys), current(card.startingCapabilityKeys)]
      if (glimpsed.join() !== card.glimpseCapabilityKeys.join() || starting.join() !== card.startingCapabilityKeys.join()) {
        await tx.campaignArchetype.update({ where: { id: card.id }, data: { glimpseCapabilityKeys: glimpsed, startingCapabilityKeys: starting } })
      }
    }
    // A rank built on a kind of power that has just gone is asked about afresh.
    const campaign = await tx.campaign.findUnique({ where: { id: campaignId }, select: { advancementTrack: true } })
    const track = parseAdvancementTrack(campaign?.advancementTrack)
    if (track?.rankTakes?.length) {
      await tx.campaign.update({ where: { id: campaignId }, data: { advancementTrack: withKnownTakes(track, now.map((n) => n.domain)) as object } })
    }
    return changes
  }, { timeout: 20_000 })
}

/** The abilities here that no page of this world's lore mentions. */
async function unheardOf(campaignId: string): Promise<Set<string>> {
  const rows = await prisma.campaignCapability.findMany({ where: { campaignId, isNarrated: false }, select: { id: true, name: true } })
  const known = await Promise.all(rows.map(({ name }) => prisma.loreEntry.count({ where: { campaignId, OR: [{ content: { contains: name, mode: 'insensitive' } }, { title: { contains: name, mode: 'insensitive' } }] }, take: 1 })))
  return new Set(rows.filter((_, i) => known[i] === 0).map((r) => r.id))
}

/** What the lore says of attributes and abilities, for a world being built from it. */
export async function identityFromLore(campaignId: string, world: WorldBrief): Promise<{ attributes: WorldAttributes | null; abilities: WorldAbility[] | null }> {
  const [stats, powers] = await Promise.all([attributePages(campaignId), powerPages(campaignId)])
  const [attributes, abilities] = await Promise.all([
    stats.length > 0 ? readAttributes(world, stats) : null,
    powers.length > 0 ? readAbilities(world, powers) : null,
  ])
  return { attributes: attributes?.stated ? attributes.labels : null, abilities }
}

export interface Settled {
  /** The names now on the sheet, when they changed. */
  attributes: string[] | null
  fromLore: boolean
  abilities: AbilityChanges | null
  /** Part of it did not come back and is worth another try. */
  failed: boolean
}

export async function settleIdentity(campaignId: string): Promise<Settled> {
  const campaign = await prisma.campaign.findUniqueOrThrow({ where: { id: campaignId }, select: { title: true, description: true, universe: true, statLabels: true } })
  const [stats, powers, carried] = await Promise.all([
    attributePages(campaignId), powerPages(campaignId),
    prisma.campaignCapability.findMany({ where: { campaignId }, select: { name: true, domain: true, description: true, _count: { select: { characterStates: true } } } }),
  ])
  const stock = carried.filter(isStockAbility)
  const [attributes, abilities] = await Promise.all([
    stats.length > 0 || !campaign.statLabels ? readAttributes(campaign, stats) : undefined,
    powers.length > 0 || stock.length > 0 || carried.length === 0
      ? readAbilities(campaign, powers, stock.filter((s) => s._count.characterStates > 0)) : undefined,
  ])

  let named: string[] | null = null
  if (attributes && (attributes.stated || !campaign.statLabels)) {
    await applyAttributes(campaignId, attributes.labels)
    named = labelsOf(attributes.labels)
  }
  const changes = abilities ? await applyAbilities(campaignId, abilities, powers.length > 0 ? await unheardOf(campaignId) : new Set()) : null
  return { attributes: named, fromLore: !!attributes?.stated, abilities: changes, failed: attributes === null || abilities === null }
}

/**
 * The world was built while the wiki was still arriving, and the page that
 * lists its attributes may have come in since. Before anybody is playing.
 */
export async function settleAfterImport(campaignId: string): Promise<void> {
  const campaign = await prisma.campaign.findUnique({ where: { id: campaignId }, select: { statLabels: true, _count: { select: { characters: true } } } })
  if (!campaign || campaign._count.characters > 0 || attributesFromLore(campaign.statLabels)) return
  if ((await attributePages(campaignId)).length > 0) await settleIdentity(campaignId)
}

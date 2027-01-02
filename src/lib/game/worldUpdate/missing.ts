// Which parts of the game a world was made too early to have.

import { prisma } from '@/lib/prisma'
import { isStockAbility } from '@/lib/templates/campaign-templates'
import { parseAdvancementTrack } from '../advancementTrack'
import { needsAsking } from '../rankNeeds'
import { attributesFromLore } from '../worldIdentity'
import { strangers } from '../homeWorld'
import { playStyleFor } from '../playStyles'
import { UPDATE_STEPS, type UpdateStep, type UpdateStepKey } from './steps'

/** Somebody worth a voice or a portrait before a scene asks for one. */
export const NOTABLE = 3

interface WikiImport {
  id: string
  sourceUrl: string | null
  status: string
  essentialPages: number
  includeCategories: string[]
  excludeCategories: string[]
}

const host = (url: string) => { try { return new URL(url).host } catch { return url } }

/** Pure: the newest finished import of each wiki that was never read essentials first. */
export function wikisToRevisit<T extends WikiImport>(newestFirst: T[]): T[] {
  const byWiki = new Map<string, T[]>()
  for (const job of newestFirst) if (job.sourceUrl) byWiki.set(host(job.sourceUrl), [...(byWiki.get(host(job.sourceUrl)) ?? []), job])
  return [...byWiki.values()].flatMap((jobs) => {
    const settled = jobs.some((j) => j.essentialPages > 0 || j.status === 'PENDING' || j.status === 'RUNNING')
    const last = jobs.find((j) => j.status === 'COMPLETED')
    return !settled && last ? [last] : []
  })
}

export const wikiImports = (campaignId: string) => prisma.loreImportJob.findMany({
  where: { campaignId, sourceType: 'WIKI' }, orderBy: { createdAt: 'desc' }, take: 50,
  select: { id: true, sourceUrl: true, sourceTitle: true, status: true, essentialPages: true, includeCategories: true, excludeCategories: true },
})

/** Characters, then the people the party knows who matter most. */
export const unpainted = (campaignId: string, statuses: string[], take: number) => Promise.all([
  prisma.character.findMany({ where: { campaignId, isAlive: true, portraitUrl: null, portraitStatus: { in: statuses } }, select: { id: true }, orderBy: { createdAt: 'asc' }, take }),
  prisma.nPC.findMany({
    where: { campaignId, isAlive: true, isDiscovered: true, importance: { gte: NOTABLE }, portraitUrl: null, portraitStatus: { in: statuses } },
    select: { id: true }, orderBy: [{ importance: 'desc' }, { createdAt: 'asc' }], take,
  }),
])

export async function missingFrom(campaignId: string): Promise<{ missing: UpdateStepKey[]; prompt: boolean }> {
  const [campaign, updates, wikis, lore, reseed, abilities, moves, origins, unplaced, places, voiceless, [characters, npcs], outsiders, abroad, openAbilities] = await Promise.all([
    prisma.campaign.findUnique({
      where: { id: campaignId },
      select: { playStyle: true, statLabels: true, worldRules: true, corruptionTheme: true, advancementTrack: true, harmTheme: true, mapSeas: true, worldName: true, heroImageUrl: true, heroImageStatus: true },
    }),
    prisma.worldUpdateJob.findMany({ where: { campaignId, status: { in: ['COMPLETED', 'FAILED'] } }, select: { steps: true, createdAt: true, finishedAt: true }, orderBy: { createdAt: 'desc' }, take: 20 }),
    wikiImports(campaignId),
    // The lore nothing has yet been built from. A creation-time import builds its own world.
    prisma.loreImportJob.findFirst({ where: { campaignId, status: 'COMPLETED', reseedStartedAt: null, entriesCreated: { gt: 0 } }, select: { createdAt: true }, orderBy: { createdAt: 'desc' } }),
    prisma.reseedJob.findFirst({ where: { campaignId, status: 'COMPLETED' }, select: { createdAt: true }, orderBy: { createdAt: 'desc' } }),
    prisma.campaignCapability.findMany({ where: { campaignId }, select: { name: true, domain: true } }),
    prisma.move.findMany({ where: { campaignId, baseMoveKey: { not: null } }, select: { baseMoveKey: true } }),
    prisma.campaignArchetype.count({ where: { campaignId } }),
    prisma.campaignArchetype.count({ where: { campaignId, startingTier: null, takenAt: null } }),
    prisma.location.count({ where: { campaignId } }),
    prisma.nPC.count({ where: { campaignId, isAlive: true, importance: { gte: NOTABLE }, voice: null } }),
    unpainted(campaignId, ['NONE'], 1),
    prisma.character.count({ where: strangers(campaignId) }),
    prisma.location.count({ where: { campaignId, world: { not: null } } }),
    prisma.campaignCapability.count({ where: { campaignId, isSecret: false, isShadow: false } }),
  ])
  if (!campaign) return { missing: [], prompt: false }

  // "This universe has no ranks" is an answer, and so is a wiki that is gone:
  // asking twice is not useful.
  const lastDone = (key: UpdateStepKey) =>
    updates.find((u) => (u.steps as unknown as UpdateStep[]).some((s) => s.key === key && (s.state === 'done' || (s.state === 'failed' && !s.again))))
  const flavored = new Set(moves.map((m) => m.baseMoveKey))
  const built = Math.max(reseed?.createdAt.getTime() ?? 0, lastDone('world')?.finishedAt?.getTime() ?? 0)

  const revisit = !lastDone('lore') && wikisToRevisit(wikis).length > 0
  // Attributes and abilities that are not this world's own: never named, stock,
  // or made before its lore was read for them.
  const identity = !campaign.statLabels || abilities.some(isStockAbility) ||
    (!lastDone('identity') && !attributesFromLore(campaign.statLabels) && wikis.some((w) => w.status === 'COMPLETED' || w.essentialPages > 0))
  const wanted: Record<UpdateStepKey, boolean> = {
    lore: revisit,
    world: revisit || (lore !== null && lore.createdAt.getTime() > built),
    identity,
    // Naming the attributes can leave moves that speak of the old ones.
    moves: identity || playStyleFor(campaign.playStyle).moves.some((m) => !flavored.has(m.key)) || (!campaign.worldRules && !lastDone('moves')),
    origins: origins === 0 ||
      // Cards from before they said what rank they begin with.
      (unplaced > 0 && (parseAdvancementTrack(campaign.advancementTrack)?.tiers.length ?? 0) > 0) ||
      // Ranks from before they said whether they take a power.
      (openAbilities > 0 && needsAsking(parseAdvancementTrack(campaign.advancementTrack))) ||
      (!lastDone('origins') && !(campaign.corruptionTheme && campaign.advancementTrack && campaign.harmTheme)),
    map: revisit || (campaign.mapSeas === null && places > 0) || outsiders > 0 ||
      // Two maps to choose between, and one of them has no name.
      (campaign.worldName === null && abroad > 0),
    voices: voiceless > 0,
    banner: !campaign.heroImageUrl && campaign.heroImageStatus !== 'PENDING',
    portraits: characters.length + npcs.length > 0,
  }
  const missing = UPDATE_STEPS.filter((key) => wanted[key])
  // New faces turn up all the time. They are no reason to keep bringing it up.
  const small = new Set<UpdateStepKey>(['voices', 'portraits', 'banner'])
  return { missing, prompt: missing.some((key) => updates.length === 0 || !small.has(key)) }
}

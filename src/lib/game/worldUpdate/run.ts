// One step of an update. Each only fills in or adds: nothing the story has
// established is replaced, and each can safely be run again.

import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { giveVoices } from '@/lib/ai/npcVoices'
import { generateMoveFlavor, moveRows } from '@/lib/ai/moveFlavor'
import { generatedRulesToWorldRules, generateWorldRules } from '@/lib/ai/worldRulesGenerator'
import { buildLoreDigest } from '@/lib/lore/loreDigest'
import { kickLoreImportJob } from '@/lib/lore/loreQueue'
import { reseedWorldFromLore } from '@/lib/lore/reseedWorld'
import { generateCampaignHeroImage } from '../campaignHeroImage'
import { chartHomes } from '../homeWorld'
import { playStyleFor } from '../playStyles'
import { claimPortrait, generatePortrait } from '../portraits'
import { chartWorld } from '../worldMap/chart'
import { nameTheWorld } from '../worldName'
import { settleIdentity } from '../worldIdentity'
import { placeCards } from '../cardStarts'
import { settleRankNeeds } from '../rankNeeds'
import { fillWorldExtras } from '../worldExtrasBackfill'
import { unpainted, wikiImports, wikisToRevisit } from './missing'
import type { UpdateStep, UpdateStepKey } from './steps'

const MOST_WIKIS = 3
const MOST_PORTRAITS = 12
const PORTRAITS_AT_ONCE = 4
const VOICE_ROUNDS = 4
const DIGEST_CHARS = 18_000

/** A failure in words for the admin. Anything else thrown is put down to a bad moment. */
export class StepProblem extends Error {
  constructor(message: string, readonly again: boolean) { super(message) }
}

/** What came of it, or that there is more to do: at once, or when woken. */
type Outcome = { note: string } | { more: Partial<UpdateStep>; now: boolean }

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

async function lore(campaignId: string, step: UpdateStep): Promise<Outcome> {
  if (!step.imports) {
    const imports: string[] = []
    for (const old of wikisToRevisit(await wikiImports(campaignId)).slice(0, MOST_WIKIS)) {
      const { id } = await prisma.loreImportJob.create({
        data: {
          campaignId, sourceType: 'WIKI', sourceUrl: old.sourceUrl, sourceTitle: old.sourceTitle,
          includeCategories: old.includeCategories, excludeCategories: old.excludeCategories,
        },
        select: { id: true },
      })
      imports.push(id)
    }
    return imports.length > 0 ? { more: { imports }, now: true } : { note: 'The wiki had already been read this way.' }
  }

  const jobs = await prisma.loreImportJob.findMany({
    where: { id: { in: step.imports } }, select: { id: true, status: true, attempts: true, lastError: true, pagesFound: true, pagesDone: true, essentialPages: true },
  })
  for (const job of jobs) if (job.status === 'PENDING' && job.attempts === 0 && job.pagesFound === 0) await kickLoreImportJob(job.id)
  // The rest of a big wiki can go on arriving after the world is built.
  const ready = (j: (typeof jobs)[number]) => j.status === 'COMPLETED' || j.status === 'FAILED' || (j.pagesFound > 0 && j.pagesDone >= j.essentialPages)
  if (!jobs.every(ready)) return { more: {}, now: false }
  const read = jobs.filter((j) => j.status !== 'FAILED')
  if (read.length === 0) {
    throw jobs.every((j) => /does not look like|no pages found/i.test(j.lastError ?? ''))
      ? new StepProblem('Its address no longer leads to a wiki that can be read. You can import from another address on the Lore tab.', false)
      : new StepProblem('The wiki did not answer.', true)
  }
  const pages = read.reduce((sum, j) => sum + j.pagesFound, 0)
  return { note: pages > 0 ? `${count(pages, 'more page')} from the wiki.` : 'Nothing new on the wiki. Its main pages now come first.' }
}

async function world(campaignId: string): Promise<Outcome> {
  const busy = await prisma.reseedJob.count({ where: { campaignId, status: { in: ['PENDING', 'RUNNING'] } } })
  if (busy > 0) return { more: {}, now: false }
  let result = await reseedWorldFromLore(campaignId, { additive: true })
  if (!result.ok && result.reason === 'generation_failed') result = await reseedWorldFromLore(campaignId, { additive: true })
  if (!result.ok) {
    if (result.reason === 'no_lore') return { note: 'There is no lore to build from.' }
    throw new StepProblem('Nothing usable came back.', true)
  }
  const { summary: s } = result
  const added = [
    s.factionsAdded.length && count(s.factionsAdded.length, 'faction'), s.npcsAdded.length && count(s.npcsAdded.length, 'person', 'people'),
    s.locationsAdded.length && count(s.locationsAdded.length, 'place'), s.capabilitiesAdded.length && count(s.capabilitiesAdded.length, 'ability', 'abilities'),
    s.frontsAdded.length && count(s.frontsAdded.length, 'looming threat'),
  ].filter(Boolean)
  return { note: added.length > 0 ? `Added ${added.join(', ')}.` : 'Nothing was missing from it.' }
}

async function identity(campaignId: string): Promise<Outcome> {
  const { attributes, fromLore, abilities, failed } = await settleIdentity(campaignId)
  const said = [
    attributes && `Attributes${fromLore ? ', from the wiki' : ''}: ${attributes.join(', ')}.`,
    abilities && abilities.renamed.length > 0 && `${abilities.renamed.map(([was, is]) => `${was} is now ${is}`).join(', ')}.`,
    abilities && abilities.added.length > 0 && `Added ${count(abilities.added.length, 'ability', 'abilities')}.`,
    abilities && abilities.dropped.length > 0 && `Took out ${abilities.dropped.length} that nobody had and that did not belong here.`,
  ].filter(Boolean).join(' ')
  if (failed) throw new StepProblem(`${said ? `${said} ` : ''}Not all of it came back.`, true)
  return { note: said || 'These were already this world\'s own.' }
}

async function moves(campaignId: string): Promise<Outcome> {
  const campaign = await prisma.campaign.findUniqueOrThrow({
    where: { id: campaignId },
    select: { title: true, description: true, universe: true, playStyle: true, statLabels: true, worldRules: true, worldMeta: { select: { currentTurnNumber: true } } },
  })
  const has = new Set((await prisma.move.findMany({ where: { campaignId, baseMoveKey: { not: null } }, select: { baseMoveKey: true } })).map((m) => m.baseMoveKey))
  const style = playStyleFor(campaign.playStyle)
  const lacking = style.moves.filter((m) => !has.has(m.key))
  if (lacking.length === 0 && campaign.worldRules) return { note: 'These were already in place.' }

  const digest = (await buildLoreDigest(prisma, campaignId))?.digest.slice(0, DIGEST_CHARS)
  const about = [campaign.title, campaign.description || '', campaign.universe || 'Original'] as const
  const [flavor, rules] = await Promise.all([
    lacking.length > 0 ? generateMoveFlavor(...about, (campaign.statLabels as any) || undefined, digest, style.moves) : [],
    campaign.worldRules ? [] : generateWorldRules(...about, digest),
  ])
  const fresh = (flavor ?? []).filter((m) => lacking.some((l) => l.key === m.baseMoveKey))
  if (fresh.length > 0) await prisma.move.createMany({ data: moveRows(campaignId, fresh, style.moves) })
  if (rules && rules.length > 0) {
    await prisma.campaign.update({
      where: { id: campaignId },
      data: { worldRules: generatedRulesToWorldRules(rules, campaign.worldMeta?.currentTurnNumber ?? 1) as object },
    })
  }
  if ((lacking.length > 0 && fresh.length === 0) || rules === null) throw new StepProblem('Not all of it came back.', true)
  return { note: fresh.length > 0 ? `Reworded ${count(fresh.length, 'move')} for this world.` : 'World rules are set.' }
}

async function origins(campaignId: string): Promise<Outcome> {
  const filled = await fillWorldExtras(campaignId)
  if (filled.status !== 'filled' && filled.status !== 'complete') throw new StepProblem('Nothing usable came back.', true)
  const settled = await settleRankNeeds(campaignId)
  if (settled === null) throw new StepProblem('What a rank takes here could not be worked out.', true)
  const placed = await placeCards(campaignId)
  if (placed === null) throw new StepProblem('Where each origin card begins could not be worked out.', true)
  const starts = placed > 0 && `a fitting start for ${count(placed, 'origin card')}`
  const needs = settled && 'what a rank takes to hold'
  if (filled.status === 'complete') return { note: needs ? `Settled ${needs}${starts ? `, and added ${starts}` : ''}.` : starts ? `Added ${starts}.` : 'These were already in place.' }
  const added = [
    needs, starts,
    filled.archetypesCreated > 0 && count(filled.archetypesCreated, 'origin card'),
    filled.advancementTrackSet && 'ranks to rise through', filled.corruptionThemeSet && `a price for power (${filled.corruptionThemeName})`,
  ].filter(Boolean)
  return { note: added.length > 0 ? `Added ${added.join(', ')}.` : 'This setting has no use for the ones it lacked.' }
}

async function map(campaignId: string): Promise<Outcome> {
  const campaign = await prisma.campaign.findUniqueOrThrow({ where: { id: campaignId }, select: { mapSeas: true } })
  const charted = await chartWorld(campaignId, campaign.mapSeas === null ? 'redraw' : 'extend')
  if (!charted && campaign.mapSeas === null) throw new StepProblem('The geography could not be worked out, so the old map stays for now.', true)
  await nameTheWorld(campaignId)
  const failed = await chartHomes(campaignId)
  if (failed > 0) throw new StepProblem('The map is up to date, but where an outsider comes from could not be worked out.', true)
  return { note: charted ? `${count(charted.placed, 'place')} on the map${charted.added.length > 0 ? `, ${charted.added.length} of them new` : ''}.` : 'Everywhere was already on it.' }
}

async function voices(campaignId: string): Promise<Outcome> {
  let given = 0
  for (let round = 0; round < VOICE_ROUNDS; round++) {
    const { asked, answered } = await giveVoices(campaignId, '')
    given += answered
    if (asked === 0 || answered === 0) {
      if (asked > 0 && given === 0) throw new StepProblem('Nothing usable came back.', true)
      break
    }
  }
  return { note: given > 0 ? `${count(given, 'person', 'people')} now ${given === 1 ? 'has a voice' : 'have voices'} of their own.` : 'Everybody already had one.' }
}

async function banner(campaignId: string): Promise<Outcome> {
  await generateCampaignHeroImage(campaignId)
  const { heroImageStatus } = await prisma.campaign.findUniqueOrThrow({ where: { id: campaignId }, select: { heroImageStatus: true } })
  if (heroImageStatus !== 'READY') throw new StepProblem('The painting did not come out.', true)
  return { note: 'Painted.' }
}

async function portraits(campaignId: string, step: UpdateStep): Promise<Outcome> {
  let { sitters } = step
  if (!sitters) {
    const [characters, npcs] = await unpainted(campaignId, ['NONE', 'FAILED'], MOST_PORTRAITS)
    const left = [...characters.map(({ id }) => ['character', id] as ['character', string]), ...npcs.map(({ id }) => ['npc', id] as ['npc', string])]
    sitters = { left: left.slice(0, MOST_PORTRAITS), painted: 0, refused: 0, failed: 0 }
  }
  const now = sitters.left.slice(0, PORTRAITS_AT_ONCE)
  const results = await Promise.all(now.map(async ([kind, id]) => (await claimPortrait(kind, id)) ? generatePortrait(kind, id) : null))
  const came = (how: string) => results.filter((r) => r === how).length
  sitters = {
    left: sitters.left.slice(PORTRAITS_AT_ONCE), painted: sitters.painted + came('painted'),
    refused: sitters.refused + came('refused'), failed: sitters.failed + came('failed'),
  }
  if (sitters.left.length > 0) return { more: { sitters }, now: true }

  const { painted, refused, failed } = sitters
  const said = [
    painted > 0 && `Painted ${painted}.`, failed > 0 && `${failed} did not come out.`,
    refused > 0 && `${refused} could not be painted from ${refused === 1 ? 'its description' : 'their descriptions'}. Changing the wording may help.`,
  ].filter(Boolean).join(' ')
  if (failed > 0 || refused > 0) throw new StepProblem(said, failed > 0)
  return { note: said || 'Nobody was waiting for one.' }
}

const RUN: Record<UpdateStepKey, (campaignId: string, step: UpdateStep) => Promise<Outcome>> =
  { lore, world, identity, moves, origins, map, voices, banner, portraits }

export const runStep = (campaignId: string, step: UpdateStep) => RUN[step.key](campaignId, step)
export type StepsJson = Prisma.InputJsonValue

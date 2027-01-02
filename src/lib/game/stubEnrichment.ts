// src/lib/game/stubEnrichment.ts
// Post-commit, fire-and-forget enrichment for stub NPCs/factions the AI
// introduced mid-scene with no description: one lightweight AI call per
// entity kind, filling in a short description (and, for factions, goals)
// from the resolved scene text.
//
// What to ask and what to save is decided here; lib/ai/askForJson.ts asks.
//
// Silently skips if there is nothing to ask or the call fails — both
// functions are intentionally non-critical.

import { prisma } from '@/lib/prisma'
import { askForJson, canAsk } from '@/lib/ai/askForJson'

const STUB_CUTOFF_MS = 2 * 60 * 1000

interface StubEntity {
  id: string
  name: string
}

interface EnrichedResult {
  name: string
  description: string
  goals?: string
}

interface StubEnrichmentSpec<TStub extends StubEntity> {
  /** Used in the lowercase-context log lines: "stub NPC(s)", "Enriched NPC:". */
  kindLabel: string
  /** Used in the "X enrichment failed" line. */
  apiErrorLabel: string
  requestType: string
  findStubs: (campaignId: string, cutoff: Date) => Promise<TStub[]>
  buildPrompt: (sceneText: string, stubs: TStub[]) => string
  parseResults: (answer: any) => EnrichedResult[]
  applyEnrichment: (stub: TStub, enriched: EnrichedResult) => Promise<void>
}

async function enrichStubEntities<TStub extends StubEntity>(
  campaignId: string,
  sceneText: string,
  spec: StubEnrichmentSpec<TStub>
): Promise<void> {
  if (!canAsk()) return

  const cutoff = new Date(Date.now() - STUB_CUTOFF_MS)
  const stubs = await spec.findStubs(campaignId, cutoff)
  if (stubs.length === 0) return

  console.log(`🪄 Enriching ${stubs.length} stub ${spec.kindLabel}(s): ${stubs.map(s => s.name).join(', ')}`)

  try {
    const results = await askForJson(
      { campaignId, purpose: spec.requestType, prompt: spec.buildPrompt(sceneText, stubs), temperature: 0.7, maxTokens: 400 },
      (answer) => { const found = spec.parseResults(answer); return Array.isArray(found) ? found : null }
    )
    if (!results) return

    for (const enriched of results) {
      const stub = stubs.find(s => s.name.toLowerCase() === enriched.name.toLowerCase())
      if (stub && enriched.description) {
        await spec.applyEnrichment(stub, enriched)
        console.log(`  ✅ Enriched ${spec.kindLabel}: ${stub.name}`)
      }
    }
  } catch (err) {
    console.warn(`⚠️ ${spec.apiErrorLabel} enrichment failed (non-critical):`, err)
  }
}

/**
 * Enrich stub NPCs that were auto-created mid-scene with no description.
 *
 * After `applyWorldUpdates` commits, any NPC introduced by the AI without
 * a description exists as a bare name in the DB. This makes a single
 * lightweight AI call to flesh them out based on the resolved scene text,
 * then persists the result.
 */
export async function enrichStubNPCs(campaignId: string, sceneText: string): Promise<void> {
  return enrichStubEntities<{ id: string; name: string }>(campaignId, sceneText, {
    kindLabel: 'NPC',
    apiErrorLabel: 'NPC',
    requestType: 'npc_enrichment',
    findStubs: (campaignId, cutoff) => prisma.nPC.findMany({
      where: { campaignId, description: null, createdAt: { gte: cutoff } },
      select: { id: true, name: true }
    }),
    buildPrompt: (sceneText, stubs) => {
      const nameList = stubs.map(n => `- ${n.name}`).join('\n')
      return `You are a TTRPG game master. The following scene just resolved:\n\n${sceneText}\n\nThese NPCs were introduced for the first time:\n${nameList}\n\nFor each NPC, write a SHORT 1-2 sentence description (appearance, role, or personality) based on how they appear in the scene. If the scene doesn't mention them explicitly, invent something consistent with the fiction.\n\nRespond with valid JSON:\n{"npcs": [{"name": "...", "description": "..."}]}`
    },
    parseResults: (answer) => answer?.npcs,
    applyEnrichment: async (stub, enriched) => {
      await prisma.nPC.update({
        where: { id: stub.id },
        data: { description: enriched.description }
      })
    }
  })
}

/**
 * Enrich stub factions auto-created mid-campaign with no description.
 * Mirror of enrichStubNPCs — same pattern, same non-critical fire-and-forget usage.
 */
export async function enrichStubFactions(campaignId: string, sceneText: string): Promise<void> {
  return enrichStubEntities<{ id: string; name: string }>(campaignId, sceneText, {
    kindLabel: 'faction',
    apiErrorLabel: 'Faction',
    requestType: 'faction_enrichment',
    findStubs: (campaignId, cutoff) => prisma.faction.findMany({
      where: { campaignId, description: '', createdAt: { gte: cutoff } },
      select: { id: true, name: true }
    }),
    buildPrompt: (sceneText, stubs) => {
      const nameList = stubs.map(f => `- ${f.name}`).join('\n')
      return `You are a TTRPG game master. The following scene just resolved:\n\n${sceneText}\n\nThese factions or groups were introduced for the first time:\n${nameList}\n\nFor each faction, write a SHORT 1-2 sentence description (what they are, their role or agenda) based on context from the scene. Invent something consistent with the fiction if they aren't explicitly described.\n\nRespond with valid JSON:\n{"factions": [{"name": "...", "description": "...", "goals": "..."}]}`
    },
    parseResults: (answer) => answer?.factions,
    applyEnrichment: async (stub, enriched) => {
      await prisma.faction.update({
        where: { id: stub.id },
        data: {
          description: enriched.description,
          ...(enriched.goals ? { goals: enriched.goals } : {})
        }
      })
    }
  })
}

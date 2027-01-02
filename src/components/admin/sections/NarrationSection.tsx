'use client'

import type { HealthBand } from '@/lib/game/campaignHealthBands'
import { authenticatedFetch } from '@/lib/clientAuth'
import { useState } from 'react'
import { SectionHeader } from '@/components/ui/section-header'
import { SettingDisclosure } from '@/components/admin/SettingDisclosure'
import { gmInstructionsSummary, worldSeedSummary, playStyleSummary, openingQuestSummary, moderationSummary, simulationSummary, hasPaidGenerators } from '@/lib/admin/settingSummaries'
import { FieldHelp } from '@/components/ui/field-help'
import { Textarea } from '@/components/ui/textarea'
import { Select } from '@/components/ui/select'
import { playStyleFor, PLAY_STYLE_LIST } from '@/lib/game/playStyles'
import { Checkbox } from '@/components/ui/checkbox'
import { Button } from '@/components/ui/button'
import { parseCorruptionTheme } from '@/lib/game/corruption'
import { Input } from '@/components/ui/input'
import { TIME_SCALE_OPTIONS, timeScaleLabel } from '@/lib/game/timeScale'
import type { CampaignAdmin } from './useCampaignAdmin'

// Colour comes from the engine's band, never from thresholds re-invented
// here. campaignHealthBands.ts is dependency-free precisely so a client
// component can share the rule without pulling Prisma into the bundle.
const HEALTH_BAND_COLORS: Record<HealthBand, string> = {
  good: 'text-myth-good',
  fair: 'text-myth-warn',
  'needs-intervention': 'text-myth-danger',
}

/** What this section does. Called by the page, so nothing typed here is lost by looking at another tab. */
export function useNarration(admin: CampaignAdmin) {
  const { campaignId, campaign, simulationSettings, setSaving, setError } = admin
  const handleSaveAISettings = async () => {
    if (!campaign) return
    setSaving(true)
    
    try {
      const response = await authenticatedFetch(`/api/campaigns/${campaignId}/settings/ai`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          aiSystemPrompt: campaign.aiSystemPrompt,
          initialWorldSeed: campaign.initialWorldSeed,
          contentModerationLevel: campaign.contentModerationLevel,
          playStyle: campaign.playStyle,
          openingQuest: campaign.openingQuest,
        }),
      })

      if (!response.ok) throw new Error('Failed to save')
      
      setError('')
      alert('Settings saved successfully!')
    } catch (err) {
      setError('Failed to save settings')
    } finally {
      setSaving(false)
    }
  }
  const [generatingExtras, setGeneratingExtras] = useState(false)
  const handleGenerateWorldExtras = async () => {
    setGeneratingExtras(true)
    try {
      const response = await authenticatedFetch(`/api/campaigns/${campaignId}/world-extras`, { method: 'POST' })
      const data = await response.json()
      if (!response.ok) throw new Error(data.error || 'Generation failed')
      const parts = []
      if (data.archetypesCreated > 0) parts.push(`${data.archetypesCreated} origin archetypes created`)
      parts.push(
        data.corruptionThemeSet
          ? `corruption theme: "${data.corruptionThemeName}"`
          : data.corruptionThemeName === null
            ? 'no corruption theme — this universe has no power-at-a-cost concept (that\'s a valid outcome)'
            : 'corruption theme already existed'
      )
      parts.push(
        data.advancementTrackSet
          ? `advancement track: ${data.advancementTierCount} ranks`
          : data.advancementTrackOutcome === 'unusable'
            // NOT folded into the "no rank ladder" line below. That line
            // states a fact about the universe; this one says the question
            // never got a usable answer, and running it again may.
            ? 'advancement track FAILED — the generator returned nothing usable. This is not "no ranks", it is a failed call; try again'
            : data.advancementTierCount === null && data.advancementTrackOutcome === 'declined'
              ? 'no advancement track — this universe has no rank ladder (that\'s a valid outcome)'
              : 'advancement track already existed'
      )
      alert(`Done: ${parts.join('; ')}`)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to generate world extras')
    } finally {
      setGeneratingExtras(false)
    }
  }
  const handleSaveSimulationSettings = async () => {
    if (!simulationSettings) return
    setSaving(true)

    try {
      const response = await authenticatedFetch(`/api/campaigns/${campaignId}/settings/simulation`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          factionCap: simulationSettings.factionCap,
          npcCap: simulationSettings.npcCap,
          worldTurnHours: simulationSettings.worldTurnHours,
          timeScaleHoursPerRealHour: simulationSettings.timeScaleHoursPerRealHour,
          mapGenerationEnabled: simulationSettings.mapGenerationEnabled,
          sceneImageGenerationEnabled: simulationSettings.sceneImageGenerationEnabled,
        }),
      })

      if (!response.ok) throw new Error('Failed to save')

      setError('')
      alert('Simulation settings saved successfully!')
    } catch (err) {
      setError('Failed to save simulation settings')
    } finally {
      setSaving(false)
    }
  }

  return { handleSaveAISettings, generatingExtras, handleGenerateWorldExtras, handleSaveSimulationSettings }
}

export function NarrationSection({ admin, section }: { admin: CampaignAdmin; section: ReturnType<typeof useNarration> }) {
  const { campaign, setCampaign, simulationSettings, setSimulationSettings, health, saving } = admin
  const { handleSaveAISettings, generatingExtras, handleGenerateWorldExtras, handleSaveSimulationSettings } = section
  if (!campaign) return null

  return (
    <div className="space-y-4">
      <SectionHeader
        title="Narration & Rules"
        description="Campaign-wide settings that shape every scene MythOS narrates — the founding lore it generates from, the voice it holds to, how strictly player actions are moderated, and how fast the off-screen world moves. Each shows its current value; open one to change it."
      />
      <SettingDisclosure
        title="Game Master Instructions"
        summary={gmInstructionsSummary(campaign.aiSystemPrompt)}
      >
        <div className="flex items-center gap-1.5">
          <label className="block text-sm font-medium text-myth-ink-muted">
            Game Master Instructions
          </label>
          <FieldHelp
            what="Extra instructions layered into every scene MythOS narrates — tone, style, house rules, anything you want its voice to consistently honor."
            whoItAffects="Every scene MythOS narrates for this campaign, for all players."
            whenToUse="You want a consistent narrative voice or a standing rule MythOS should never break."
          />
        </div>
        <Textarea
          wrapperClassName="mt-1 w-full"
          value={campaign.aiSystemPrompt}
          onChange={(e) => setCampaign({ ...campaign, aiSystemPrompt: e.target.value })}
          rows={10}
        />
      </SettingDisclosure>

      <SettingDisclosure
        title="Initial World Seed"
        summary={worldSeedSummary(campaign.initialWorldSeed)}
      >
        <div className="flex items-center gap-1.5">
          <label className="block text-sm font-medium text-myth-ink-muted">
            Initial World Seed
          </label>
          <FieldHelp
            what="The founding lore text the world was generated from. It seeds NPCs, factions, and locations at creation time (and again on a lore reseed) — it isn't re-read on every scene."
            whoItAffects="Only what gets generated at creation or on a future reseed — not scenes already played."
            whenToUse="Correcting or expanding the campaign's founding premise before generating more of the world."
          />
        </div>
        <Textarea
          wrapperClassName="mt-1 w-full"
          value={campaign.initialWorldSeed}
          onChange={(e) => setCampaign({ ...campaign, initialWorldSeed: e.target.value })}
          rows={6}
        />
      </SettingDisclosure>

      <SettingDisclosure title="Play Style" summary={playStyleSummary(campaign.playStyle)}>
        <p className="text-xs text-myth-ink-faint mb-1">
          Changes how actions turn out, starting with the next turn. Nothing that already
          happened is affected.
        </p>
        <Select
          aria-label="Play style"
          wrapperClassName="mt-1 w-full"
          value={playStyleFor(campaign.playStyle).key}
          onChange={(e) => setCampaign({ ...campaign, playStyle: e.target.value })}
        >
          {PLAY_STYLE_LIST.map((style) => (
            <option key={style.key} value={style.key}>{style.label}</option>
          ))}
        </Select>
      </SettingDisclosure>

      {!campaign.scenes?.length && (
        <SettingDisclosure title="Opening Quest" summary={openingQuestSummary(campaign.openingQuest)}>
          <label className="flex cursor-pointer items-center gap-2 text-sm text-myth-ink-muted">
            <Checkbox
              checked={campaign.openingQuest !== false}
              onChange={(e) => setCampaign({ ...campaign, openingQuest: e.target.checked })}
            />
            Open with a quest that shows new players around
          </label>
        </SettingDisclosure>
      )}

      <SettingDisclosure
        title="Content Moderation"
        summary={moderationSummary(campaign.contentModerationLevel)}
      >
        <p className="text-xs text-myth-ink-faint mb-1">
          Player actions are checked before reaching MythOS. Standard allows ordinary
          combat and violence — expected content in this kind of game — while still
          blocking genuinely severe content (sexual content involving minors, self-harm
          instructions, credible threats). Strict blocks anything the moderation filter
          flags, including plain violence.
        </p>
        <Select
          wrapperClassName="mt-1 w-full"
          value={campaign.contentModerationLevel}
          onChange={(e) => setCampaign({ ...campaign, contentModerationLevel: e.target.value })}
        >
          <option value="standard">Standard (default — allows genre-typical violence)</option>
          <option value="strict">Strict (blocks all flagged content, including violence)</option>
        </Select>
      </SettingDisclosure>

      <Button
        variant="primary"
        onClick={handleSaveAISettings}
        disabled={saving}
      >
        {saving ? 'Saving...' : 'Save Settings'}
      </Button>

      <div className="mt-8 pt-6 border-t border-myth-border">
        <h3 className="font-semibold text-myth-ink mb-1">Origin Archetypes & Corruption Theme</h3>
        <p className="text-xs text-myth-ink-faint mb-3">
          New campaigns generate these automatically. If this campaign predates that (or generation
          failed), backfill them here: 4 ready-to-play archetype cards for character creation, and this
          universe&apos;s power-at-a-cost corruption theme — if its fiction has one. Only fills what&apos;s
          missing; never replaces existing cards or an existing theme.
        </p>
        {(() => {
          const theme = parseCorruptionTheme(campaign.corruptionTheme)
          return (
            <div className="mb-3 flex items-center gap-2 text-xs">
              <span className="font-mono uppercase tracking-wider text-myth-ink-faint">Corruption theme</span>
              {theme ? (
                <span className="rounded-full bg-myth-accent/10 px-2.5 py-0.5 font-medium text-myth-accent">
                  {theme.name}
                </span>
              ) : (
                <span className="rounded-full bg-myth-surface-sunken px-2.5 py-0.5 text-myth-ink-faint">
                  Not part of this universe
                </span>
              )}
            </div>
          )
        })()}
        <Button
          variant="primary"
          onClick={handleGenerateWorldExtras}
          disabled={generatingExtras}
        >
          {generatingExtras ? 'Generating...' : 'Generate Archetypes & Corruption Theme'}
        </Button>
      </div>

      {health && (
        <div className="mt-4 rounded-md border border-myth-border bg-myth-surface/50 p-4">
          <div className="flex items-baseline justify-between gap-3 mb-2">
            <h4 className="text-sm font-semibold text-myth-ink">Campaign health</h4>
            {health.assessed && health.score !== null ? (
              <span className={`text-sm font-mono ${HEALTH_BAND_COLORS[health.band ?? 'fair']}`}>
                {health.score}/100
              </span>
            ) : (
              <span className="text-xs text-myth-ink-faint">not yet assessed</span>
            )}
          </div>
          {!health.assessed ? (
            <p className="text-xs text-myth-ink-faint">
              Checked automatically every 5 scenes — this campaign hasn&apos;t reached its first check yet.
            </p>
          ) : (
            <>
              {health.needsIntervention && (
                <p className="text-xs text-myth-danger mb-2">
                  This campaign needs your attention.
                </p>
              )}
              {health.issues.length === 0 ? (
                <p className="text-xs text-myth-ink-faint">No issues flagged at the last check.</p>
              ) : (
                <ul className="text-xs text-myth-ink-muted list-disc pl-4 space-y-1">
                  {health.issues.map((issue, i) => (
                    <li key={i}>{issue}</li>
                  ))}
                </ul>
              )}
              {health.recommendations.length > 0 && (
                <div className="mt-2 pt-2 border-t border-myth-border">
                  <p className="text-xs font-medium text-myth-ink-muted mb-1">Suggested</p>
                  <ul className="text-xs text-myth-ink-faint list-disc pl-4 space-y-1">
                    {health.recommendations.map((rec, i) => (
                      <li key={i}>{rec}</li>
                    ))}
                  </ul>
                </div>
              )}
              {health.lastCheckedAt && (
                <p className="text-[11px] text-myth-ink-faint mt-2">
                  Last checked {new Date(health.lastCheckedAt).toLocaleString()}
                </p>
              )}
            </>
          )}
        </div>
      )}

      {simulationSettings && (
        <SettingDisclosure
          title="World simulation"
          summary={simulationSummary(simulationSettings)}
          // Highlighted when a per-scene generator is on, which
          // is the one thing on this page that silently costs
          // money on every scene the table plays.
          tone={hasPaidGenerators(simulationSettings) ? 'notable' : 'normal'}
        >
          <p className="text-xs text-myth-ink-faint mb-3">
            How many factions/NPCs the world tick simulates each turn. Leave blank to use the default —
            only campaigns whose roster has grown past it need to raise this.
          </p>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-sm font-medium text-myth-ink-muted mb-1">
                Faction cap (default {simulationSettings.defaultFactionCap})
              </label>
              <Input
                type="number"
                min={1}
                placeholder={String(simulationSettings.defaultFactionCap)}
                value={simulationSettings.factionCap ?? ''}
                onChange={(e) =>
                  setSimulationSettings({
                    ...simulationSettings,
                    factionCap: e.target.value === '' ? null : parseInt(e.target.value),
                  })
                }
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-myth-ink-muted mb-1">
                NPC cap (default {simulationSettings.defaultNpcCap})
              </label>
              <Input
                type="number"
                min={1}
                placeholder={String(simulationSettings.defaultNpcCap)}
                value={simulationSettings.npcCap ?? ''}
                onChange={(e) =>
                  setSimulationSettings({
                    ...simulationSettings,
                    npcCap: e.target.value === '' ? null : parseInt(e.target.value),
                  })
                }
              />
            </div>
          </div>
          <div className="mt-4 rounded-md border border-myth-border bg-myth-surface/50 p-3">
            <label className="flex items-start gap-3 cursor-pointer">
              <Checkbox
                wrapperClassName="mt-1 h-4 w-4"
                checked={simulationSettings.mapGenerationEnabled}
                onChange={(e) =>
                  setSimulationSettings({
                    ...simulationSettings,
                    mapGenerationEnabled: e.target.checked,
                  })
                }
              />
              <span>
                <span className="block text-sm font-medium text-myth-ink">Generate battle maps</span>
                <span className="block text-xs text-myth-ink-faint mt-1">
                  Off by default. When on, the first exchange of each new scene makes an extra call to
                  draw a map of the location — useful for tactical play, and a real cost per scene if your
                  table never opens the map. Older maps are cleaned up automatically as new ones are made.
                </span>
              </span>
            </label>
          </div>

          <div className="mt-4 rounded-md border border-myth-border bg-myth-surface/50 p-3">
            <label className="flex items-start gap-3 cursor-pointer">
              <Checkbox
                wrapperClassName="mt-1 h-4 w-4"
                checked={simulationSettings.sceneImageGenerationEnabled}
                onChange={(e) =>
                  setSimulationSettings({
                    ...simulationSettings,
                    sceneImageGenerationEnabled: e.target.checked,
                  })
                }
              />
              <span>
                <span className="block text-sm font-medium text-myth-ink">Generate scene illustrations</span>
                <span className="block text-xs text-myth-ink-faint mt-1">
                  Off by default. When on, the first exchange of each new scene generates one
                  illustration from the resolved narration — a real, recurring cost per scene if your
                  table never looks at the image.
                </span>
              </span>
            </label>
          </div>

          <div className="mt-4">
            <label className="block text-sm font-medium text-myth-ink-muted mb-1">
              World advances every N in-game hours (default {simulationSettings.defaultWorldTurnHours})
            </label>
            <p className="text-xs text-myth-ink-faint mb-2">
              Factions and NPCs move with story time, not per action — the off-screen world advances once
              this many fictional hours have passed in play. Lower = a more restless world.
            </p>
            <Input
              wrapperClassName="w-full max-w-xs"
              type="number"
              min={1}
              placeholder={String(simulationSettings.defaultWorldTurnHours)}
              value={simulationSettings.worldTurnHours ?? ''}
              onChange={(e) =>
                setSimulationSettings({
                  ...simulationSettings,
                  worldTurnHours: e.target.value === '' ? null : parseInt(e.target.value),
                })
              }
            />
          </div>

          <div className="mt-4">
            <label htmlFor="time-speed" className="block text-sm font-medium text-myth-ink-muted mb-1">
              Time between scenes
            </label>
            <p className="text-xs text-myth-ink-faint mb-2">
              How fast the calendar moves while nobody is playing. It catches up once a day.
              Faster time changes the seasons sooner, but factions and people still act about once a
              day, and the date can jump in the middle of an open scene. Nearly still leaves the world
              mostly waiting for you.
            </p>
            <Select
              id="time-speed"
              wrapperClassName="w-full max-w-xs"
              value={String(
                simulationSettings.timeScaleHoursPerRealHour === 1
                  ? null
                  : simulationSettings.timeScaleHoursPerRealHour
              )}
              onChange={(e) =>
                setSimulationSettings({
                  ...simulationSettings,
                  timeScaleHoursPerRealHour: e.target.value === 'null' ? null : Number(e.target.value),
                })
              }
            >
              {TIME_SCALE_OPTIONS.map((option) => (
                <option key={String(option.value)} value={String(option.value)}>{option.label}</option>
              ))}
              {timeScaleLabel(simulationSettings.timeScaleHoursPerRealHour).startsWith('Custom') && (
                <option value={String(simulationSettings.timeScaleHoursPerRealHour)}>
                  {timeScaleLabel(simulationSettings.timeScaleHoursPerRealHour)}
                </option>
              )}
            </Select>
          </div>
          <Button
            variant="primary"
            className="mt-3"
            onClick={handleSaveSimulationSettings}
            disabled={saving}
          >
            {saving ? 'Saving...' : 'Save Simulation Settings'}
          </Button>
        </SettingDisclosure>
      )}
    </div>
  )
}

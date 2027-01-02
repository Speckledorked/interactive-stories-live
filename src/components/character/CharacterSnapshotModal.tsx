// src/components/character/CharacterSnapshotModal.tsx
// Quick character state reference modal for use during story scenes

'use client'

import { moneyName } from '@/lib/money'
import { useEffect, useState } from 'react'
import { useEscapeKey } from '@/hooks/useEscapeKey'
import HarmTracker, { HARM_STATUS_COLORS, healthRemaining } from './HarmTracker'
import { gatherStats, statLabelFor, type StatKey, type StoredStatLabels } from '@/lib/game/statLabels'
import { harmThemeFor } from '@/lib/game/harm'
import { clampHarm, getHarmStatus } from '@/lib/game/harm'
import StatBar from './StatBar'
import CharacterAvatar from './CharacterAvatar'
import ConsequenceBadge from './ConsequenceBadge'
import PledgeList from './PledgeList'
import type { PledgeForSheet } from '@/lib/game/pledges'
import { Button } from '@/components/ui/button'
import { Tabs } from '@/components/ui/tabs'
import { Backpack, BarChart3, Coins, Handshake, HeartHandshake, Sparkles, Swords, X } from 'lucide-react'
import { IconButton } from '@/components/ui/icon-button'
import { activeTexts } from '@/lib/game/consequenceRecords'
import { CONSEQUENCE_LABELS } from '@/lib/game/consequenceLabels'
import { parseAdvancementTrack, tierProgress, slotProgress } from '@/lib/game/advancementTrack'

interface CharacterSnapshotModalProps {
  characterId: string
  campaignId: string
  isOpen: boolean
  onClose: () => void
}

interface CharacterData {
  id: string
  name: string
  pronouns?: string
  portraitUrl?: string | null
  concept?: string
  description?: string
  appearance?: string
  personality?: string
  currentLocation?: string
  harm: number
  stats?: any
  conditions?: any
  inventory?: any
  equipment?: any
  resources?: any
  perks?: any
  consequences?: any
  promises?: PledgeForSheet[]
  relationships?: any
  moves?: string[]
  advancementTier?: string | null
  capabilitySummary?: { known?: Array<{ domain: string }> } | null
  /** The campaign's ladder — see the character route's comment on why. */
  campaign?: { universe?: string | null; advancementTrack?: unknown; harmTheme?: unknown; statLabels?: StoredStatLabels | null } | null
}

export default function CharacterSnapshotModal({
  characterId,
  campaignId,
  isOpen,
  onClose
}: CharacterSnapshotModalProps) {
  const [character, setCharacter] = useState<CharacterData | null>(null)
  const [loading, setLoading] = useState(false)
  const [activeTab, setActiveTab] = useState<'stats' | 'inventory' | 'relationships'>('stats')

  useEffect(() => {
    if (isOpen && characterId) {
      loadCharacter()
    }
  }, [isOpen, characterId])

  // Close on escape key. Called unconditionally (before the `if (!isOpen)
  // return null` below) rather than being skipped via an early return, so
  // this component calls the same hooks in the same order every render —
  // this component is mounted whenever a character is selected and stays
  // mounted as `isOpen` toggles (see story/page.tsx), so a hook declared
  // after that early return would be called a different number of times
  // between renders of the same instance.
  useEscapeKey(onClose, isOpen)

  const loadCharacter = async () => {
    setLoading(true)
    try {
      const response = await fetch(`/api/campaigns/${campaignId}/characters/${characterId}`)
      if (response.ok) {
        const data = await response.json()
        setCharacter(data)
      }
    } catch (error) {
      console.error('Failed to load character:', error)
    } finally {
      setLoading(false)
    }
  }

  if (!isOpen) return null

  // Close on background click
  const handleBackgroundClick = (e: React.MouseEvent) => {
    if (e.target === e.currentTarget) {
      onClose()
    }
  }

  // Parse stats
  const statLabels = character?.campaign?.statLabels
  const statEntries = Object.entries(gatherStats(character?.stats, statLabels))

  // Progression, derived exactly as the full sheet derives it — same parser,
  // same helpers, same null-is-an-answer rule. A universe with no ladder
  // renders nothing here rather than an empty heading.
  const advancementTrack = parseAdvancementTrack(character?.campaign?.advancementTrack)
  // This heading used to read the literal word "HARM" — the engine's own
  // name for the track, shown to players in every campaign regardless of
  // what that campaign calls it.
  const harmTheme = harmThemeFor(character?.campaign?.harmTheme)
  const tier = tierProgress(advancementTrack, character?.advancementTier)
  const slots = slotProgress(advancementTrack, (character?.capabilitySummary?.known || []).map(k => k.domain))

  // Parse consequences
  const consequences = character?.consequences as any || {}
  const pledges = character?.promises || []
  const allConsequences = [
    ...pledges.filter((p) => !p.settled).map((p) => ({ type: 'promise' as const, description: p.text })),
    ...activeTexts(consequences.debts).map((d: string) => ({ type: 'debt' as const, description: d })),
    ...activeTexts(consequences.enemies).map((e: string) => ({ type: 'enemy' as const, description: e })),
    ...activeTexts(consequences.longTermThreats).map((t: string) => ({ type: 'longTermThreat' as const, description: t }))
  ]

  // Parse inventory
  const inventory = character?.inventory as any || {}
  const items = inventory.items || []

  // Parse equipment
  const equipment = character?.equipment as any || {}

  // Parse resources
  const resources = character?.resources as any || {}

  // Parse perks
  const perks = character?.perks as any || []
  const perksList = Array.isArray(perks) ? perks : []

  // Parse conditions
  const conditions = character?.conditions as any || {}
  const conditionsList = conditions.conditions || []

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm"
      onClick={handleBackgroundClick}
    >
      <div className="bg-myth-surface-raised rounded-lg border border-myth-border shadow-2xl shadow-black/50 max-w-2xl w-full mx-4 max-h-[90vh] overflow-hidden flex flex-col">
        {/* Header */}
        <div className="p-4 border-b border-myth-border bg-myth-surface-sunken">
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-center gap-3 flex-1">
              {character && <CharacterAvatar name={character.name} imageUrl={character.portraitUrl} size="md" />}
              <div>
                <h2 className="font-display text-xl text-myth-ink">
                  {character?.name || 'Loading...'}
                </h2>
                {character?.pronouns && (
                  <p className="text-sm text-myth-ink-muted">{character.pronouns}</p>
                )}
                {character?.concept && (
                  <p className="text-sm text-myth-ink-muted italic">{character.concept}</p>
                )}
              </div>
            </div>
            <IconButton icon={X} label="Close character snapshot" onClick={onClose} />
          </div>

          {/* Quick Info */}
          {character && (
            <div className="mt-3 grid grid-cols-2 gap-3">
              {character.currentLocation && (
                <div className="text-xs">
                  <span className="text-myth-ink-faint">Location: </span>
                  <span className="text-myth-ink-muted">{character.currentLocation}</span>
                </div>
              )}
              {/* Counts down from full, matching HarmTracker and the sheet.
                  This previously printed the raw harm value under a "Health"
                  label, so an unharmed character read "Health: 0/6". */}
              <div className="text-xs">
                <span className="text-myth-ink-faint">Health: </span>
                <span className={`font-semibold ${HARM_STATUS_COLORS[getHarmStatus(clampHarm(character.harm)).status] ?? 'text-myth-ink-muted'}`}>
                  {healthRemaining(character.harm).remaining}/{healthRemaining(character.harm).max}
                </span>
              </div>
            </div>
          )}
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto">
          {loading ? (
            <div className="flex items-center justify-center p-12">
              <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-myth-accent"></div>
            </div>
          ) : character ? (
            <>
              <Tabs
                variant="underline"
                fullWidth
                aria-label="Character snapshot sections"
                value={activeTab}
                onChange={(key) => setActiveTab(key as any)}
                className="sticky top-0 z-10 bg-myth-surface-sunken"
                items={[
                  { key: 'stats', label: 'Stats & Status', icon: BarChart3 },
                  { key: 'inventory', label: 'Inventory', icon: Backpack },
                  { key: 'relationships', label: 'Ties', icon: HeartHandshake },
                ]}
              />

              {/* Tab Content */}
              <div className="p-4">
                {activeTab === 'stats' && (
                  <div className="space-y-4">
                    {/* Harm Tracker */}
                    <div>
                      <h3 className="text-sm font-medium uppercase tracking-wide text-myth-ink-faint mb-2">{harmTheme.name}</h3>
                      <HarmTracker current={character.harm} max={6} />
                    </div>

                    {/* Advancement — compact. This is the in-play quick
                        reference, so it states position and fill and stops
                        there; the full sheet carries the same data with more
                        room. Hidden entirely when the universe has no track,
                        matching the sheet. */}
                    {(tier || slots.length > 0) && (
                      <div>
                        <h3 className="text-sm font-medium uppercase tracking-wide text-myth-ink-faint mb-2">ADVANCEMENT</h3>
                        {tier && (
                          <div className="mb-2">
                            <div className="flex items-baseline justify-between gap-2">
                              <span className="text-sm font-medium text-myth-ink">{tier.label}</span>
                              <span className="text-xs text-myth-ink-faint">
                                {tier.unplaced ? `starts at: ${tier.next}` : tier.next ? `next: ${tier.next}` : 'highest'}
                              </span>
                            </div>
                            <div className="mt-1 flex gap-1" aria-label={tier.unplaced ? `No rank recorded; ${tier.total} ranks in this world` : `Rank ${tier.index + 1} of ${tier.total}`}>
                              {Array.from({ length: tier.total }).map((_, i) => (
                                <div
                                  key={i}
                                  className={`h-1.5 flex-1 rounded-full ${i <= tier.index ? 'bg-myth-accent' : 'bg-myth-surface-sunken'}`}
                                />
                              ))}
                            </div>
                          </div>
                        )}
                        {slots.map(group => (
                          <div key={group.key} className="mt-2 flex items-baseline justify-between gap-2">
                            <span className="text-sm text-myth-ink-muted">{group.label}</span>
                            <span className="text-xs font-medium text-myth-ink-faint">
                              {group.filled}/{group.capacity}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Stats */}
                    {statEntries.length > 0 && (
                      <div>
                        <h3 className="text-sm font-medium uppercase tracking-wide text-myth-ink-faint mb-2">ATTRIBUTES</h3>
                        <div className="space-y-2">
                          {statEntries.map(([stat, value]) => (
                            <StatBar key={stat} name={statLabelFor(stat as StatKey, statLabels).label} value={value} />
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Conditions */}
                    {conditionsList.length > 0 && (
                      <div>
                        <h3 className="text-sm font-medium uppercase tracking-wide text-myth-ink-faint mb-2">CONDITIONS</h3>
                        <div className="flex flex-wrap gap-2">
                          {conditionsList.map((cond: any, idx: number) => (
                            <span
                              key={idx}
                              className="px-3 py-1 bg-myth-danger/10 text-myth-danger rounded-full text-xs font-medium border border-myth-danger/30"
                            >
                              {typeof cond === 'string' ? cond : cond.name}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Perks */}
                    {perksList.length > 0 && (
                      <div>
                        <h3 className="text-sm font-medium uppercase tracking-wide text-myth-ink-faint mb-2">PERKS & ABILITIES</h3>
                        <div className="space-y-2">
                          {perksList.slice(0, 5).map((perk: any, idx: number) => (
                            <div key={idx} className="bg-myth-surface-sunken rounded-lg p-3 border border-myth-border">
                              <div className="font-medium text-myth-ink text-sm">
                                {perk.name || perk}
                              </div>
                              {perk.description && (
                                <p className="text-xs text-myth-ink-muted mt-1">{perk.description}</p>
                              )}
                            </div>
                          ))}
                          {perksList.length > 5 && (
                            <p className="text-xs text-myth-ink-faint italic">
                              +{perksList.length - 5} more...
                            </p>
                          )}
                        </div>
                      </div>
                    )}

                    {/* Consequences */}
                    {allConsequences.length > 0 && (
                      <div>
                        <h3 className="text-sm font-medium uppercase tracking-wide text-myth-ink-faint mb-2">CONSEQUENCES</h3>
                        <div className="space-y-2">
                          {allConsequences.map((cons, idx) => (
                            <ConsequenceBadge key={idx} type={cons.type} description={cons.description} />
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {activeTab === 'inventory' && (
                  <div className="space-y-4">
                    {/* Equipment */}
                    {(equipment.weapon || equipment.armor || equipment.misc) && (
                      <div>
                        <h3 className="text-sm font-medium uppercase tracking-wide text-myth-ink-faint mb-2">EQUIPPED</h3>
                        <div className="space-y-2">
                          {equipment.weapon && (
                            <div className="bg-myth-surface-sunken rounded-lg p-3 border border-myth-border">
                              <span className="text-xs text-myth-ink-faint">Weapon:</span>
                              <p className="text-myth-ink font-medium">
                                {typeof equipment.weapon === 'string' ? equipment.weapon : equipment.weapon.name}
                              </p>
                            </div>
                          )}
                          {equipment.armor && (
                            <div className="bg-myth-surface-sunken rounded-lg p-3 border border-myth-border">
                              <span className="text-xs text-myth-ink-faint">Armor:</span>
                              <p className="text-myth-ink font-medium">
                                {typeof equipment.armor === 'string' ? equipment.armor : equipment.armor.name}
                              </p>
                            </div>
                          )}
                        </div>
                      </div>
                    )}

                    {/* Inventory Items */}
                    {items.length > 0 && (
                      <div>
                        <h3 className="text-sm font-medium uppercase tracking-wide text-myth-ink-faint mb-2">INVENTORY</h3>
                        <div className="grid grid-cols-2 gap-2">
                          {items.map((item: any, idx: number) => (
                            <div key={idx} className="bg-myth-surface-sunken rounded-lg p-2 border border-myth-border">
                              <div className="text-sm text-myth-ink font-medium">
                                {typeof item === 'string' ? item : item.name}
                              </div>
                              {item.quantity && (
                                <div className="text-xs text-myth-ink-faint">×{item.quantity}</div>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Resources */}
                    {(resources.gold !== undefined || resources.contacts?.length > 0) && (
                      <div>
                        <h3 className="text-sm font-medium uppercase tracking-wide text-myth-ink-faint mb-2">RESOURCES</h3>
                        <div className="space-y-2">
                          {resources.gold !== undefined && (
                            <div className="flex items-center justify-between bg-myth-surface-sunken rounded-lg p-3 border border-myth-border">
                              <span className="text-myth-ink-muted">{moneyName(character?.campaign?.universe).label}</span>
                              <span className="text-myth-ink font-bold">{resources.gold}</span>
                            </div>
                          )}
                          {resources.contacts && resources.contacts.length > 0 && (
                            <div className="bg-myth-surface-sunken rounded-lg p-3 border border-myth-border">
                              <span className="text-xs text-myth-ink-faint block mb-1">Contacts:</span>
                              <div className="flex flex-wrap gap-1">
                                {resources.contacts.map((contact: string, idx: number) => (
                                  <span key={idx} className="text-xs bg-myth-surface text-myth-ink-muted px-2 py-1 rounded border border-myth-border">
                                    {contact}
                                  </span>
                                ))}
                              </div>
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {activeTab === 'relationships' && (
                  <div className="space-y-4">
                    <p className="text-sm text-myth-ink-muted italic">
                      The promises, debts, enemies and lasting threats your choices have created.
                    </p>

                    {allConsequences.filter(c => c.type === 'enemy').length > 0 && (
                      <div>
                        <h3 className="mb-2 flex items-center gap-1.5 text-sm font-medium text-myth-danger"><Swords className="h-4 w-4" />{CONSEQUENCE_LABELS.enemy.heading}</h3>
                        <div className="space-y-2">
                          {allConsequences
                            .filter(c => c.type === 'enemy')
                            .map((cons, idx) => (
                              <div key={idx} className="bg-myth-danger/10 rounded-lg p-3 border border-myth-danger/30">
                                <p className="text-sm text-myth-danger">{cons.description}</p>
                              </div>
                            ))}
                        </div>
                      </div>
                    )}

                    {pledges.length > 0 && (
                      <div>
                        <h3 className="mb-2 flex items-center gap-1.5 text-sm font-medium text-myth-good"><Handshake className="h-4 w-4" />{CONSEQUENCE_LABELS.promise.heading}</h3>
                        <PledgeList campaignId={campaignId} pledges={pledges} />
                      </div>
                    )}

                    {allConsequences.filter(c => c.type === 'debt').length > 0 && (
                      <div>
                        {/* #475: "DEBTS", bare, was the whole bug. This list
                            is Character.consequences.debts — freeform strings
                            with no link to Debt.status, so an entry here can
                            never be marked settled and may describe an
                            obligation paid off in fiction long ago. #292
                            relabelled it "Noted Debt" in ConsequenceBadge and
                            this heading never heard about it, so the character
                            sheet went on presenting possibly-settled flavour
                            text as live obligations. Both now read the same
                            copy from lib/game/consequenceLabels.ts. */}
                        <h3 className="mb-2 flex items-center gap-1.5 text-sm font-medium text-myth-warn"><Coins className="h-4 w-4" />{CONSEQUENCE_LABELS.debt.heading}</h3>
                        {CONSEQUENCE_LABELS.debt.note && (
                          <p className="mb-2 text-xs text-myth-ink-faint">{CONSEQUENCE_LABELS.debt.note}</p>
                        )}
                        <div className="space-y-2">
                          {allConsequences
                            .filter(c => c.type === 'debt')
                            .map((cons, idx) => (
                              <div key={idx} className="bg-myth-warn/10 rounded-lg p-3 border border-myth-warn/30">
                                <p className="text-sm text-myth-warn">{cons.description}</p>
                              </div>
                            ))}
                        </div>
                      </div>
                    )}

                    {allConsequences.length === 0 && pledges.length === 0 && (
                      <div className="text-center py-8 text-myth-ink-faint">
                        <Sparkles className="mx-auto mb-2 h-8 w-8 text-myth-ink-faint" />
                        <p className="text-sm">No lasting ties yet</p>
                        <p className="text-xs mt-1">Your actions will shape these over time</p>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </>
          ) : (
            <div className="text-center py-12 text-myth-ink-faint">
              <p>Character not found</p>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="p-4 border-t border-myth-border bg-myth-surface-sunken">
          <div className="flex items-center justify-between">
            <Button
              variant="secondary"
              onClick={onClose}
            >
              Close
            </Button>
            <a
              href={`/campaigns/${campaignId}/characters/${characterId}`}
              className="rounded-md bg-myth-accent px-4 py-2 text-sm font-medium text-myth-accent-ink transition-colors hover:bg-myth-accent-hover"
              target="_blank"
            >
              Full Character Sheet
            </a>
          </div>
        </div>
      </div>
    </div>
  )
}

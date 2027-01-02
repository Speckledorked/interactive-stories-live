// src/app/campaigns/page.tsx
// Campaign list — every session's entry point. Migrated onto the myth
// design system (see docs/design-system.md): EmptyState for the
// zero-campaigns state, myth tokens throughout. Each campaign renders as a
// large chronicle card (CampaignChronicleCard) in a responsive grid — the
// whole card is the "enter this world" interaction, with Edit/Delete as
// quiet floating icon buttons rather than competing full-width buttons.
// The cinematic header reuses the freshest campaign's own hero art as its
// backdrop rather than any separate generated/stock asset.

'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { ChevronLeft, ChevronRight, Pencil, Plus, Scroll, X } from 'lucide-react'
import { authenticatedFetch, isAuthenticated, getLastCampaignId } from '@/lib/clientAuth'
import { fontDisplay } from '@/lib/fonts'
import { TavernPage } from '@/components/tavern/TavernPage'
import { TavernHeader } from '@/components/tavern/TavernHeader'
import { TavernNav } from '@/components/tavern/TavernNav'
import { EmptyState } from '@/components/ui/empty-state'
import { CampaignChronicleCard } from '@/components/campaigns/CampaignChronicleCard'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { Textarea } from '@/components/ui/textarea'
import { Select } from '@/components/ui/select'
import { PLAY_STYLE_LIST, playStyleFor } from '@/lib/game/playStyles'
import { Checkbox } from '@/components/ui/checkbox'
import { LeaveCampaignDialog } from '@/components/campaigns/LeaveCampaignDialog'
import { IconButton } from '@/components/ui/icon-button'
import { HEADER_OFFSET } from '@/components/tavern/headerOffset'

// #493: how the creation modal follows its job. Stages take tens of seconds
// each, so a tighter interval would be polling for its own sake.
const CREATION_POLL_INTERVAL_MS = 2000
// How long this modal will claim to know what is happening. Not a timeout on
// the creation itself — the worker carries on regardless, and the finished
// campaign appears in the list either way.
const CREATION_POLL_DEADLINE_MS = 5 * 60 * 1000

interface Campaign {
  id: string
  title: string
  description: string
  universe: string
  userRole: 'ADMIN' | 'PLAYER'
  updatedAt: string
  createdAt: string
  heroImageUrl: string | null
  heroImageStatus: string | null
  _count: {
    characters: number
    scenes: number
    memberships: number
  }
}

export default function CampaignsPage() {
  const router = useRouter()
  const [campaigns, setCampaigns] = useState<Campaign[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [showCreateModal, setShowCreateModal] = useState(false)
  const [deletingCampaignId, setDeletingCampaignId] = useState<string | null>(null)
  const [leaving, setLeaving] = useState<Campaign | null>(null)
  const [lastCampaignId, setLastCampaignId] = useState<string | null>(null)

  useEffect(() => {
    if (!isAuthenticated()) {
      router.push('/login')
      return
    }

    setLastCampaignId(getLastCampaignId())
    loadCampaigns()
  }, [router])

  const loadCampaigns = async () => {
    try {
      const response = await authenticatedFetch('/api/campaigns')
      if (!response.ok) throw new Error('Failed to load campaigns')

      const data = await response.json()
      // Most-recently-played first — same ordering the cinematic header's
      // backdrop pick relies on, so the featured art always corresponds to
      // (or is the closest available stand-in for) the first card shown,
      // rather than two independent sorts disagreeing with each other.
      const sorted = [...data.campaigns].sort(
        (a: Campaign, b: Campaign) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
      )
      setCampaigns(sorted)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load campaigns')
    } finally {
      setLoading(false)
    }
  }

  const handleDeleteCampaign = async (campaignId: string) => {
    if (!confirm('Are you sure you want to delete this campaign? This action cannot be undone.')) {
      return
    }

    setDeletingCampaignId(campaignId)
    try {
      const response = await authenticatedFetch(`/api/campaigns/${campaignId}`, {
        method: 'DELETE'
      })

      if (!response.ok) throw new Error('Failed to delete campaign')

      setCampaigns(campaigns.filter(c => c.id !== campaignId))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete campaign')
    } finally {
      setDeletingCampaignId(null)
    }
  }

  // Cinematic header backdrop: the closest-to-the-top campaign (campaigns
  // is already sorted most-recently-played first, see loadCampaigns) that
  // actually has ready hero art, not a separate generated/stock image —
  // "your worlds" should feel like they're looking back at you. Usually
  // this is literally the first card; falls through to the next one down
  // only when the freshest campaign has no art yet.
  const backdropUrl = campaigns.find((c) => c.heroImageStatus === 'READY' && c.heroImageUrl)?.heroImageUrl ?? null

  return (
    <TavernPage>
      <TavernHeader wordmark />

      {/* Content */}
      <main className={`max-w-2xl lg:max-w-6xl mx-auto px-4 ${HEADER_OFFSET} pb-28`}>
        {/* Nobody with no campaigns needs a banner over an empty list. */}
        {campaigns.length > 0 && (
        <>
        {/* Cinematic header — the freshest world's own hero art fills the
            box, text sits over it via gradient. Mirrors CampaignHero.tsx's
            proven pattern exactly rather than a bespoke side-by-side
            layout, so the text is always sized by content, never pushed
            out of view by the art. */}
        <div data-theme={backdropUrl ? 'dark' : undefined} className="relative overflow-hidden rounded-lg border border-myth-border bg-myth-surface">
          {backdropUrl && (
            <>
              {/* eslint-disable-next-line @next/next/no-img-element -- no next/image remote-host config exists yet; matches CampaignHero.tsx's convention. */}
              <img src={backdropUrl} alt="" className="absolute inset-0 h-full w-full object-cover" />
              <div className="art-shade absolute inset-0" />
            </>
          )}
          <div className={`relative flex flex-wrap items-start justify-between gap-4 px-6 ${backdropUrl ? 'py-10 sm:py-14' : 'py-8'}`}>
            <div>
              <h1 className="font-display text-3xl font-semibold text-myth-ink sm:text-5xl">Your Campaigns</h1>
              <div className="mt-3 h-px w-16 bg-myth-gold/50" />
              {/* This line promised the opposite of the product: "remembered
                  exactly as you left it" describes a save file, and MythOS's
                  whole thesis is that it isn't one. The README opens with
                  "The world doesn't wait for you," the masthead says "THE
                  WORLD REMEMBERS," and the simulation really does keep
                  running — wars resolve, factions fall, clocks advance while
                  nobody is at the table (#396). A returning player who was
                  told nothing changed would read every one of those as a bug. */}
              <p className="mt-3 max-w-sm text-sm italic text-myth-ink-muted">
                Every world you&rsquo;ve stepped into. None of them waited.
              </p>
            </div>
            <Button
              variant="primary"
              onClick={() => setShowCreateModal(true)}
            >
              <Plus className="w-4 h-4" />
              <span>New Campaign</span>
            </Button>
          </div>
        </div>
        </>
        )}

        {error && (
          <div className="mt-6 rounded-lg border border-myth-danger/30 bg-myth-danger/10 px-4 py-3 text-sm text-myth-danger">
            {error}
          </div>
        )}

        <div className="mt-8">
          {loading ? (
            <div className="flex justify-center py-16">
              <div className="h-10 w-10 animate-spin rounded-full border-b-2 border-myth-accent" />
            </div>
          ) : campaigns.length === 0 ? (
            <EmptyState
              icon={<Scroll className="h-6 w-6" />}
              title="Where does your story begin?"
              description="Pick a world, or make up your own. If a friend invited you, open the link they sent."
              action={{ label: 'Choose a world', onClick: () => setShowCreateModal(true) }}
            />
          ) : (
            <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 xl:grid-cols-3">
              {campaigns.map((campaign) => (
                <CampaignChronicleCard
                  key={campaign.id}
                  id={campaign.id}
                  title={campaign.title}
                  description={campaign.description}
                  userRole={campaign.userRole}
                  updatedAt={campaign.updatedAt}
                  heroImageUrl={campaign.heroImageUrl}
                  heroImageStatus={campaign.heroImageStatus}
                  playerCount={campaign._count.memberships}
                  sessionCount={campaign._count.scenes}
                  deleting={deletingCampaignId === campaign.id}
                  onEnter={() => router.push(`/campaigns/${campaign.id}`)}
                  onEdit={() => router.push(`/campaigns/${campaign.id}/admin?tab=settings`)}
                  onDelete={() => handleDeleteCampaign(campaign.id)}
                  onLeave={campaign._count.memberships > 1 ? () => setLeaving(campaign) : undefined}
                />
              ))}
            </div>
          )}
        </div>

        {/* A line from the codex, styled like a manuscript pull-quote
            rather than an incidental card. */}
        {campaigns.length > 0 && <div className="mt-10 border-l-2 border-myth-gold/50 pl-5">
          <p className="font-mono text-xs uppercase tracking-wider text-myth-gold">From the MythOS Codex</p>
          <p className="mt-2 font-display text-lg italic leading-relaxed text-myth-ink-muted sm:text-xl">
            &ldquo;The greatest stories aren&rsquo;t written&hellip; They&rsquo;re lived.&rdquo;
          </p>
        </div>}
      </main>

      <TavernNav campaignId={lastCampaignId || undefined} />

      {leaving && (
        <LeaveCampaignDialog
          campaign={leaving}
          onClose={() => setLeaving(null)}
          onLeft={() => {
            setCampaigns((all) => all.filter((c) => c.id !== leaving.id))
            setLeaving(null)
          }}
        />
      )}

      {showCreateModal && (
        <CreateCampaignModal
          onClose={() => setShowCreateModal(false)}
          onSuccess={(campaignId) => router.push(`/campaigns/${campaignId}`)}
        />
      )}
    </TavernPage>
  )
}

// Template definitions (mirrors campaign-templates.ts, kept here to avoid server imports in client component)
const TEMPLATES = [
  {
    id: 'pbta-fantasy',
    name: 'Fantasy Adventure',
    description: 'Adventure with ruins, monsters, and rival factions.',
    universe: 'High Fantasy',
    emoji: '⚔️'
  },
  {
    id: 'mha-ua-arc',
    name: 'MHA: UA Arc',
    description: 'Superhero academy under attack. Quirks, villains, and heroic growth.',
    universe: 'Modern Superhero',
    emoji: '🦸'
  },
  {
    id: 'monster-of-the-week',
    name: 'Monster of the Week',
    description: 'Hunters investigating supernatural threats in the modern world.',
    universe: 'Modern Horror',
    emoji: '🔦'
  }
]

// Create Campaign Modal Component
function CreateCampaignModal({
  onClose,
  onSuccess
}: {
  onClose: () => void
  onSuccess: (campaignId: string) => void
}) {
  const [selectedTemplate, setSelectedTemplate] = useState<string | null>(null) // null = custom
  const [step, setStep] = useState<'template' | 'details'>('template')
  const [formData, setFormData] = useState({
    title: '',
    description: '',
    universe: '',
    aiSystemPrompt: '',
    initialWorldSeed: ''
  })
  // Empty means MythOS picks the one that suits the premise.
  const [playStyle, setPlayStyle] = useState('')
  const [openingQuest, setOpeningQuest] = useState(true)
  const [loreUrl, setLoreUrl] = useState('')
  const [loreCrawlWiki, setLoreCrawlWiki] = useState(true)
  // Everything that has a good answer already.
  const [showMore, setShowMore] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  // #493: the creation job's current stage, in words. Null until the job
  // reports one, so the button keeps its old label until there is something
  // truer to say.
  const [stageLabel, setStageLabel] = useState<string | null>(null)

  const selectedTpl = selectedTemplate ? TEMPLATES.find(t => t.id === selectedTemplate) : null

  const handleTemplateSelect = (templateId: string | null) => {
    setSelectedTemplate(templateId)
    if (templateId === null) {
      // Custom — clear pre-fills, show all fields
      setFormData(f => ({ ...f, universe: '', aiSystemPrompt: '', initialWorldSeed: '' }))
    } else {
      // Template — pre-fill universe for display; server fills the rest
      const tpl = TEMPLATES.find(t => t.id === templateId)
      setFormData(f => ({ ...f, universe: tpl?.universe || '' }))
    }
    setStep('details')
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setLoading(true)
    setError('')

    try {
      const payload: any = {
        title: formData.title,
        description: formData.description
      }
      if (playStyle) payload.playStyle = playStyle
      if (!openingQuest) payload.openingQuest = false

      if (selectedTemplate) {
        payload.templateId = selectedTemplate
        if (formData.universe && formData.universe !== selectedTpl?.universe) payload.universe = formData.universe
        if (formData.aiSystemPrompt) payload.aiSystemPrompt = formData.aiSystemPrompt
        if (formData.initialWorldSeed) payload.initialWorldSeed = formData.initialWorldSeed
      } else {
        // Custom — send everything
        payload.universe = formData.universe || 'Original'
        payload.aiSystemPrompt = formData.aiSystemPrompt || 'You are the Game Master for this campaign.'
        payload.initialWorldSeed = formData.initialWorldSeed || ''
      }

      if (loreUrl.trim()) {
        payload.loreImport = {
          sourceType: loreCrawlWiki ? 'WIKI' : 'URL',
          sourceUrl: loreUrl.trim(),
        }
      }

      const response = await authenticatedFetch('/api/campaigns', {
        method: 'POST',
        body: JSON.stringify(payload)
      })

      if (!response.ok) {
        const data = await response.json()
        throw new Error(data.error || 'Failed to create campaign')
      }

      // #493: the request now returns a job, not a campaign. Everything the
      // world needs still has to be built — it just happens in its own
      // invocation, and this follows along instead of holding a spinner for
      // a minute with nothing to say.
      const { jobId } = await response.json()
      await followCreationJob(jobId)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create campaign')
      setStageLabel(null)
      setLoading(false)
    }
  }

  /**
   * Poll the creation job until it finishes.
   *
   * Polling rather than realtime: #491's channels are per campaign or per
   * user, and the campaign this is about does not exist yet, so a campaign
   * channel cannot carry it. A few seconds between stage changes is well
   * inside what the stages themselves take.
   *
   * The deadline is not a timeout on the creation — the worker keeps going
   * regardless, and a finished campaign shows up in the list either way.
   * It is a limit on how long this modal will sit here claiming to know
   * what is happening.
   */
  const followCreationJob = async (jobId: string) => {
    const deadline = Date.now() + CREATION_POLL_DEADLINE_MS

    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, CREATION_POLL_INTERVAL_MS))

      const response = await authenticatedFetch(`/api/campaigns/creation-jobs/${jobId}`)
      if (!response.ok) continue

      const job = await response.json()
      if (job.label) setStageLabel(job.label)

      if (job.status === 'COMPLETED' && job.campaignId) {
        onSuccess(job.campaignId)
        return
      }
      if (job.status === 'FAILED') {
        throw new Error(job.error || 'Your world could not be built. Nothing was charged for the attempt.')
      }
    }

    // Still going. Say so honestly rather than reporting a failure that has
    // not happened — the campaign will appear in the list when it lands.
    throw new Error('This is taking longer than usual. Your world is still being built, and will appear in your campaigns when it is ready.')
  }


  // Imported in the background after creation; when it finishes, the world is
  // rebuilt from it automatically (see reseedWorld.ts).
  const loreFields = (
    <div>
      <label htmlFor="lore-url" className="mb-2 block text-sm font-semibold text-myth-ink-muted">
        Does it have a wiki? <span className="font-normal text-myth-ink-faint">(optional)</span>
      </label>
      <Input
        id="lore-url"
        type="url"
        value={loreUrl}
        onChange={(e) => setLoreUrl(e.target.value)}
        placeholder="Paste its address"
      />
      {loreUrl.trim() && (
        <>
          <label className="mt-1 flex min-h-[44px] cursor-pointer items-center gap-2 text-sm text-myth-ink-muted">
            <Checkbox checked={loreCrawlWiki} onChange={(e) => setLoreCrawlWiki(e.target.checked)} />
            Read the whole wiki, not only this page
          </label>
          <p className="text-xs text-myth-ink-faint">
            MythOS builds the world from it before you can start, usually within a few minutes.
          </p>
        </>
      )}
    </div>
  )

  return (
    // Goes through the Dialog primitive rather than a hand-rolled
    // `fixed inset-0` overlay. As a bare div this had no role="dialog", no
    // focus trap (focus stayed on the "New Campaign" button behind it),
    // no scroll lock, and Escape did nothing — on the app's entry page.
    // hideClose because the header below already has its own close button.
    <Dialog open onOpenChange={(next) => { if (!next) onClose() }}>
      <DialogContent hideClose className="sm:max-w-2xl">
        <div className="p-5 sm:p-8">
          {/* Header */}
          <div className="mb-5 flex items-center justify-between">
            <div className="flex items-center gap-3">
              {step === 'details' && (
                <IconButton icon={ChevronLeft} label="Back to the worlds" onClick={() => setStep('template')} />
              )}
              <DialogTitle className={`${fontDisplay.className} text-2xl font-semibold text-myth-ink`}>
                {step === 'template' ? 'Choose a world' : selectedTpl ? selectedTpl.name : 'Your own world'}
              </DialogTitle>
            </div>
            <IconButton icon={X} label="Close" size="lg" onClick={onClose} />
          </div>

          {/* Step 1: Template selection */}
          {step === 'template' && (
            <div className="space-y-3">
              {TEMPLATES.map((tpl) => (
                <button
                  key={tpl.id}
                  onClick={() => handleTemplateSelect(tpl.id)}
                  className="group w-full rounded-lg border border-myth-border p-5 text-left transition-all hover:border-myth-border-strong hover:bg-myth-surface-sunken"
                >
                  <div className="flex items-start gap-4">
                    <span className="text-3xl">{tpl.emoji}</span>
                    <div className="flex-1 min-w-0">
                      <p className="mb-1 font-semibold text-myth-ink">{tpl.name}</p>
                      <p className="text-sm text-myth-ink-muted">{tpl.description}</p>
                    </div>
                    <ChevronRight className="mt-1 h-5 w-5 flex-shrink-0 text-myth-ink-faint transition-colors group-hover:text-myth-ink-muted" />
                  </div>
                </button>
              ))}

              {/* Custom option */}
              <button
                onClick={() => handleTemplateSelect(null)}
                className="group w-full rounded-lg border border-dashed border-myth-border p-5 text-left transition-all hover:border-myth-border-strong hover:bg-myth-surface-sunken"
              >
                <div className="flex items-center gap-4">
                  <Pencil className="h-7 w-7 text-myth-ink-faint" />
                  <div className="flex-1">
                    <p className="font-semibold text-myth-ink-muted group-hover:text-myth-ink">Your own world</p>
                    <p className="text-sm text-myth-ink-faint">Make one up, or bring one from a book or show</p>
                  </div>
                  <ChevronRight className="h-5 w-5 flex-shrink-0 text-myth-ink-faint transition-colors group-hover:text-myth-ink-muted" />
                </div>
              </button>
            </div>
          )}

          {/* Step 2: Campaign details form */}
          {step === 'details' && (
            <form onSubmit={handleSubmit} className="space-y-5">
              {error && (
                <div className="rounded-lg border border-myth-danger/30 bg-myth-danger/10 px-5 py-4 text-sm font-medium text-myth-danger">
                  {error}
                </div>
              )}

              <div>
                <label htmlFor="campaign-title" className="mb-2 block text-sm font-semibold text-myth-ink-muted">
                  What is this story called?
                </label>
                <Input
                  id="campaign-title"
                  type="text"
                  value={formData.title}
                  onChange={(e) => setFormData({ ...formData, title: e.target.value })}
                  placeholder="The Lantern Road"
                  required
                />
              </div>

              {!selectedTpl && (
                <div>
                  <label htmlFor="campaign-universe" className="mb-2 block text-sm font-semibold text-myth-ink-muted">
                    What world is it set in?
                  </label>
                  <Input
                    id="campaign-universe"
                    type="text"
                    value={formData.universe}
                    onChange={(e) => setFormData({ ...formData, universe: e.target.value })}
                    placeholder="A book, a show, or your own idea"
                    required
                  />
                </div>
              )}

              <div>
                <label htmlFor="campaign-about" className="mb-2 block text-sm font-semibold text-myth-ink-muted">
                  What is it about? <span className="font-normal text-myth-ink-faint">(optional)</span>
                </label>
                <Textarea
                  id="campaign-about"
                  wrapperClassName="min-h-[64px] w-full"
                  rows={2}
                  value={formData.description}
                  onChange={(e) => setFormData({ ...formData, description: e.target.value })}
                  placeholder="A line or two is plenty."
                />
              </div>

              {!selectedTpl && loreFields}

              <button
                type="button"
                aria-expanded={showMore}
                onClick={() => setShowMore(!showMore)}
                className="flex min-h-[44px] w-full items-center gap-2 text-left text-sm text-myth-ink-muted hover:text-myth-ink touch-manipulation"
              >
                <ChevronRight className={`h-4 w-4 flex-shrink-0 transition-transform ${showMore ? 'rotate-90' : ''}`} />
                More choices
                <span className="text-myth-ink-faint">You can leave these alone.</span>
              </button>

              {showMore && (
                <div className="space-y-5 border-l border-myth-border pl-4">
                  <div>
                    <label htmlFor="play-style" className="mb-2 block text-sm font-semibold text-myth-ink-muted">
                      Play style
                    </label>
                    <Select id="play-style" wrapperClassName="w-full" value={playStyle} onChange={(e) => setPlayStyle(e.target.value)}>
                      <option value="">Let MythOS choose</option>
                      {PLAY_STYLE_LIST.map((style) => (
                        <option key={style.key} value={style.key}>{style.label}</option>
                      ))}
                    </Select>
                    {playStyle && <p className="mt-1 text-xs text-myth-ink-faint">{playStyleFor(playStyle).summary}</p>}
                  </div>

                  <div>
                    <label className="flex min-h-[44px] cursor-pointer items-center gap-2 text-sm font-semibold text-myth-ink-muted">
                      <Checkbox checked={openingQuest} onChange={(e) => setOpeningQuest(e.target.checked)} />
                      Open with a quest that shows you around
                    </label>
                    <p className="text-xs text-myth-ink-faint">
                      A small favor in your first scene teaches you how this world works.
                    </p>
                  </div>

                  {selectedTpl && (
                    <div>
                      <label htmlFor="template-universe" className="mb-2 block text-sm font-semibold text-myth-ink-muted">
                        World
                      </label>
                      <Input
                        id="template-universe"
                        type="text"
                        value={formData.universe}
                        onChange={(e) => setFormData({ ...formData, universe: e.target.value })}
                        placeholder={selectedTpl.universe}
                      />
                    </div>
                  )}
                  {selectedTpl && loreFields}

                  <div>
                    <label htmlFor="world-seed" className="mb-2 block text-sm font-semibold text-myth-ink-muted">
                      What is happening when the story begins?
                    </label>
                    <Textarea
                      id="world-seed"
                      wrapperClassName="min-h-[64px] w-full"
                      rows={2}
                      value={formData.initialWorldSeed}
                      onChange={(e) => setFormData({ ...formData, initialWorldSeed: e.target.value })}
                      placeholder="Leave it empty to be surprised."
                    />
                  </div>

                  <div>
                    <label htmlFor="narration-notes" className="mb-2 block text-sm font-semibold text-myth-ink-muted">
                      How should MythOS tell it?
                    </label>
                    <Textarea
                      id="narration-notes"
                      wrapperClassName="min-h-[64px] w-full"
                      rows={2}
                      value={formData.aiSystemPrompt}
                      onChange={(e) => setFormData({ ...formData, aiSystemPrompt: e.target.value })}
                      placeholder="Tone, pace, anything it should always or never do."
                    />
                  </div>
                </div>
              )}

              <Button type="submit" size="lg" fullWidth disabled={loading}>
                {loading ? (
                  <span className="flex items-center justify-center gap-2">
                    <div className="h-5 w-5 animate-spin rounded-full border-b-2 border-myth-accent-ink" />
                    {stageLabel || 'Building your world…'}
                  </span>
                ) : (
                  'Begin'
                )}
              </Button>
            </form>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}

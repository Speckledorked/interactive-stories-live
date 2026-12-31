// src/components/admin/LoreManagerPanel.tsx
// Admin UI for importing reference lore: paste raw text, import a single
// page by URL, or crawl an entire MediaWiki-based wiki (Fandom, wiki.gg,
// Wikipedia, etc — see lib/lore/mediaWikiClient.ts; non-MediaWiki sites
// fall back to being imported as a single page). Each import runs as a
// background job (lib/lore/loreQueue.ts); this panel polls for progress.

'use client'

import { useEffect, useRef, useState } from 'react'
import { authenticatedFetch } from '@/lib/clientAuth'
import { SectionHeader } from '@/components/ui/section-header'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { Input } from '@/components/ui/input'
import { Checkbox } from '@/components/ui/checkbox'
import { Tabs } from '@/components/ui/tabs'
import { WIKI_CANDIDATE_CEILING, WIKI_MAX_PAGES } from '@/lib/lore/limits'

type SourceType = 'PASTE' | 'URL' | 'WIKI'
type JobStatus = 'PENDING' | 'RUNNING' | 'COMPLETED' | 'FAILED'

interface LoreJob {
  id: string
  sourceType: SourceType
  sourceUrl: string | null
  sourceTitle: string | null
  status: JobStatus
  lastError: string | null
  pagesFound: number
  pagesAvailable: number
  /** How many of them come first because the world is built from them. */
  essentialPages: number
  pagesDone: number
  entriesCreated: number
  pagesSkipped: number
  includeCategories: string[]
  excludeCategories: string[]
  createdAt: string
  finishedAt: string | null
}

type CategoryMode = 'include' | 'exclude'

// Enough to scroll; the filter box finds the rest.
const MAX_CATEGORY_ROWS = 200

interface WikiCategory {
  title: string
  pageCount: number
}

interface ReseedSummary {
  fresh: boolean
  loreEntriesSampled: number
  loreEntriesTotal: number
  factionsAdded: string[]
  factionsRetired: string[]
  factionsAlreadyPresent: number
  capabilitiesAdded: string[]
  frontsAdded: string[]
  npcsAdded: string[]
  locationsAdded: string[]
  statLabelsSet: boolean
  corruptionThemeSet: boolean
  archetypesReplaced: number
  archetypesSkipped: boolean
  movesFlavored: number
}

interface ReseedJob {
  id: string
  status: JobStatus
  lastError: string | null
  summary: ReseedSummary | null
  createdAt: string
  finishedAt: string | null
}

function formatReseedSummary(s: ReseedSummary): string {
  const parts: string[] = []
  if (s.fresh) parts.push('Fresh campaign — generated world replaced by canon')
  parts.push(
    s.factionsAdded.length > 0
      ? `Added ${s.factionsAdded.length} faction${s.factionsAdded.length === 1 ? '' : 's'}: ${s.factionsAdded.join(', ')}`
      : 'No new factions (canon ones may already exist)'
  )
  if (s.factionsRetired?.length > 0) {
    parts.push(`Retired ${s.factionsRetired.length} non-canon faction${s.factionsRetired.length === 1 ? '' : 's'}: ${s.factionsRetired.join(', ')}`)
  }
  parts.push(
    s.capabilitiesAdded.length > 0
      ? `Added ${s.capabilitiesAdded.length} learnable system${s.capabilitiesAdded.length === 1 ? '' : 's'}: ${s.capabilitiesAdded.join(', ')}`
      : 'No new learnable systems'
  )
  if (s.frontsAdded?.length > 0) {
    parts.push(`Added ${s.frontsAdded.length} front-style threat${s.frontsAdded.length === 1 ? '' : 's'}: ${s.frontsAdded.join(', ')}`)
  }
  if (s.npcsAdded?.length > 0) {
    parts.push(`Added ${s.npcsAdded.length} NPC${s.npcsAdded.length === 1 ? '' : 's'}: ${s.npcsAdded.join(', ')}`)
  }
  if (s.locationsAdded?.length > 0) {
    parts.push(`Added ${s.locationsAdded.length} location${s.locationsAdded.length === 1 ? '' : 's'}: ${s.locationsAdded.join(', ')}`)
  }
  if (s.statLabelsSet) parts.push('Stat labels set from canon')
  if (s.corruptionThemeSet) parts.push('Corruption theme set from canon')
  if (s.archetypesReplaced > 0) parts.push(`${s.archetypesReplaced} origin archetypes regenerated from canon`)
  if (s.movesFlavored > 0) parts.push(`${s.movesFlavored} moves flavored from canon`)
  parts.push(`(grounded in ${s.loreEntriesSampled} of ${s.loreEntriesTotal} imported lore entries)`)
  return parts.join('. ')
}

const SOURCE_TABS: Array<{ value: SourceType; label: string }> = [
  { value: 'PASTE', label: 'Paste Text' },
  { value: 'URL', label: 'Single Page' },
  { value: 'WIKI', label: 'Whole Wiki' },
]

const POLL_INTERVAL_MS = 4000

export default function LoreManagerPanel({ campaignId }: { campaignId: string }) {
  const [jobs, setJobs] = useState<LoreJob[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const [sourceType, setSourceType] = useState<SourceType>('PASTE')
  const [title, setTitle] = useState('')
  const [text, setText] = useState('')
  const [url, setUrl] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)

  // WIKI-only: the real category list read from the wiki itself, so the
  // admin picks what to import or skip from an actual list instead of typing
  // names blind. Cleared whenever the URL changes, since a stale category
  // list from a previously-checked wiki could otherwise get submitted
  // against a different one.
  const [wikiCategories, setWikiCategories] = useState<WikiCategory[] | null>(null)
  const [categoriesLoading, setCategoriesLoading] = useState(false)
  const [categoriesError, setCategoriesError] = useState<string | null>(null)
  const [categoryFilter, setCategoryFilter] = useState('')
  const [categoryMode, setCategoryMode] = useState<CategoryMode>('include')
  // One choice per category, so nothing can be both imported and skipped.
  const [categoryChoices, setCategoryChoices] = useState<Map<string, CategoryMode>>(new Map())
  const chosen = (mode: CategoryMode) =>
    Array.from(categoryChoices).filter(([, m]) => m === mode).map(([title]) => title)

  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null)

  const fetchJobs = async () => {
    try {
      const res = await authenticatedFetch(`/api/campaigns/${campaignId}/lore`)
      if (!res.ok) throw new Error('Failed to load lore sources')
      const data = await res.json()
      setJobs(data.jobs || [])
      setError(null)
    } catch (err) {
      setError('Failed to load lore sources')
    } finally {
      setLoading(false)
    }
  }

  const [reseedJob, setReseedJob] = useState<ReseedJob | null>(null)
  const reseedPollRef = useRef<ReturnType<typeof setInterval> | null>(null)

  const fetchReseedJob = async () => {
    try {
      const res = await authenticatedFetch(`/api/campaigns/${campaignId}/reseed-from-lore`)
      if (!res.ok) return
      const data = await res.json()
      setReseedJob(data.job || null)
    } catch {
      // best-effort — the poll loop (or the next page load) will retry
    }
  }

  useEffect(() => {
    fetchJobs()
    fetchReseedJob()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [campaignId])

  useEffect(() => {
    const hasLiveJob = jobs.some(j => j.status === 'PENDING' || j.status === 'RUNNING')
    if (hasLiveJob && !pollRef.current) {
      pollRef.current = setInterval(fetchJobs, POLL_INTERVAL_MS)
    } else if (!hasLiveJob && pollRef.current) {
      clearInterval(pollRef.current)
      pollRef.current = null
    }
    return () => {
      if (pollRef.current) {
        clearInterval(pollRef.current)
        pollRef.current = null
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobs])

  useEffect(() => {
    const isLive = reseedJob?.status === 'PENDING' || reseedJob?.status === 'RUNNING'
    if (isLive && !reseedPollRef.current) {
      reseedPollRef.current = setInterval(fetchReseedJob, POLL_INTERVAL_MS)
    } else if (!isLive && reseedPollRef.current) {
      clearInterval(reseedPollRef.current)
      reseedPollRef.current = null
    }
    return () => {
      if (reseedPollRef.current) {
        clearInterval(reseedPollRef.current)
        reseedPollRef.current = null
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reseedJob?.status])

  // Any URL edit invalidates a previously-fetched category list — it
  // belonged to whatever wiki was in the field before, and submitting
  // choices from the wrong wiki against a new URL would silently match
  // nothing (or the wrong pages) with no error to explain why.
  const handleUrlChange = (value: string) => {
    setUrl(value)
    setWikiCategories(null)
    setCategoriesError(null)
    setCategoryFilter('')
    setCategoryChoices(new Map())
  }

  const handleFindCategories = async () => {
    if (!url.trim()) {
      setCategoriesError('Enter the wiki URL above first.')
      return
    }
    setCategoriesLoading(true)
    setCategoriesError(null)
    try {
      const res = await authenticatedFetch(
        `/api/campaigns/${campaignId}/lore/wiki-categories?url=${encodeURIComponent(url.trim())}`
      )
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Failed to read categories from that wiki')
      setWikiCategories(data.categories || [])
    } catch (err) {
      setCategoriesError(err instanceof Error ? err.message : 'Failed to read categories from that wiki')
      setWikiCategories(null)
    } finally {
      setCategoriesLoading(false)
    }
  }

  const toggleCategory = (title: string) => {
    setCategoryChoices(prev => {
      const next = new Map(prev)
      if (next.get(title) === categoryMode) next.delete(title)
      else next.set(title, categoryMode)
      return next
    })
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setFormError(null)

    if (sourceType === 'PASTE' && !text.trim()) {
      setFormError('Paste some text to import.')
      return
    }
    if (sourceType !== 'PASTE' && !url.trim()) {
      setFormError('Enter a URL to import.')
      return
    }

    setSubmitting(true)
    try {
      const res = await authenticatedFetch(`/api/campaigns/${campaignId}/lore`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sourceType,
          sourceTitle: title.trim() || undefined,
          ...(sourceType === 'PASTE' ? { rawText: text } : { sourceUrl: url.trim() }),
          ...(sourceType === 'WIKI'
            ? { includeCategories: chosen('include'), excludeCategories: chosen('exclude') }
            : {}),
        }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Failed to start import')

      setTitle('')
      setText('')
      setUrl('')
      setWikiCategories(null)
      setCategoryFilter('')
      setCategoryChoices(new Map())
      await fetchJobs()
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to start import')
    } finally {
      setSubmitting(false)
    }
  }

  const [reseedStarting, setReseedStarting] = useState(false)
  const [reseedStartError, setReseedStartError] = useState<string | null>(null)
  // Everything else in live mode (characters already exist) is additive-only
  // by design — this is the one field an admin can explicitly choose to
  // overwrite, since it's just display flavor over the fixed stat keys and
  // never touches a character's actual stat values. Off by default so a
  // routine "add more lore" reseed never silently changes labels a table
  // has already gotten used to.
  const [forceStatLabels, setForceStatLabels] = useState(false)

  const reseedInFlight = reseedStarting || reseedJob?.status === 'PENDING' || reseedJob?.status === 'RUNNING'

  const handleReseed = async () => {
    if (!confirm(
      'Regenerate the world\'s structure from imported lore?\n\n' +
      'While the campaign has no characters yet, the generated world is REPLACED ' +
      'by the canon one (non-canon factions are retired). Once characters exist, ' +
      'canon factions and systems are only ADDED — nothing in play is touched.' +
      (forceStatLabels ? '\n\nStat labels will be OVERWRITTEN from canon, replacing whatever is set now.' : '')
    )) return
    setReseedStarting(true)
    setReseedStartError(null)
    try {
      const res = await authenticatedFetch(`/api/campaigns/${campaignId}/reseed-from-lore`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ forceStatLabels }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Failed to start reseed')
      setReseedJob(data.job)
    } catch (err) {
      setReseedStartError(err instanceof Error ? err.message : 'Failed to start reseed')
    } finally {
      setReseedStarting(false)
    }
  }

  const handleDelete = async (jobId: string) => {
    if (!confirm('Delete this lore source and everything imported from it?')) return
    try {
      const res = await authenticatedFetch(`/api/campaigns/${campaignId}/lore/${jobId}`, { method: 'DELETE' })
      if (!res.ok) throw new Error('Failed to delete')
      await fetchJobs()
    } catch (err) {
      setError('Failed to delete lore source')
    }
  }

  const visibleCategories = (wikiCategories ?? [])
    .filter(c => c.title.toLowerCase().includes(categoryFilter.trim().toLowerCase()))

  return (
    <div className="space-y-6">
      <section>
        <SectionHeader
          as="h2"
          title="Import Lore"
          description="Reference material MythOS can draw on during play — a world bible, faction writeups, a wiki page, or an entire fan wiki. Wiki crawling only works for MediaWiki-based sites (Fandom, wiki.gg, Wikipedia, etc); give it any page URL on the wiki and it finds the rest itself."
        />
        <div className="mt-3 rounded-lg border border-myth-border bg-myth-surface p-4">
        <Tabs
          variant="pill"
          aria-label="Lore source type"
          value={sourceType}
          onChange={(v) => setSourceType(v as typeof sourceType)}
          className="mb-3"
          items={SOURCE_TABS.map((tab) => ({ key: tab.value, label: tab.label }))}
        />

        <form onSubmit={handleSubmit} className="space-y-3">
          <div>
            <label className="mb-1 block text-sm font-medium text-myth-ink-muted">Title (optional)</label>
            <Input
              wrapperClassName="w-full"
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={sourceType === 'PASTE' ? 'e.g. Essence Magic Overview' : undefined}
            />
          </div>

          {sourceType === 'PASTE' ? (
            <div>
              <label className="mb-1 block text-sm font-medium text-myth-ink-muted">Text *</label>
              <Textarea
                wrapperClassName="w-full"
                value={text}
                onChange={(e) => setText(e.target.value)}
                rows={8}
                placeholder="Paste any chunk of lore — history, factions, magic systems, character bios..."
              />
            </div>
          ) : (
            <div>
              <label className="mb-1 block text-sm font-medium text-myth-ink-muted">
                {sourceType === 'WIKI' ? 'Any page URL on the wiki *' : 'URL *'}
              </label>
              <div className="flex gap-2">
                <Input
                  wrapperClassName="w-full"
                  type="url"
                  value={url}
                  onChange={(e) => (sourceType === 'WIKI' ? handleUrlChange(e.target.value) : setUrl(e.target.value))}
                  placeholder={sourceType === 'WIKI' ? 'https://example.fandom.com/wiki/Main_Page' : 'https://example.com/article'}
                />
                {sourceType === 'WIKI' && (
                  <Button
                    variant="secondary"
                    type="button"
                    onClick={handleFindCategories}
                    disabled={categoriesLoading || !url.trim()}
                  >
                    {categoriesLoading ? 'Reading wiki…' : 'Find categories'}
                  </Button>
                )}
              </div>
              {sourceType === 'WIKI' && (
                <p className="mt-1 text-xs text-myth-ink-faint">
                  Brings in up to {WIKI_MAX_PAGES.toLocaleString()} pages. The ones a world stands on come first: its places, powers, rules, history and main people. On a big wiki, find its
                  categories and pick the ones you want, like Locations or History. Importing the same wiki again
                  adds pages you don&apos;t have yet.
                </p>
              )}
            </div>
          )}

          {sourceType === 'WIKI' && categoriesError && (
            <p className="text-sm text-myth-danger">{categoriesError}</p>
          )}

          {sourceType === 'WIKI' && wikiCategories && (
            <div className="rounded-md border border-myth-border p-3">
              {wikiCategories.length === 0 ? (
                <p className="text-xs text-myth-ink-muted">This wiki has no categories to choose from.</p>
              ) : (
                <>
                  <Tabs
                    variant="pill"
                    aria-label="Category choice"
                    value={categoryMode}
                    onChange={setCategoryMode}
                    className="mb-2"
                    items={[
                      { key: 'include', label: 'Import only', count: chosen('include').length },
                      { key: 'exclude', label: 'Leave out', count: chosen('exclude').length },
                    ]}
                  />
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <p className="text-xs text-myth-ink-faint">
                      {categoryMode === 'include'
                        ? 'Tick categories to import just those and their subcategories. Tick none to import from the whole wiki.'
                        : 'Pages listed directly in a ticked category are skipped.'}
                    </p>
                    {categoryChoices.size > 0 && (
                      <Button
                        variant="ghost" size="sm"
                        type="button"
                        onClick={() => setCategoryChoices(new Map())}
                      >
                        Clear
                      </Button>
                    )}
                  </div>
                  <Input
                    wrapperClassName="mb-2 w-full"
                    type="text"
                    value={categoryFilter}
                    onChange={(e) => setCategoryFilter(e.target.value)}
                    placeholder="Filter categories…"
                  />
                  <div className="max-h-56 space-y-1 overflow-y-auto">
                    {visibleCategories.slice(0, MAX_CATEGORY_ROWS).map(c => (
                      <label key={c.title} className="flex items-center gap-2 text-sm text-myth-ink-muted hover:text-myth-ink">
                        <Checkbox
                          checked={categoryChoices.get(c.title) === categoryMode}
                          onChange={() => toggleCategory(c.title)}
                        />
                        <span className="flex-1 truncate">{c.title}</span>
                        <span className="text-xs text-myth-ink-faint">{c.pageCount} pages</span>
                      </label>
                    ))}
                  </div>
                  {visibleCategories.length > MAX_CATEGORY_ROWS && (
                    <p className="mt-2 text-xs text-myth-ink-faint">
                      Showing the {MAX_CATEGORY_ROWS} biggest of {visibleCategories.length.toLocaleString()}. Type above to find others.
                    </p>
                  )}
                </>
              )}
            </div>
          )}

          {formError && <p className="text-sm text-myth-danger">{formError}</p>}

          <Button
            variant="primary"
            type="submit"
            disabled={submitting}
          >
            {submitting ? 'Starting import...' : 'Import'}
          </Button>
        </form>
        </div>
      </section>

      <section>
        <SectionHeader
          as="h2"
          title="World from Lore"
          description="Campaigns created with a lore source do this automatically when the import finishes. Use this button to re-run it — after adding more sources, or on a campaign whose lore came later. While no characters exist the generated world is replaced by the canon one; once characters exist, canon factions and systems are only added alongside what's already in play."
        />
        <div className="mt-3 rounded-lg border border-myth-border bg-myth-surface p-4">
        <label className="mb-3 flex items-start gap-2 text-xs text-myth-ink-muted">
          <Checkbox
            wrapperClassName="mt-0.5"
            checked={forceStatLabels}
            onChange={(e) => setForceStatLabels(e.target.checked)}
          />
          <span>
            Also overwrite stat labels from canon, even if characters already exist. Stat labels are just display
            names over the fixed underlying stats — safe to change any time, existing characters&apos; numbers
            aren&apos;t affected.
          </span>
        </label>
        <Button
          variant="primary"
          type="button"
          onClick={handleReseed}
          disabled={reseedInFlight || jobs.every(j => j.status !== 'COMPLETED')}
        >
          {reseedInFlight ? 'Reseeding world…' : 'Reseed world from imported lore'}
        </Button>
        {jobs.length > 0 && jobs.every(j => j.status !== 'COMPLETED') && (
          <p className="mt-2 text-xs text-myth-ink-faint">Available once an import has completed.</p>
        )}
        {reseedInFlight && (
          <p className="mt-3 text-xs text-myth-ink-muted">
            Running in the background — this page checks in every few seconds, safe to navigate away and come back.
          </p>
        )}
        {reseedStartError && <p className="mt-3 text-sm text-myth-danger">{reseedStartError}</p>}
        {!reseedInFlight && reseedJob?.status === 'COMPLETED' && reseedJob.summary && (
          <p className="mt-3 text-sm text-myth-good">{formatReseedSummary(reseedJob.summary)}</p>
        )}
        {!reseedInFlight && reseedJob?.status === 'FAILED' && (
          <p className="mt-3 text-sm text-myth-danger">{reseedJob.lastError || 'Reseed failed'}</p>
        )}
        </div>
      </section>

      <section className="space-y-3">
        <SectionHeader as="h2" title="Imported Sources" description="Everything imported so far, and its status — a source stays listed even after a failed import, so a retry doesn't lose track of it." />
        {loading && <p className="text-sm text-myth-ink-muted">Loading...</p>}
        {error && <p className="text-sm text-myth-danger">{error}</p>}
        {!loading && jobs.length === 0 && (
          <p className="text-sm text-myth-ink-muted">No lore imported yet.</p>
        )}
        {jobs.map(job => (
          <LoreJobRow key={job.id} job={job} onDelete={() => handleDelete(job.id)} />
        ))}
      </section>
    </div>
  )
}

function LoreJobRow({ job, onDelete }: { job: LoreJob; onDelete: () => void }) {
  const label = job.sourceTitle || job.sourceUrl || 'Pasted text'
  const progressPct = job.pagesFound > 0 ? Math.round((job.pagesDone / job.pagesFound) * 100) : null

  return (
    <div className="flex items-start justify-between gap-4 rounded-lg border border-myth-border p-4">
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="font-mono text-xs uppercase text-myth-ink-faint">{job.sourceType}</span>
          <h4 className="truncate font-medium text-myth-ink">{label}</h4>
          <StatusBadge status={job.status} />
        </div>
        {(job.status === 'PENDING' || job.status === 'RUNNING') && job.sourceType === 'WIKI' && (
          <p className="mt-1 text-xs text-myth-ink-muted">
            {job.pagesFound > 0
              ? job.pagesDone < job.essentialPages
                ? `Getting the essentials first: ${job.pagesDone}/${job.essentialPages} pages, then ${(job.pagesFound - job.essentialPages).toLocaleString()} more`
                : `Crawling ${job.pagesDone}/${job.pagesFound} pages${progressPct !== null ? ` (${progressPct}%)` : ''}`
              : 'Finding pages...'}
          </p>
        )}
        {job.status === 'COMPLETED' && (
          <p className="mt-1 text-xs text-myth-ink-muted">
            {job.entriesCreated} {job.entriesCreated === 1 ? 'entry' : 'entries'} imported
            {job.pagesFound > 1 ? ` from ${job.pagesFound} pages` : ''}
          </p>
        )}
        {job.pagesSkipped > 0 && (
          <p className="mt-1 text-xs text-myth-ink-muted">
            Skipped {job.pagesSkipped.toLocaleString()} {job.pagesSkipped === 1 ? 'page' : 'pages'} you already had
            {job.status === 'COMPLETED' && job.pagesFound === 0 ? '. Nothing new to add.' : '.'}
          </p>
        )}
        {/* #243: say so when the page limit left some of the wiki behind. */}
        {job.status === 'COMPLETED' && job.pagesAvailable > job.pagesFound && (
          <p className="mt-1 text-xs text-myth-warn">
            {job.pagesAvailable + job.pagesSkipped >= WIKI_CANDIDATE_CEILING
              ? 'This wiki is too big to look through in full. Pick categories to get the parts you want.'
              : `Took the ${job.pagesFound.toLocaleString()} most important of ${job.pagesAvailable.toLocaleString()} pages. Import this wiki again to add more.`}
          </p>
        )}
        {job.status === 'FAILED' && job.lastError && (
          <p className="mt-1 text-xs text-myth-danger">{job.lastError}</p>
        )}
        {job.status === 'FAILED' && job.sourceType === 'WIKI' && job.pagesDone > 0 && (
          <p className="mt-1 text-xs text-myth-ink-muted">
            The {job.pagesDone.toLocaleString()} pages it got through are saved. Import this wiki again to carry on.
          </p>
        )}
        {job.sourceType === 'WIKI' && job.includeCategories?.length > 0 && (
          <p className="mt-1 text-xs text-myth-ink-faint">
            Only: {job.includeCategories.join(', ')}
          </p>
        )}
        {job.sourceType === 'WIKI' && job.excludeCategories?.length > 0 && (
          <p className="mt-1 text-xs text-myth-ink-faint">
            Excluded: {job.excludeCategories.join(', ')}
          </p>
        )}
      </div>
      <Button
        variant="danger" size="sm"
        onClick={onDelete}
      >
        Delete
      </Button>
    </div>
  )
}

function StatusBadge({ status }: { status: JobStatus }) {
  const styles: Record<JobStatus, string> = {
    PENDING: 'text-myth-ink-muted border-myth-border',
    RUNNING: 'text-myth-info border-myth-info/40',
    COMPLETED: 'text-myth-good border-myth-good/40',
    FAILED: 'text-myth-danger border-myth-danger/40',
  }
  return (
    <span className={`text-xs border rounded px-1.5 py-0.5 ${styles[status]}`}>
      {status === 'RUNNING' ? 'Importing...' : status.charAt(0) + status.slice(1).toLowerCase()}
    </span>
  )
}

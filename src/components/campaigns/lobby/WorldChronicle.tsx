import { SectionHeader } from '@/components/ui/section-header'

// Replaces the old WorldSummaryPanel stat-tile grid. The design principle:
// "A dashboard shows you data. A chronicle tells you a story about the
// same data." narration is generated prose (see lib/ai/chronicleNarration.ts,
// regenerated once per world turn, never live per view) — single column,
// no borders, no card chrome, no counts. Tier-2 SectionHeader (not Tier 3) since this is the
// flagship de-boxed section, not a card-scoped title.
export function WorldChronicle({ narration }: { narration: string | null }) {
  return (
    <div className="space-y-3">
      <SectionHeader as="h2" className="hidden sm:flex" title="Word From the World" />
      {narration ? (
        <p className="max-w-[75ch] leading-relaxed text-myth-ink-muted">{narration}</p>
      ) : (
        <p className="italic text-myth-ink-faint">The chronicle has yet to be written for this turn.</p>
      )}
    </div>
  )
}

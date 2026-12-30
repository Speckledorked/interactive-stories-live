import Link from 'next/link'
import { ArrowRight } from 'lucide-react'

// Content only — no wrapping card. Rendered inside CampaignHero, over the
// banner art, which is why it carries its own dark ground.
export function CampaignEntryCTA({
  campaignId,
  hasCharacter,
  onCreateCharacter,
}: {
  campaignId: string
  hasCharacter: boolean
  onCreateCharacter: () => void
}) {
  const className =
    'mt-6 inline-flex min-h-[44px] items-center gap-3 rounded-full border border-myth-gold bg-myth-canvas/70 px-6 py-2.5 font-medium text-myth-gold transition-colors hover:bg-myth-gold hover:text-myth-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-myth-gold focus-visible:ring-offset-2 focus-visible:ring-offset-myth-canvas'

  return hasCharacter ? (
    <Link href={`/campaigns/${campaignId}/story`} className={className}>
      Continue Story
      <ArrowRight className="h-4 w-4" />
    </Link>
  ) : (
    <button type="button" onClick={onCreateCharacter} className={className}>
      Create Character to Begin
      <ArrowRight className="h-4 w-4" />
    </button>
  )
}

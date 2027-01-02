import Link from 'next/link'
import { ArrowRight } from 'lucide-react'
import type { NextStep } from '@/lib/game/nextStep'

// Where the player stands and the one thing to do about it. Content only, no
// wrapping card: it sits inside CampaignHero, over the banner art, which is
// why it carries its own dark ground.
export function CampaignEntryCTA({
  campaignId,
  step,
  onCreateCharacter,
}: {
  campaignId: string
  step: NextStep
  onCreateCharacter: () => void
}) {
  const className =
    'mt-4 inline-flex min-h-[48px] w-full items-center justify-center gap-3 rounded-full border border-myth-gold bg-myth-gold px-6 py-2.5 font-medium text-myth-canvas transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-myth-gold focus-visible:ring-offset-2 focus-visible:ring-offset-myth-canvas sm:w-auto'

  return (
    <div className="mt-4 sm:mt-6">
      <p className="text-lg font-semibold text-myth-ink">{step.line}</p>
      {step.detail && (
        <p className={`mt-1 line-clamp-4 leading-relaxed text-myth-ink ${step.quoted ? 'font-display italic' : ''}`}>{step.detail}</p>
      )}
      {step.goes === 'story' ? (
        <Link href={`/campaigns/${campaignId}/story`} className={className}>
          {step.action}
          <ArrowRight className="h-4 w-4" />
        </Link>
      ) : (
        <button type="button" onClick={onCreateCharacter} className={className}>
          {step.action}
          <ArrowRight className="h-4 w-4" />
        </button>
      )}
    </div>
  )
}

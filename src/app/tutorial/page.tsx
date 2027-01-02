// src/app/tutorial/page.tsx
//
// Rewritten. The previous version rendered a progress bar and a checklist
// over the `tutorial_steps` table — a table nothing has ever seeded, since
// initializeTutorialSteps() has no callers anywhere in the repo. In
// production it drew a 0% bar over an empty list, and no step could reach
// IN_PROGRESS in any case because the only path to startStep was a
// function with no callers and no route. It measured nothing and taught
// nobody.
//
// This reads from src/lib/tutorial/content/, which is typechecked and
// ships with the code, so there is no seeding step to forget.
//
// No progress tracking, on purpose. Percent-complete on a tutorial invites
// grinding it to 100% rather than reading it, and the honest state — "have
// you been shown the intro" — is a single timestamp the orientation
// overlay already owns.

'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { ArrowRight, ChevronDown } from 'lucide-react'
import { TavernPage } from '@/components/tavern/TavernPage'
import { TavernHeader } from '@/components/tavern/TavernHeader'
import { TavernNav } from '@/components/tavern/TavernNav'
import { SectionHeader } from '@/components/ui/section-header'
import { Button } from '@/components/ui/button'
import { HEADER_OFFSET } from '@/components/tavern/headerOffset'
import { getLastCampaignId, isAuthenticated } from '@/lib/clientAuth'
import { WALKTHROUGH } from '@/lib/tutorial/content/walkthrough'
import { getMechanic } from '@/lib/tutorial/content/mechanics'

export default function TutorialPage() {
  const router = useRouter()
  const [lastCampaignId, setLastCampaignId] = useState<string | null>(null)

  useEffect(() => {
    if (!isAuthenticated()) {
      router.push('/login')
      return
    }
    setLastCampaignId(getLastCampaignId())
  }, [router])

  return (
    <TavernPage>
      <TavernHeader backHref="/campaigns" title="How to play" />

      <main className={`max-w-3xl mx-auto px-4 ${HEADER_OFFSET} pb-28`}>
        <p className="mb-8 max-w-prose text-sm leading-relaxed text-myth-ink-faint">
          Say what your character does, in your own words, and the story goes
          on from there. That is all you need to start. Open anything below
          when you want to know more.
        </p>

        <div className="space-y-10">
          {WALKTHROUGH.map(section => (
            <section key={section.id}>
              <SectionHeader as="h2" title={section.title} description={section.lede} />

              <div className="mt-4 divide-y divide-myth-border border-y border-myth-border">
                {section.mechanicIds.map((id) => {
                  const mechanic = getMechanic(id)
                  // A walkthrough referencing a mechanic that no longer
                  // exists renders nothing rather than an empty block.
                  // walkthroughIntegrity.test.ts fails the build first.
                  if (!mechanic) return null

                  return (
                    <details key={mechanic.id} className="group">
                      <summary className="flex min-h-[56px] cursor-pointer list-none items-center justify-between gap-3 py-3 [&::-webkit-details-marker]:hidden">
                        <span>
                          <span className="block font-semibold text-myth-ink">{mechanic.term}</span>
                          <span className="block text-sm text-myth-ink-muted">{mechanic.short}</span>
                        </span>
                        <ChevronDown className="h-5 w-5 flex-shrink-0 text-myth-ink-muted transition-transform group-open:rotate-180" />
                      </summary>
                      <div className="space-y-3">
                        {mechanic.body.map((paragraph, i) => (
                          <p key={i} className="max-w-prose text-sm leading-relaxed text-myth-ink-muted">
                            {paragraph}
                          </p>
                        ))}
                      </div>
                      <Link
                        href={`/help/${mechanic.id}`}
                        className="mb-2 mt-3 inline-flex min-h-[44px] items-center gap-1.5 text-sm font-medium text-myth-accent hover:text-myth-ink"
                      >
                        More on {mechanic.term.toLowerCase()}
                        <ArrowRight className="h-4 w-4" />
                      </Link>
                    </details>
                  )
                })}
              </div>
            </section>
          ))}
        </div>

        <div className="mt-14 border-t border-myth-border pt-8">
          <h2 className="mb-2 text-lg font-bold text-myth-ink">That is all of it</h2>
          <p className="mb-5 max-w-prose text-sm leading-relaxed text-myth-ink-muted">
            You will meet the rest as you play, and Help has every part of it
            whenever you want to look something up.
          </p>
          <div className="flex flex-col gap-3 sm:flex-row">
            <Link href={lastCampaignId ? `/campaigns/${lastCampaignId}` : '/campaigns'}>
              <Button iconRight={ArrowRight} fullWidth>
                {lastCampaignId ? 'Back to your campaign' : 'Go to your campaigns'}
              </Button>
            </Link>
            <Link href="/help">
              <Button variant="secondary" fullWidth>
                Browse the full reference
              </Button>
            </Link>
          </div>
        </div>
      </main>

      <TavernNav campaignId={lastCampaignId || undefined} />
    </TavernPage>
  )
}

// The bottom bar must be usable before useSearchParams resolves.
//
// Its Suspense fallback used to be an empty <nav> with the same height,
// background and border as the real bar — pixel-identical, and containing
// nothing to tap. A player reported that "the quick nav buttons didn't
// always work", which is what that looks like from the outside: the bar
// is plainly there, and pressing it does nothing.
//
// Only the active highlight needs the router. Everything a player
// actually presses depends on campaignId alone.

import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { TavernNav } from '../TavernNav'

// Force the fallback: useSearchParams throws a promise until the router
// is ready, which is precisely the window under test.
vi.mock('next/navigation', () => ({
  usePathname: () => {
    throw Promise.resolve()
  },
  useSearchParams: () => {
    throw Promise.resolve()
  },
}))

describe('the bottom bar while the router is still suspended', () => {
  it('renders every destination as a real link, not an empty bar', () => {
    render(<TavernNav campaignId="abc" />)

    for (const [label, href] of [
      ['Overview', '/campaigns/abc'],
      ['Story', '/campaigns/abc/story'],
      ['Characters', '/campaigns/abc/characters'],
      ['Quests', '/campaigns/abc/quests'],
    ]) {
      const link = screen.getByText(label).closest('a')
      expect(link, `${label} must be a link during the fallback`).not.toBeNull()
      expect(link?.getAttribute('href')).toBe(href)
    }
  })

  it('still offers the drawer, which needs no router at all', () => {
    render(<TavernNav campaignId="abc" />)
    expect(screen.getByLabelText('More navigation')).toBeTruthy()
  })

  it('highlights nothing rather than guessing', () => {
    // The highlight is the one thing that genuinely needs the router, so
    // it waits. Being briefly unhighlighted is the acceptable cost of
    // being usable.
    const { container } = render(<TavernNav campaignId="abc" />)
    expect(container.querySelectorAll('.text-myth-accent').length).toBe(0)
  })
})

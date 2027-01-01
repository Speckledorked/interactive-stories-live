import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'

const h = vi.hoisted(() => ({ fetch: vi.fn(), signedIn: true, path: '/campaigns' }))
vi.mock('@/lib/clientAuth', () => ({
  authenticatedFetch: h.fetch, isAuthenticated: () => h.signedIn, getUser: () => (h.signedIn ? { id: 'u1' } : null),
}))
vi.mock('next/navigation', () => ({ usePathname: () => h.path }))

import { WhatsNewGate } from '../WhatsNewGate'

const KEY = 'ai_gm_updates_seen:u1'
const answer = (body: object) => h.fetch.mockResolvedValue({ ok: true, json: async () => body })
const NEWS = { notes: [{ id: 'b', title: 'Shortages cost you', gist: 'Scarce things cost more.' }], more: 3 }
const posts = () => h.fetch.mock.calls.filter(([, init]) => init?.method === 'POST')
const settle = () => new Promise((r) => setTimeout(r, 20))

beforeEach(() => {
  h.fetch.mockReset()
  h.signedIn = true
  h.path = '/campaigns'
  localStorage.clear()
})

describe('WhatsNewGate', () => {
  it('shows what changed, links to the updates page, and is done once closed', async () => {
    answer(NEWS)
    render(<WhatsNewGate latest="b" />)
    await screen.findByText('Shortages cost you')
    expect(screen.getByRole('link', { name: 'Read about these and 3 more' }).getAttribute('href')).toBe('/updates')
    expect(posts()).toHaveLength(0)
    fireEvent.click(screen.getByRole('button', { name: 'Carry on' }))
    expect(screen.queryByText('Shortages cost you')).toBeNull()
    expect(localStorage.getItem(KEY)).toBe('b')
    expect(JSON.parse(posts()[0][1].body)).toEqual({ seen: 'b' })
  })

  it('asks nothing when this device is up to date or nobody is signed in', () => {
    localStorage.setItem(KEY, 'b')
    render(<WhatsNewGate latest="b" />)
    h.signedIn = false
    localStorage.clear()
    render(<WhatsNewGate latest="b" />)
    expect(h.fetch).not.toHaveBeenCalled()
  })

  it('appears right after signing in, which does not reload the page', async () => {
    answer(NEWS)
    h.signedIn = false
    h.path = '/login'
    const { rerender } = render(<WhatsNewGate latest="b" />)
    h.signedIn = true
    h.path = '/campaigns'
    rerender(<WhatsNewGate latest="b" />)
    await screen.findByText('Shortages cost you')
  })

  it('stays shut on the updates page, which counts as having seen them', async () => {
    h.path = '/updates'
    answer(NEWS)
    render(<WhatsNewGate latest="b" />)
    await waitFor(() => expect(posts()).toHaveLength(1))
    expect(screen.queryByText('Shortages cost you')).toBeNull()
  })

  it('leaves the intro alone, and stays quiet when offline', async () => {
    answer({ later: true, notes: [], more: 0 })
    render(<WhatsNewGate latest="b" />)
    await waitFor(() => expect(h.fetch).toHaveBeenCalled())
    await settle()
    expect(localStorage.getItem(KEY)).toBeNull()
    h.fetch.mockRejectedValue(new Error('offline'))
    render(<WhatsNewGate latest="c" />)
    await settle()
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

// #628: the chat sits at the foot of the story page on a phone. It used to
// call scrollIntoView when its messages loaded, which scrolls the page as well
// as the list, so the story opened on the chat and not on the scene.

import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'

vi.mock('@/lib/clientAuth', () => ({
  authenticatedFetch: vi.fn(async (url: string) => ({
    ok: true,
    json: async () => url.includes('/messages')
      ? { messages: [{ id: 'm1', type: 'IN_CHARACTER', content: 'Lower the rope.', authorId: 'u2', author: { name: 'Robin' }, character: { name: 'Oren' }, createdAt: '2027-01-01T00:00:00Z' }] }
      : { members: [] },
  })),
}))
vi.mock('@/lib/realtime/pusher-client', () => ({
  isPusherConfigured: () => false, getPusherClient: vi.fn(), subscribeToCampaignMessages: vi.fn(),
  subscribeToUserWhispers: vi.fn(), unsubscribeFromChannel: vi.fn(),
}))
vi.mock('@/hooks/useRealtimeReconnect', () => ({ useRealtimeReconnect: vi.fn() }))

import ChatPanel from '../ChatPanel'

describe('ChatPanel', () => {
  it('scrolls its own list to the newest message and leaves the page where it is', async () => {
    const scrollPage = vi.fn()
    Element.prototype.scrollIntoView = scrollPage
    vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(500)
    render(<ChatPanel campaignId="c1" currentUserId="u1" currentUserName="Ines" userCharacters={[]} sceneId="s1" icOnly />)
    const message = await screen.findByText('Lower the rope.')
    expect(scrollPage).not.toHaveBeenCalled()
    expect((message.closest('.overflow-y-auto') as HTMLElement).scrollTop).toBe(500)
  })
})

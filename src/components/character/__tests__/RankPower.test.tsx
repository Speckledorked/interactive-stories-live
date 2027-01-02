import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

const send = vi.hoisted(() => vi.fn())
vi.mock('@/lib/clientAuth', () => ({ authenticatedFetch: send }))
import { RankPower } from '../RankPower'

afterEach(() => { cleanup(); send.mockReset() })
const options = Array.from({ length: 10 }, (_, i) => ({ id: `p${i}`, name: `Power ${i}`, description: `What ${i} does` }))
const show = () => { const onChosen = vi.fn(); render(<RankPower campaignId="c" characterId="h" name="Ash" options={options} onChosen={onChosen} />); return onChosen }

it('keeps what was tapped, and nothing before that', async () => {
  send.mockResolvedValue({ ok: true })
  const onChosen = show()
  expect(screen.queryByText('That is the one')).toBeNull()
  expect(screen.queryByText('Power 9')).toBeNull()
  fireEvent.click(screen.getByText('More'))
  fireEvent.click(screen.getByText('Power 9'))
  expect(screen.getByText('What 9 does')).toBeTruthy()
  expect(send).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('That is the one'))
  await waitFor(() => expect(onChosen).toHaveBeenCalled())
  expect(send.mock.calls[0][0]).toBe('/api/campaigns/c/characters/h/rank-power')
  expect(JSON.parse(send.mock.calls[0][1].body)).toEqual({ powerId: 'p9' })
})

it('says when it could not be kept', async () => {
  send.mockResolvedValue({ ok: false, json: async () => ({ error: 'Not now.' }) })
  const onChosen = show()
  fireEvent.click(screen.getByText('Power 1'))
  fireEvent.click(screen.getByText('That is the one'))
  expect((await screen.findByRole('alert')).textContent).toBe('Not now.')
  expect(onChosen).not.toHaveBeenCalled()
})

import React from 'react'
import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { WorldToday } from '../WorldToday'

const thread = (id: string, currentTicks: number) => ({ id, name: `Thread ${id}`, currentTicks, maxTicks: 8 })

describe('WorldToday', () => {
  it('never shows an admin the events players cannot see', () => {
    render(
      <WorldToday
        campaignId="c1"
        glance={null}
        threads={[]}
        events={[
          { id: '1', title: 'The traitor is the regent', visibility: 'GM_ONLY' },
          { id: '2', title: 'The gate closes', visibility: 'PUBLIC' },
        ]}
      />
    )
    expect(screen.queryByText('The traitor is the regent')).toBeNull()
    expect(screen.getByText('The gate closes')).toBeTruthy()
  })

  it('shows the three fullest threads as words, with no counts in the text or the bar', () => {
    const { container } = render(
      <WorldToday
        campaignId="c1"
        glance={null}
        events={[]}
        threads={[thread('a', 1), thread('b', 7), thread('c', 3), thread('d', 0)]}
      />
    )
    expect(screen.getAllByText(/^Thread/).map((el) => el.textContent)).toEqual(['Thread b', 'Thread c', 'Thread a'])
    expect(screen.getByText('Close to breaking')).toBeTruthy()
    expect(container.innerHTML).not.toMatch(/87\.5%|7\/8/)
  })

  it('renders for a campaign whose world has not turned yet', () => {
    render(<WorldToday campaignId="c1" glance={null} events={[]} threads={[]} />)
    expect(screen.getByText(/All quiet/)).toBeTruthy()
  })
})

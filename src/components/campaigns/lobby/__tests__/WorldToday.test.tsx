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

  const glance = {
    weatherLabel: null,
    topFaction: { name: 'The Church', threatLevel: 5 },
    activeConflictCount: 1,
    recentEventCount: 2,
    rumorCount: 2,
  }

  it('names the plan, the war and the rumor instead of counting them', () => {
    render(
      <WorldToday
        campaignId="c1"
        events={[]}
        threads={[]}
        glance={{
          ...glance,
          topFaction: { ...glance.topFaction, plan: 'Naming heretics' },
          conflicts: ['A is gaining ground against B'],
          latestRumor: 'A light in the archive',
        }}
      />
    )
    expect(screen.getByText('The Church: Naming heretics')).toBeTruthy()
    expect(screen.getByText('A is gaining ground against B')).toBeTruthy()
    expect(screen.getByText('Rumor: A light in the archive')).toBeTruthy()
    expect(screen.queryByText('1 active conflict')).toBeNull()
  })

  it('falls back to counts for a snapshot saved before those existed', () => {
    render(<WorldToday campaignId="c1" events={[]} threads={[]} glance={glance} />)
    expect(screen.getByText('1 active conflict')).toBeTruthy()
    expect(screen.getByText('2 rumors circulating')).toBeTruthy()
  })
})

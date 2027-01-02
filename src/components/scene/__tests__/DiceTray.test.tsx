import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, act, waitFor } from '@testing-library/react'
import { DiceTray } from '../DiceTray'
import type { ShownRoll } from '@/lib/game/rollShow'

const roll: ShownRoll = {
  id: 'r1', characterName: 'Kess', kind: 'move', dice: [4, 5],
  modifiers: [{ label: 'Cool', value: 1 }], total: 10, band: 'full',
  bandLabel: 'Full success', moveName: 'Act Under Fire',
}

describe('DiceTray', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }) as any
  })
  afterEach(() => { vi.useRealTimers() })

  it('lands on the persisted faces, not a new roll', () => {
    render(<DiceTray rolls={[roll]} />)
    act(() => { vi.advanceTimersByTime(1100) })
    expect(screen.getByText(/4 and 5/)).toBeTruthy()
    expect(screen.getByText(/Full success/)).toBeTruthy()
    expect(screen.queryByText(/\+1 Cool/)).toBeNull()
    expect(screen.queryByText(/= 10/)).toBeNull()
  })

  it('stays settled when the same roll is read again, and tumbles for another', () => {
    const { rerender } = render(<DiceTray rolls={[roll]} />)
    act(() => { vi.advanceTimersByTime(1100) })
    rerender(<DiceTray rolls={[{ ...roll }]} />)
    expect(screen.getAllByText(/4 and 5/).length).toBeGreaterThan(0)
    rerender(<DiceTray rolls={[{ ...roll, id: 'r2', dice: [1, 6] }]} />)
    expect(screen.queryByText(/1 and 6/)).toBeNull()
    act(() => { vi.advanceTimersByTime(1100) })
    expect(screen.getByText(/1 and 6/)).toBeTruthy()
  })

  it('skips the tumble when the player prefers reduced motion', async () => {
    window.matchMedia = vi.fn().mockReturnValue({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }) as any
    render(<DiceTray rolls={[roll]} />)
    await act(async () => {})
    expect(screen.getByText(/4 and 5/)).toBeTruthy()
  })

  it('renders nothing when there was no roll', () => {
    const { container } = render(<DiceTray rolls={[]} />)
    expect(container).toBeEmptyDOMElement()
  })
})

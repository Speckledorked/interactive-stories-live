import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { useLiveGameHours } from '../useLiveGameHours'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

const pass = (ms: number) => act(() => vi.advanceTimersByTime(ms))

describe('useLiveGameHours', () => {
  it('runs forward while the page is open', () => {
    const { result } = renderHook(() => useLiveGameHours(23.5, null))
    pass(31 * 60_000)
    expect(result.current).toBeCloseTo(24 + 1 / 60, 3)
  })

  it('runs at the campaign speed', () => {
    const { result } = renderHook(() => useLiveGameHours(10, 30))
    pass(60_000)
    expect(result.current).toBeCloseTo(10.5, 1)
  })

  it('redraws only when the minute shown changes', () => {
    let renders = 0
    renderHook(() => { renders++; return useLiveGameHours(10, null) })
    const before = renders
    pass(50_000)
    expect(renders).toBe(before)
  })
})

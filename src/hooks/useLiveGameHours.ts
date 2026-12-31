import { useEffect, useState } from 'react'
import { hoursPerRealHour } from '@/lib/game/cronHeartbeat'

const MINUTE = 1 / 60

/**
 * The campaign's clock, running. `hours` is what it read when the server
 * answered; this carries it forward from there. Moves a game minute at a
 * time, so the page only redraws when the time shown changes.
 */
export function useLiveGameHours(hours: number, rate: number | null | undefined): number {
  const [live, setLive] = useState(hours)

  useEffect(() => {
    const startedAt = Date.now()
    const perRealHour = hoursPerRealHour(rate)
    const read = () => {
      const now = hours + ((Date.now() - startedAt) / 3_600_000) * perRealHour
      setLive(Math.floor(now / MINUTE) * MINUTE)
    }
    read()
    const timer = setInterval(read, 1000)
    return () => clearInterval(timer)
  }, [hours, rate])

  return live
}

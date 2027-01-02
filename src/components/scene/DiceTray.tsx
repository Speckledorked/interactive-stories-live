// The real server-side 2d6, shown as the table sees it.
// Faces come from the persisted roll. The tumble is decoration; reduced
// motion skips it and lands on the same faces.

'use client'

import { useEffect, useState } from 'react'
import type { ShownRoll } from '@/lib/game/rollShow'

const BAND: Record<ShownRoll['band'], string> = {
  miss: 'border-myth-danger/40 bg-myth-danger/10 text-myth-danger',
  partial: 'border-myth-warn/40 bg-myth-warn/10 text-myth-warn',
  full: 'border-myth-good/40 bg-myth-good/10 text-myth-good',
}

const PIPS: Record<number, Array<[number, number]>> = {
  1: [[50, 50]],
  2: [[30, 30], [70, 70]],
  3: [[30, 30], [50, 50], [70, 70]],
  4: [[30, 30], [70, 30], [30, 70], [70, 70]],
  5: [[30, 30], [70, 30], [50, 50], [30, 70], [70, 70]],
  6: [[30, 28], [70, 28], [30, 50], [70, 50], [30, 72], [70, 72]],
}

function Die({ face, tumbling }: { face: number; tumbling: boolean }) {
  return (
    <svg
      viewBox="0 0 100 100"
      className={`h-12 w-12 ${tumbling ? 'dice-tumble' : ''}`}
      aria-hidden="true"
    >
      <rect x="6" y="6" width="88" height="88" rx="14" className="fill-myth-surface-raised stroke-myth-border-strong" strokeWidth="4" />
      {(PIPS[face] ?? PIPS[1]).map(([x, y], i) => (
        <circle key={i} cx={x} cy={y} r="8" className="fill-myth-ink" />
      ))}
    </svg>
  )
}

function signed(n: number) {
  return n > 0 ? `+${n}` : `${n}`
}

export function DiceTray({ rolls }: { rolls: ShownRoll[] }) {
  const [ready, setReady] = useState(false)
  const [reduce, setReduce] = useState(false)

  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)')
    setReduce(mq.matches)
  }, [])

  useEffect(() => {
    setReady(false)
    if (rolls.length === 0) return
    if (reduce) { setReady(true); return }
    const t = window.setTimeout(() => setReady(true), 1100)
    return () => window.clearTimeout(t)
  }, [rolls, reduce])

  if (rolls.length === 0) return null

  return (
    <div role="status" aria-live="polite" className="space-y-3">
      {rolls.map((roll) => (
        <div key={roll.id} className={`rounded-lg border p-4 ${BAND[roll.band]}`}>
          <p className="text-sm font-medium text-myth-ink">
            {roll.characterName}
            {roll.moveName ? ` · ${roll.moveName}` : roll.kind === 'death_save' ? ' · between life and death' : ''}
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <Die face={ready ? roll.dice[0] : 1} tumbling={!ready && !reduce} />
            <Die face={ready ? roll.dice[1] : 1} tumbling={!ready && !reduce} />
            {ready && (
              <div className="min-w-0 text-sm text-myth-ink">
                <p>
                  {roll.dice[0]} and {roll.dice[1]}
                  {roll.modifiers.map((m) => ` ${signed(m.value)} ${m.label}`).join('')}
                  {` = ${roll.total}`}
                </p>
                <p className="font-medium">{roll.bandLabel}</p>
              </div>
            )}
          </div>
        </div>
      ))}
    </div>
  )
}

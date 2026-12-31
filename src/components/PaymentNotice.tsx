// src/components/PaymentNotice.tsx
// What happened at checkout, shown on the page Stripe sends the player back to.

'use client'

import { useEffect, useRef, useState } from 'react'

// Stripe confirms the payment to the server separately, usually within
// seconds of sending the player back.
const CREDIT_ARRIVES_MS = 4000

export function PaymentNotice({ onCredited }: { onCredited?: () => void }) {
  const [outcome, setOutcome] = useState<string | null>(null)
  const notice = useRef<HTMLParagraphElement>(null)

  useEffect(() => {
    const url = new URL(window.location.href)
    const payment = url.searchParams.get('payment')
    if (payment !== 'success' && payment !== 'cancelled') return
    setOutcome(payment)
    // So a refresh does not announce the same payment again.
    url.searchParams.delete('payment')
    window.history.replaceState(window.history.state, '', url)
    if (payment === 'success' && onCredited) setTimeout(onCredited, CREDIT_ARRIVES_MS)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, on arrival
  }, [])

  // It can sit below the fold, and it is what the player came back to see.
  useEffect(() => {
    notice.current?.scrollIntoView({ block: 'center' })
  }, [outcome])

  if (!outcome) return null
  const paid = outcome === 'success'
  return (
    <p
      ref={notice}
      role="status"
      className={`mb-4 rounded-lg border p-3 text-sm ${
        paid ? 'border-myth-good/30 bg-myth-good/10 text-myth-good' : 'border-myth-border bg-myth-surface text-myth-ink-muted'
      }`}
    >
      {paid
        ? 'Payment received. Your balance updates within a few seconds.'
        : 'Checkout cancelled. You were not charged.'}
    </p>
  )
}

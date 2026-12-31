// src/components/TopUpPicker.tsx
// Choose an amount and go to Stripe. Shared by the settings page and the
// out-of-funds popup, so both offer the same amounts.

'use client'

import { useState } from 'react'
import { authenticatedFetch } from '@/lib/clientAuth'
import { Button } from '@/components/ui/button'
import { TOP_UP_OPTIONS_CENTS } from '@/lib/payment/limits'

interface TopUpPickerProps {
  /** The campaign to come back to after paying. Settings when absent. */
  campaignId?: string
  onCancel: () => void
}

export function TopUpPicker({ campaignId, onCancel }: TopUpPickerProps) {
  const [amount, setAmount] = useState(TOP_UP_OPTIONS_CENTS[0])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const checkout = async () => {
    setLoading(true)
    setError('')
    try {
      const response = await authenticatedFetch('/api/user/balance/add', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ amountInCents: amount, campaignId }),
      })
      const data = await response.json()
      if (response.ok && data.checkoutUrl) {
        window.location.href = data.checkoutUrl
        return
      }
      setError(data.error || 'Could not open checkout. You have not been charged.')
    } catch {
      setError('Could not open checkout. You have not been charged.')
    }
    setLoading(false)
  }

  return (
    <div>
      <div role="radiogroup" aria-label="Amount to add" className="mb-4 grid grid-cols-3 gap-2">
        {TOP_UP_OPTIONS_CENTS.map((cents) => (
          <button
            key={cents}
            type="button"
            role="radio"
            aria-checked={amount === cents}
            onClick={() => setAmount(cents)}
            disabled={loading}
            className={`min-h-[52px] rounded-lg border text-lg font-bold transition-colors disabled:opacity-50 ${
              amount === cents
                ? 'border-myth-accent bg-myth-accent/10 text-myth-ink'
                : 'border-myth-border bg-myth-surface-sunken text-myth-ink-muted hover:border-myth-accent/50'
            }`}
          >
            ${cents / 100}
          </button>
        ))}
      </div>

      {error && (
        <p role="alert" className="mb-4 rounded-lg border border-myth-danger/30 bg-myth-danger/10 p-3 text-sm text-myth-danger">
          {error}
        </p>
      )}

      <div className="flex gap-3">
        <Button variant="primary" fullWidth onClick={checkout} disabled={loading}>
          {loading ? 'Opening checkout...' : `Add $${amount / 100}`}
        </Button>
        <Button variant="secondary" onClick={onCancel} disabled={loading}>
          Cancel
        </Button>
      </div>

      <p className="mt-4 text-center text-xs text-myth-ink-faint">Payments are securely processed by Stripe.</p>
    </div>
  )
}

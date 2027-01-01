// src/components/BalanceDisplay.tsx
// Display user's balance and add funds button

'use client'

import { useState, useEffect } from 'react'
import { authenticatedFetch } from '@/lib/clientAuth'
import { Button } from '@/components/ui/button'
import { PaymentNotice } from '@/components/PaymentNotice'
import { TopUpPicker } from '@/components/TopUpPicker'

interface BalanceDisplayProps {
  userId: string
}

export default function BalanceDisplay({ userId }: BalanceDisplayProps) {
  const [balance, setBalance] = useState<number>(0)
  const [balanceFormatted, setBalanceFormatted] = useState<string>('$0.00')
  const [playsFree, setPlaysFree] = useState(false)
  const [showAddFunds, setShowAddFunds] = useState(false)

  useEffect(() => {
    loadBalance()
  }, [userId])

  const loadBalance = async () => {
    try {
      const response = await authenticatedFetch('/api/user/balance')
      if (response.ok) {
        const data = await response.json()
        setBalance(data.balance)
        setBalanceFormatted(data.balanceFormatted)
        setPlaysFree(data.playsFree)
      }
    } catch (err) {
      console.error('Failed to load balance:', err)
    }
  }

  const getBalanceColorClass = () => {
    if (balance < 20) return 'text-myth-danger' // Not enough for a solo turn
    if (balance < 100) return 'text-myth-warn' // A handful of turns left
    return 'text-myth-good'
  }

  if (playsFree) return <p className="text-sm text-myth-ink-muted">You play free.</p>

  return (
    <div className="relative">
      <PaymentNotice onCredited={loadBalance} />
      {/* Balance Display */}
      <Button
        variant="secondary"
        onClick={() => setShowAddFunds(!showAddFunds)}
        title="Click to add funds"
      >
        <svg
          className="w-4 h-4 text-myth-ink-faint"
          fill="none"
          stroke="currentColor"
          viewBox="0 0 24 24"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={2}
            d="M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M21 12a9 9 0 11-18 0 9 9 0 0118 0z"
          />
        </svg>
        <span className={`text-sm font-bold ${getBalanceColorClass()}`}>
          {balanceFormatted}
        </span>
      </Button>

      {/* Add Funds Modal */}
      {showAddFunds && (
        <>
          {/* Backdrop */}
          <div
            className="fixed inset-0 z-40 bg-black/50"
            onClick={() => setShowAddFunds(false)}
          />

          {/* Modal */}
          <div className="fixed top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 z-50 w-[calc(100%-2rem)] max-w-md">
            <div className="rounded-lg border border-myth-border bg-myth-surface-raised p-6 shadow-[0_1px_2px_rgba(0,0,0,0.06),0_8px_24px_rgba(0,0,0,0.16)]">
              <h3 className="mb-4 text-xl font-bold text-myth-ink">Add Funds</h3>

              <div className="mb-4">
                <p className="mb-2 text-sm text-myth-ink-muted">
                  Current Balance:{' '}
                  <span className={`font-bold ${getBalanceColorClass()}`}>
                    {balanceFormatted}
                  </span>
                </p>
                <div className="space-y-1 text-xs text-myth-ink-faint">
                  <p className="mb-1 font-semibold text-myth-ink-muted">Pricing:</p>
                  <p>
                    You pay after each turn, based on how much work the turn took. A turn is usually
                    around 15 to 25 cents, split across everyone in the scene.
                  </p>
                </div>
              </div>

              <TopUpPicker onCancel={() => setShowAddFunds(false)} />
            </div>
          </div>
        </>
      )}
    </div>
  )
}

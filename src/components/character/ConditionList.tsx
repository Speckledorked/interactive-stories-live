// src/components/character/ConditionList.tsx
// Each wound or condition, what it does and what would end it.

import { conditionEffects, conditionEnds, type ShownCondition } from '@/lib/game/conditionWords'

export default function ConditionList({ conditions, statLabels }: { conditions: ShownCondition[]; statLabels: unknown }) {
  return (
    <ul className="space-y-3">
      {conditions.map((condition, i) => (
        <li key={condition.id ?? i} className="border-l-2 border-myth-danger/40 pl-3">
          <p className="text-sm font-medium text-myth-danger">{condition.name}</p>
          {condition.description && <p className="text-sm text-myth-ink-muted">{condition.description}</p>}
          <p className="mt-1 text-sm text-myth-ink">{conditionEffects(condition, statLabels).join(' ')}</p>
          <p className="text-xs text-myth-ink-faint">{conditionEnds(condition)}</p>
        </li>
      ))}
    </ul>
  )
}

// src/components/character/__tests__/growthHistory.test.tsx
import { expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'

vi.mock('next/navigation', () => ({ useParams: () => ({ id: 'c' }) }))

import CharacterSheetDisplay from '../CharacterSheetDisplay'

it('names an ability that was learned, never by its id', () => {
  const entry = { timestamp: '2026-01-01T00:00:00Z', type: 'move_learned', details: { moveId: 'move_17', moveName: 'Leap the gap', reason: 'Jumped a lot' } }
  render(<CharacterSheetDisplay character={{ id: 'x', name: 'Arden', harm: 0, advancementLog: { entries: [entry] } }} />)
  fireEvent.click(screen.getByRole('tab', { name: /Attributes/ }))
  expect(screen.getByText('Leap the gap')).toBeTruthy()
  expect(screen.queryByText('move_17')).toBeNull()
})

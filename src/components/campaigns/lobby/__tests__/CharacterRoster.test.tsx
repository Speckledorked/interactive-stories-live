import React from 'react'
import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { CharacterRoster } from '../CharacterRoster'

describe('CharacterRoster', () => {
  it('shows how hurt a character is and the conditions they carry', () => {
    render(
      <CharacterRoster
        campaignId="c1"
        currentUserId="u1"
        activePlayerCount={1}
        onCreateCharacter={() => {}}
        onDeleteCharacter={() => {}}
        harmTheme={null}
        characters={[
          {
            id: 'a',
            name: 'Wren',
            isAlive: true,
            harm: 4,
            conditions: { conditions: [{ id: '1', name: 'Broken Arm' }] },
            userId: 'u1',
            user: { email: 'x' },
          },
          { id: 'b', name: 'Oda', isAlive: true, harm: 0, conditions: null, userId: 'u1', user: { email: 'x' } },
          { id: 'c', name: 'Pike', isAlive: false, harm: 6, userId: 'u1', user: { email: 'x' } },
        ]}
      />
    )
    expect(screen.getByText('Impaired')).toBeTruthy()
    expect(screen.getByText('Broken Arm')).toBeTruthy()
    expect(screen.getByText('Fine')).toBeTruthy()
    expect(screen.getByText('Dead')).toBeTruthy()
  })
})

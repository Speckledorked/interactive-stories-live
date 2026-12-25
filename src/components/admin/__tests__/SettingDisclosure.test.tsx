// The contract that makes collapsing safe: the value is readable while
// closed, and the controls are genuinely not on the page.

import { describe, it, expect } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { SettingDisclosure } from '../SettingDisclosure'

describe('SettingDisclosure', () => {
  it('shows the value while closed, and not the controls', () => {
    render(
      <SettingDisclosure title="Content Moderation" summary="Standard — violence allowed">
        <textarea defaultValue="the controls" />
      </SettingDisclosure>
    )

    expect(screen.getByText('Standard — violence allowed')).toBeTruthy()
    // Unmounted, not merely hidden: these panels hold textareas of
    // thousands of characters, and a closed one should cost nothing.
    expect(screen.queryByRole('textbox')).toBeNull()
  })

  it('opens and closes on click', () => {
    render(
      <SettingDisclosure title="Content Moderation" summary="Standard">
        <textarea defaultValue="the controls" />
      </SettingDisclosure>
    )

    const toggle = screen.getByRole('button')
    expect(toggle.getAttribute('aria-expanded')).toBe('false')

    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByRole('textbox')).toBeTruthy()

    fireEvent.click(toggle)
    expect(screen.queryByRole('textbox')).toBeNull()
  })

  it('can start open, for the rare setting worth landing on', () => {
    render(
      <SettingDisclosure title="T" summary="S" defaultOpen>
        <textarea />
      </SettingDisclosure>
    )
    expect(screen.getByRole('textbox')).toBeTruthy()
  })

  it('marks a notable setting so it reads differently while closed', () => {
    // Used for a campaign paying per scene — the whole point is that it
    // stands out without being opened.
    const { container: plain } = render(<SettingDisclosure title="T" summary="S">x</SettingDisclosure>)
    const { container: notable } = render(
      <SettingDisclosure title="T" summary="S" tone="notable">
        x
      </SettingDisclosure>
    )

    expect(plain.querySelector('.text-myth-accent')).toBeNull()
    expect(notable.querySelector('.text-myth-accent')).not.toBeNull()
  })
})

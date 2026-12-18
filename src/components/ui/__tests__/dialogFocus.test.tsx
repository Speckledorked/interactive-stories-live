// src/components/ui/__tests__/dialogFocus.test.tsx
//
// Reported from a real phone: "Every keypad press automatically moves me
// to the next box." Typing in the campaign-creation form lost the field
// after one character — the title ended up holding a single letter.
//
// The cause was in this primitive, not the form. DialogContent's focus
// effect listed `onOpenChange` in its dependencies, and every call site
// passes an inline arrow:
//
//     <Dialog open onOpenChange={(next) => { if (!next) onClose() }}>
//
// So a keystroke set state, the parent re-rendered, the handler got a new
// identity, and the whole effect tore down and re-ran. Its cleanup calls
// restoreFocusTo.current.focus(), and its fresh run schedules a frame that
// focuses the panel's FIRST focusable element — which, in that modal, is
// the header's back button, sitting before the form in DOM order. Focus
// left the input on every single keypress, and on iOS that closes the
// keyboard.
//
// All four Dialog call sites passed an inline handler, so every dialog in
// the app with a text field had this.
//
// These tests pin the user-visible property — typing in a dialog keeps the
// caret where it is — rather than the implementation that currently
// delivers it, so a future refactor of the trap has to keep it true.

import React from 'react'
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, act } from '@testing-library/react'

import { Dialog, DialogContent, DialogTitle } from '../dialog'
import { Input } from '../input'

/** Let the effect's requestAnimationFrame callback run. */
async function nextFrame() {
  await act(async () => {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
  })
}

/**
 * A dialog shaped like the real one: a header button BEFORE the fields, so
 * the panel's first focusable element is not the input. That ordering is
 * what turned a re-running effect into a visible focus jump.
 */
function Harness() {
  const [value, setValue] = React.useState('')
  return (
    // Inline handler on purpose — this is what every real call site does,
    // and a fix that only works with a memoised handler fixes nothing.
    <Dialog open onOpenChange={(next) => { if (!next) void next }}>
      <DialogContent hideClose>
        <DialogTitle>Campaign Details</DialogTitle>
        <button type="button">Back to templates</button>
        <Input
          aria-label="Campaign Title"
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
      </DialogContent>
    </Dialog>
  )
}

describe('typing inside a dialog', () => {
  it('keeps focus in the field across a keystroke', async () => {
    render(<Harness />)
    await nextFrame()

    const input = screen.getByLabelText('Campaign Title')
    input.focus()
    expect(document.activeElement).toBe(input)

    fireEvent.change(input, { target: { value: 'L' } })
    await nextFrame()

    expect(
      document.activeElement,
      'focus left the field after one keystroke — the reported bug'
    ).toBe(input)
  })

  it('keeps every character, not just the first', async () => {
    // The symptom as the user saw it: a title box holding "L".
    render(<Harness />)
    await nextFrame()

    const input = screen.getByLabelText('Campaign Title') as HTMLInputElement
    input.focus()

    for (const next of ['L', 'Lo', 'Los', 'Lost']) {
      fireEvent.change(input, { target: { value: next } })
      await nextFrame()
      expect(document.activeElement, `focus left while typing "${next}"`).toBe(input)
    }

    expect(input.value).toBe('Lost')
  })

  it('still moves focus into the panel when it opens', async () => {
    // The trap's actual job, which the fix must not trade away.
    function Opener() {
      const [open, setOpen] = React.useState(false)
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>Open</button>
          <Dialog open={open} onOpenChange={(next) => setOpen(next)}>
            <DialogContent hideClose>
              <DialogTitle>Campaign Details</DialogTitle>
              <Input aria-label="Campaign Title" />
            </DialogContent>
          </Dialog>
        </>
      )
    }

    render(<Opener />)
    fireEvent.click(screen.getByText('Open'))
    await nextFrame()

    expect(document.activeElement).toBe(screen.getByLabelText('Campaign Title'))
  })

  it('still closes on Escape', async () => {
    // Escape reads the handler through the same path the fix changes.
    const onOpenChange = vi.fn()
    render(
      <Dialog open onOpenChange={onOpenChange}>
        <DialogContent hideClose>
          <DialogTitle>Campaign Details</DialogTitle>
          <Input aria-label="Campaign Title" />
        </DialogContent>
      </Dialog>
    )
    await nextFrame()

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })
})

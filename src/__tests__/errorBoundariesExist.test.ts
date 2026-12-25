// src/__tests__/errorBoundariesExist.test.ts
//
// The app shipped without a single error boundary.
//
// In the App Router that is not a missing nicety: a throw anywhere in a
// client component unmounts the tree, so the player gets a white screen
// with no route back, and nothing anywhere records that it happened. A
// player reported "it crashed once" and there was nothing to look at —
// no stack, no route, no timestamp, no count of how many others hit the
// same thing and said nothing.
//
// The reason it was missing is that nothing fails when it is: the app
// builds, every test passes, and the gap is invisible until a real person
// hits it. That is exactly the kind of absence this repo makes a test
// out of.

import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync } from 'fs'
import { join } from 'path'

const APP = join(__dirname, '..', 'app')

describe('the app can survive a client-side throw', () => {
  it('has a route-level error boundary', () => {
    expect(existsSync(join(APP, 'error.tsx'))).toBe(true)
  })

  it('has a global boundary for when the root layout itself fails', () => {
    // error.tsx lives inside the root layout, so it cannot catch a throw
    // in that layout. global-error.tsx is the only thing that can.
    const file = join(APP, 'global-error.tsx')
    expect(existsSync(file)).toBe(true)

    // It must render its own document, because the layout that would have
    // supplied one is the thing that failed.
    const source = readFileSync(file, 'utf8')
    expect(source).toMatch(/<html/)
    expect(source).toMatch(/<body/)
  })

  it('offers a way out, not just an apology', () => {
    for (const name of ['error.tsx', 'global-error.tsx']) {
      const source = readFileSync(join(APP, name), 'utf8')
      // `reset` re-renders the failed segment without a reload, which is
      // the cheapest thing that often works. A boundary that only
      // explains the failure leaves the player exactly as stuck.
      expect(source, `${name} must call reset`).toMatch(/onClick=\{reset\}/)
    }
  })

  it('reports what broke, so the next one is diagnosable', () => {
    for (const name of ['error.tsx', 'global-error.tsx']) {
      const source = readFileSync(join(APP, name), 'utf8')
      expect(source, `${name} must report`).toContain('/api/client-errors')
      // A failed report must never replace the error already on screen.
      expect(source, `${name} must swallow reporting failures`).toMatch(/\.catch\(\(\) => \{\}\)/)
    }
  })

  it('tells the player the software failed, not the fiction', () => {
    // Every other surface speaks as the game master of the world. This is
    // the one place that voice would actively mislead: a player staring at
    // a broken page needs to know it is the page.
    const source = readFileSync(join(APP, 'error.tsx'), 'utf8')
    expect(source).toMatch(/broke on our side/i)
  })
})

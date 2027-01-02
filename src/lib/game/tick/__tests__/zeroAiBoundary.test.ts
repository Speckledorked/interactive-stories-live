// src/lib/game/tick/__tests__/zeroAiBoundary.test.ts
// #419: the tick's AI-free boundary, enforced by a mechanism.
//
// docs/ARCHITECTURE.md's strongest architectural claim is that the world
// tick makes "zero AI calls… across every handler AND EVERYTHING IT
// TRANSITIVELY IMPORTS". The runtime property genuinely holds — the audit
// verified it across the full closure — but nothing enforced it.
//
// npcDispositionTick imported `ConsequenceAction` from
// @/lib/ai/consequenceExtraction, which transitively imports openaiFetch.
// The import is type-only, so TypeScript erased it and nothing reached the
// bundle — but it was NOT written `import type`, so the boundary was
// upheld by a compiler optimisation rather than by anything a reader could
// see. One value usage added to that import would have silently pulled an
// AI client into the tick closure, and no test would have noticed.
//
// An architectural boundary that matters, stated in prose and enforced by
// nothing, is a boundary that holds until someone is in a hurry.
//
// ── Scope ─────────────────────────────────────────────────────────────────
//
// The claim is about the HANDLER PASS, not about everything in this
// directory. worldTick.ts's own function body calls
// logSignificantChanges/syncWikiEntriesForChanges AFTER the transaction
// commits, and those legitimately embed and narrate — the audit counted
// seven such post-commit call sites and the doc's error was claiming
// "one", not claiming they don't exist. So this walks the transitive
// closure of the REGISTERED TICK_HANDLERS specifically.

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { importClosure, resolveImport, SRC_ROOT, stripComments } from '../../__tests__/importClosure'

const TICK_DIR = join(__dirname, '..')
const WORLD_TICK = join(TICK_DIR, '..', 'worldTick.ts')

/** The modules the registered tick handlers actually pull in at runtime. */
function handlerClosure(): Map<string, string> {
  const worldTickSource = readFileSync(WORLD_TICK, 'utf8')
  const declaration = stripComments(worldTickSource).match(/const TICK_HANDLERS: TickHandler\[\] = \[([^\]]*)\]/)
  if (!declaration) throw new Error('TICK_HANDLERS declaration not found — this guard needs updating')

  const handlerNames = declaration[1]
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)

  // Map each registered handler back to the module it was imported from,
  // so a handler that is defined but never registered is correctly out of
  // scope, and a newly registered one is automatically in it.
  const roots: string[] = []
  for (const name of handlerNames) {
    const importLine = worldTickSource.match(
      new RegExp(`^import\\s*\\{[^}]*\\b${name}\\b[^}]*\\}\\s*from\\s*['"]([^'"]+)['"]`, 'm')
    )
    if (!importLine) throw new Error(`Could not find the import for registered handler ${name}`)
    const resolved = resolveImport(WORLD_TICK, importLine[1])
    if (resolved) roots.push(resolved)
  }

  return new Map([...importClosure(roots)].map(([file, { source }]) => [file, source]))
}

describe('the world tick handler pass imports no AI values (#419)', () => {
  it('pulls no lib/ai module into the handler closure at runtime', () => {
    const offenders = [...handlerClosure().keys()].filter((file) => file.includes(`${'/lib/ai/'}`))

    expect(
      offenders.map((f) => f.replace(SRC_ROOT, 'src')),
      `These lib/ai modules are reachable from a registered TICK_HANDLER by VALUE import. ` +
        `The handler pass is AI-free by design and ARCHITECTURE.md states so as a load-bearing ` +
        `claim — write "import type" if only the type is needed. If a handler genuinely needs ` +
        `an AI call, the claim needs revising before the code does.`
    ).toEqual([])
  })

  it('calls no AI client anywhere in the handler closure', () => {
    const offenders = [...handlerClosure().entries()]
      .filter(([, source]) => /\b(openaiFetch|anthropicFetch|embedWithCostTracking)\s*\(/.test(stripComments(source)))
      .map(([file]) => file.replace(SRC_ROOT, 'src'))

    expect(offenders, 'A module in the tick handler closure makes an AI call.').toEqual([])
  })

  it('uses no random source, so a tick is reproducible from state alone', () => {
    // This was the ORIGINAL basis for the determinism claim, and it still
    // holds — the tick uses stableHash, never Math.random. #375 broke
    // determinism a different way (capOrdering's new Date() became the
    // selection key for every capped query), which is why the wall clock
    // is now captured once in worldTick.ts and passed in rather than read
    // inside a handler.
    const offenders = [...handlerClosure().entries()]
      .filter(([, source]) => /Math\.random\s*\(/.test(stripComments(source)))
      .map(([file]) => file.replace(SRC_ROOT, 'src'))

    expect(offenders, 'A module in the tick handler closure uses Math.random.').toEqual([])
  })
})

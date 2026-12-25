// src/__tests__/noHardcodedTrackNames.test.ts
//
// A track's name belongs to the fiction, not to the engine.
//
// noPlayerFacingSpoilers.test.ts already enforces this for teaching copy,
// but it walks typed registries — MECHANICS, ORIENTATION_CARDS, the
// release notes — so it cannot see a single character of the actual UI.
// That is how a hardcoded "Health" label sat on the character sheet for
// the life of the feature while corruption, two cards away, was correctly
// rendering `corruptionTheme.name`: nothing was watching the components.
//
// Three rules, and they fail for three different reasons:
//
//   - The canonical stat keys are ENGINE VOCABULARY. Campaign.statLabels
//     renames all five per campaign, so a literal "Hot" or "Sharp" in the
//     UI is both a leak and wrong for any campaign that renamed it.
//   - Stress is HIDDEN ENTIRELY — not a band, not a label, nothing. A
//     visible stress meter turns stress into a resource to manage.
//   - "Health" and "Corruption" are not leaks, they are DEFAULTS
//     MASQUERADING AS NAMES. Both tracks have per-campaign themes; writing
//     the English word freezes every world to one vocabulary.
//
// Matching is on JSX text and label-ish props only, so identifiers
// (character.harm, corruptionTheme, HARM_STATUS_COLORS) are untouched and
// deliberately so — those are names for machinery, with no reader.

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { globSync } from 'glob'

const ROOT = join(__dirname, '..', '..')

const UI_GLOBS = ['src/app/**/*.tsx', 'src/components/**/*.tsx']

/**
 * Surfaces only a campaign host sees, where naming the raw mechanic is the
 * honest thing to do: an admin panel exists to show the machine. The
 * exclusion is by directory, not by guesswork about intent.
 */
const EXCLUDED = ['src/app/campaigns/[id]/admin/', 'src/components/admin/']

const BANNED: { name: string; pattern: RegExp; why: string }[] = [
  {
    name: 'engine stat key',
    pattern: /^(cool|hard|hot|sharp|weird)$/i,
    why: 'Campaign.statLabels renames these per campaign — render the label, not the key',
  },
  {
    name: 'stress',
    pattern: /^stress$/i,
    why: 'stress is hidden entirely — not even a band',
  },
  {
    name: 'hardcoded harm track name',
    pattern: /^(health|harm)$/i,
    why: 'use harmThemeFor(campaign.harmTheme).name',
  },
  {
    name: 'hardcoded corruption track name',
    pattern: /^corruption$/i,
    why: 'use parseCorruptionTheme(campaign.corruptionTheme).name',
  },
]

function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/^\s*\/\/.*$/gm, ' ')
    .replace(/\s\/\/.*$/gm, ' ')
}

/**
 * Text a player actually reads: JSX text nodes, and the props that render
 * as visible text. Anything containing `{` is skipped — that is an
 * interpolation, which is exactly the fix this test asks for.
 */
function visibleStrings(source: string): string[] {
  const out: string[] = []
  for (const m of source.matchAll(/>([^<>{}]+)</g)) out.push(m[1])
  for (const m of source.matchAll(/\b(?:label|title|placeholder|aria-label)=["']([^"'{}]+)["']/g)) out.push(m[1])
  return out.map((t) => t.trim()).filter(Boolean)
}

function uiFiles(): string[] {
  return UI_GLOBS.flatMap((g) => globSync(g, { cwd: ROOT }))
    .filter((f) => !EXCLUDED.some((e) => f.startsWith(e)))
    .sort()
}

describe('the UI never hardcodes a track name the fiction should own', () => {
  it('finds UI files to check', () => {
    // A glob that silently matched nothing would make every assertion below
    // vacuously true — the failure mode this whole file exists to prevent.
    expect(uiFiles().length).toBeGreaterThan(40)
  })

  it('renders no banned track name as visible text', () => {
    const offenders: string[] = []

    for (const rel of uiFiles()) {
      const source = stripComments(readFileSync(join(ROOT, rel), 'utf8'))
      for (const text of visibleStrings(source)) {
        for (const { name, pattern, why } of BANNED) {
          if (pattern.test(text)) offenders.push(`${rel}: ${name} "${text}" — ${why}`)
        }
      }
    }

    expect(offenders).toEqual([])
  })
})

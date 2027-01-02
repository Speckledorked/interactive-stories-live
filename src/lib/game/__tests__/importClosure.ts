// What a file pulls in at runtime, and everything that pulls in. For tests
// that hold a line between parts of the code.

import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

export const SRC_ROOT = join(__dirname, '..', '..', '..')

/** Strip comments so prose about a boundary doesn't trip a scan. */
export const stripComments = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '')

/** An import as a file on disk, or null if it's a package. */
export function resolveImport(fromFile: string, specifier: string): string | null {
  const base = specifier.startsWith('@/')
    ? join(SRC_ROOT, specifier.slice(2))
    : specifier.startsWith('.') ? resolve(dirname(fromFile), specifier) : null
  if (!base) return null
  return [`${base}.ts`, `${base}.tsx`, join(base, 'index.ts')].find((f) => existsSync(f)) ?? null
}

/** Every import or re-export that survives compiling. Types are erased, so
 *  `import type`, and a list of nothing but types, cannot call anything. */
export function valueImports(source: string): string[] {
  const code = stripComments(source)
  const found: string[] = []
  for (const [, types, names, from] of code.matchAll(/^(?:import|export)\s+(type\s+)?([^'";]*?)\s*from\s+['"]([^'"]+)['"]/gm)) {
    if (types) continue
    const listed = names.match(/^\{([\s\S]*)\}$/)
    if (listed && listed[1].split(',').map((n) => n.trim()).filter(Boolean).every((n) => n.startsWith('type '))) continue
    found.push(from)
  }
  for (const [, from] of code.matchAll(/^import\s+['"]([^'"]+)['"]/gm)) found.push(from)
  for (const [, from] of code.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g)) found.push(from)
  return found
}

/** Each file reached from `roots`, with its source and who reached it first. */
export function importClosure(roots: string[]): Map<string, { source: string; by: string | null }> {
  const seen = new Map<string, { source: string; by: string | null }>()
  const queue: Array<[string, string | null]> = roots.map((r) => [r, null])
  for (let next = queue.shift(); next; next = queue.shift()) {
    const [file, by] = next
    if (seen.has(file)) continue
    const source = readFileSync(file, 'utf8')
    seen.set(file, { source, by })
    for (const specifier of valueImports(source)) {
      const to = resolveImport(file, specifier)
      if (to && !seen.has(to)) queue.push([to, file])
    }
  }
  return seen
}

/** How a file was reached, for a message that says where to look. */
export function trail(closure: ReturnType<typeof importClosure>, file: string): string {
  const steps: string[] = []
  for (let at: string | null = file; at; at = closure.get(at)?.by ?? null) steps.unshift(at.replace(`${SRC_ROOT}/`, ''))
  return steps.join(' → ')
}

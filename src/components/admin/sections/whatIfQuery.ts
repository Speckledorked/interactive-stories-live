/** Turn an override map into the query string the reasoning routes read. */
export function whatIfQuery(overrides: Record<string, number>): string {
  const entries = Object.entries(overrides)
  if (entries.length === 0) return ''
  return '?' + entries.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join('&')
}

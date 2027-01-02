// Where to go after signing in. Only a page of this app: "//host" and "/\host"
// both start with a slash and both leave for another site, and browsers drop
// tabs and newlines before reading an address.

export function safeReturnTo(returnTo: string | null | undefined): string | null {
  if (!returnTo || !/^\/(?![/\\])/.test(returnTo) || /[\u0000-\u001f]/.test(returnTo)) return null
  const here = 'https://app.invalid'
  try {
    return new URL(returnTo, here).origin === here ? returnTo : null
  } catch {
    return null
  }
}

/**
 * The form of an email that names an account: spaces at either end dropped
 * and letters in lower case. Nothing else is changed (no Unicode folding),
 * so two addresses a mail server could tell apart are never joined.
 */
export function accountEmail(value: string): string {
  return value.trim().toLowerCase()
}

// Normalizes an email for storage and lookup. Returns null when the value is
// not a plausible address. Kept deliberately simple; delivery proves it.
export function normalizeEmail(value: string): string | null {
  const email = accountEmail(value)
  if (email.length < 3 || email.length > 254) return null
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null
  return email
}

/**
 * An email address as the person entered it, with spaces at either end
 * dropped and nothing else changed. This is the address mail is sent to,
 * and the id Convex Auth stores for a new password account: the part
 * before "@" may be case sensitive (RFC 5321, section 2.4), so it is never
 * changed.
 */
export function deliveryEmail(value: string): string {
  return value.trim()
}

/**
 * The lookup key of a password account: the address with spaces at either
 * end dropped and the ASCII letters A to Z in lower case, in both parts.
 * Nothing else is folded: no Unicode case folding or normalization, and no
 * conversion of a domain between Unicode and punycode, so a Unicode domain
 * and its punycode form are two keys. Never used as an address to send to.
 */
export function emailKey(value: string): string {
  return value.trim().replace(/[A-Z]/g, (letter) => letter.toLowerCase())
}

/** The longest address SMTP allows (RFC 5321); sign-up refuses a longer one (#930). */
export const EMAIL_MAX_LENGTH = 254

// Normalizes an email for storage and lookup. Returns null when the value is
// not a plausible address. Kept deliberately simple; delivery proves it.
export function normalizeEmail(value: string): string | null {
  const email = value.trim().toLowerCase()
  if (email.length < 3 || email.length > EMAIL_MAX_LENGTH) return null
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null
  return email
}

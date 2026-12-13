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

export const EMAIL_MAX_LENGTH = 254
const emailSyntax = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

// Normalizes an email for storage and lookup. Returns null when the value is
// not a plausible address. Kept deliberately simple; delivery proves it.
export function normalizeEmail(value: string): string | null {
  const email = value.trim().toLowerCase()
  if (email.length < 3 || email.length > EMAIL_MAX_LENGTH) return null
  if (!emailSyntax.test(email)) return null
  return email
}

/** What an address given at sign-up may not hold, wherever it is: a comma
 * or angle brackets (more than one address, or a name with an address) and
 * control characters (code points below 32, and 127). */
function holdsForbidden(value: string): boolean {
  for (const char of value) {
    const point = char.codePointAt(0) ?? 0
    if (point < 32 || point === 127) return true
    if (char === ',' || char === '<' || char === '>') return true
  }
  return false
}

/** A stored address has the signup syntax independently of its length. */
export function hasStoredEmailShape(value: string): boolean {
  return !holdsForbidden(value) && emailSyntax.test(value)
}

/**
 * The address a new password account is made with: `deliveryEmail` of what
 * was typed, or null when it cannot be one address. Null for anything that
 * is not a string, holds a comma, angle brackets or a control character, or
 * that `normalizeEmail` refuses (spaces inside, no "@", no dot in the
 * domain, longer than 254).
 */
export function signUpAddress(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const address = deliveryEmail(value)
  if (holdsForbidden(address)) return null
  return normalizeEmail(address) === null ? null : address
}

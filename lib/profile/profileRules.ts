/**
 * Characters that are not text: C0 controls (all but a line break) and DEL,
 * and the marks and overrides that change the direction of the text after
 * them. A name or line keeps none of them, so it cannot reverse what is
 * written beside it.
 */
const NOT_TEXT =
  /[\u0000-\u0009\u000b-\u001f\u007f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g

/**
 * A line kept from the older editor may span lines; the one-line field shows
 * it joined with spaces, and nothing is stored until Save.
 */
export function oneLine(value: string): string {
  return value.replace(/\s*[\r\n]+\s*/g, ' ').trim()
}

/** A name or line as it is stored, with non-text characters and padding removed. */
export function cleanProfileText(value: string): string {
  return value.replace(NOT_TEXT, '').trim()
}

/** Limits shared by the profile forms and the backend that enforces them. */
export const PROFILE_NAME_MAX_LENGTH = 50
export const PROFILE_BIO_MAX_LENGTH = 500
export const PROFILE_AVATAR_MAX_LENGTH = 512

/** Returns a message to show the writer, or null when the name is allowed. */
export function profileNameError(name: string): string | null {
  const cleaned = cleanProfileText(name)
  if (!cleaned) return 'Enter the name readers will see.'
  if (cleaned.length > PROFILE_NAME_MAX_LENGTH) {
    return `Display name can be up to ${PROFILE_NAME_MAX_LENGTH} characters.`
  }
  return null
}

/** Returns a message to show the writer, or null when the bio is allowed. */
export function profileBioError(bio: string): string | null {
  if (cleanProfileText(bio).length > PROFILE_BIO_MAX_LENGTH) {
    return `Bio can be up to ${PROFILE_BIO_MAX_LENGTH} characters.`
  }
  return null
}

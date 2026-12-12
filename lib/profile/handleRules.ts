import { APP_ROUTE_SEGMENTS } from '../routing/publicContentPath'

export const HANDLE_MIN_LENGTH = 3
export const HANDLE_MAX_LENGTH = 30
/** How many past handles a writer can hold; each keeps redirecting to them. */
export const MAX_RETIRED_HANDLES = 5

const HANDLE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_]*$/

// Names that would read as part of Quilltip itself, on top of the app routes.
const RESERVED_HANDLES = new Set([
  'admin',
  'api',
  'help',
  'quilltip',
  'root',
  'staff',
  'system',
  // Paths of the application's structure, reserved before they ship.
  'lines',
  'pocket',
  'search',
  'shelf',
  'signin',
  'today',
  'you',
  // Old pages that now redirect (lib/routing/redirects): a writer holding
  // one would be sent away from their own page.
  'profile',
  'settings',
  'welcome',
])

// Handles given to new accounts until the writer picks one: an email account's
// (see convex/auth.ts), and a passkey account's readable one, which is also
// the name its passkey is saved under (see convex/passkeys.ts).
const GENERATED_HANDLE_PATTERN = /^q[0-9a-f]{19}$/
export const READER_HANDLE_PREFIX = 'reader_'
/** No 0/o, 1/l/i: the handle is read aloud and typed from a password manager. */
export const READER_HANDLE_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'
export const READER_HANDLE_SUFFIX_LENGTH = 5
const READER_HANDLE_PATTERN = new RegExp(
  `^${READER_HANDLE_PREFIX}[${READER_HANDLE_ALPHABET}]{${READER_HANDLE_SUFFIX_LENGTH}}$`
)

/** How long after it is made an account may take a name and a link typed
 * before it existed (convex/handles.ts keepFirstProfile), by the server's
 * clock. */
export const FIRST_PROFILE_WINDOW_MS = 10 * 60 * 1000

/** True for a handle Quilltip generated at signup, not one the writer chose. */
export function isGeneratedHandle(handle: string) {
  return GENERATED_HANDLE_PATTERN.test(handle) || isReaderHandle(handle)
}

/** True for a passkey account's generated handle, e.g. `reader_k7m2p`. */
export function isReaderHandle(handle: string) {
  return READER_HANDLE_PATTERN.test(handle)
}

/**
 * A handle-shaped starting point from a display name, e.g. "Anaïs O'Neil" →
 * "anais_oneil". Returns null when the name has nothing usable.
 */
export function handleBaseFromName(name: string | null | undefined) {
  const base = (name ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, HANDLE_MAX_LENGTH - 2)
    .replace(/_+$/g, '')
  return base.length >= HANDLE_MIN_LENGTH ? base : null
}

/**
 * A typed handle as every check and change reads it: the ends trimmed,
 * letter case kept.
 */
export function normalizeHandle(typed: string) {
  return typed.trim()
}

/** Uniqueness and redirects ignore letter case. */
export function handleKey(handle: string) {
  return handle.toLowerCase()
}

/** A name kept for Quilltip itself: an app route or a reserved word. */
export function isReservedHandle(handle: string) {
  const key = handleKey(handle)
  return APP_ROUTE_SEGMENTS.has(key) || RESERVED_HANDLES.has(key)
}

/** Returns a message to show the writer, or null when the handle is allowed. */
export function handleFormatError(handle: string): string | null {
  if (handle.length < HANDLE_MIN_LENGTH || handle.length > HANDLE_MAX_LENGTH) {
    return `Use ${HANDLE_MIN_LENGTH} to ${HANDLE_MAX_LENGTH} characters.`
  }
  const shape = handleShapeError(handle)
  if (shape) return shape
  // Keep Quilltip's generated handles available only for account creation.
  if (isGeneratedHandle(handleKey(handle)))
    return 'Choose a handle of your own.'
  return null
}

/** Checks the syntax and reservation of a link independently of its length. */
export function handleShapeError(handle: string): string | null {
  if (!HANDLE_PATTERN.test(handle)) {
    return 'Use letters, numbers and underscores only, starting with a letter or number.'
  }
  if (isReservedHandle(handle)) return 'That handle is reserved.'
  return null
}

/** A stored handle can also be one Quilltip generated at account creation. */
export function isStorableHandle(handle: string): boolean {
  return isGeneratedHandle(handle) || handleFormatError(handle) === null
}

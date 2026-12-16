/**
 * The contract of the one handle editor in the product: the field a person
 * types a handle into, its live check and its save. You (`/you`) and the
 * first publish on the Write desk both use it, so a handle is checked and
 * saved the same way wherever it is chosen. The rule itself is
 * `handleFormatError` (lib/profile/handleRules.ts), which the server
 * applies again in `handles.checkHandle` and `handles.changeHandle`.
 */

/** Where the typed handle stands. */
export type HandleCheck =
  /** The person's handle now: nothing to save. */
  | { kind: 'current' }
  /** Waiting for the server's check. */
  | { kind: 'checking' }
  | { kind: 'available' }
  | { kind: 'taken' }
  /** Refused by the rule: too short, a character, or reserved. */
  | { kind: 'invalid'; message: string }

export type HandleSaveResult =
  | { ok: true; username: string }
  | { ok: false; message: string }

export type HandleEditor = {
  /** What is in the field. */
  value: string
  setValue: (value: string) => void
  check: HandleCheck
  /** The words under the field, or null when there is nothing to say. */
  message: string | null
  /** A changed handle the server says is free. */
  canSave: boolean
  /** Saves `value` as the person's handle (`handles.changeHandle`). */
  save: () => Promise<HandleSaveResult>
}

/** The words under the handle field for a check. */
export function handleCheckMessage(
  check: HandleCheck,
  handle: string,
  host: string
): string | null {
  switch (check.kind) {
    case 'current':
      return null
    case 'checking':
      return 'Checking…'
    case 'available':
      return `${host}/${handle} is free.`
    case 'taken':
      return 'That handle is taken.'
    case 'invalid':
      return check.message
  }
}

/** A failed save in words, from a Convex error's text when it has one. */
export function saveFailureMessage(error: unknown, fallback: string): string {
  const data = (error as { data?: unknown } | null)?.data
  return typeof data === 'string' && data.length > 0 && data.length <= 200
    ? data
    : fallback
}

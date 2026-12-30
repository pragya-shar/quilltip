/**
 * What the editor says about a draft: its status kinds, the short words
 * the top bar shows, and the full sentence said under it (and to a screen
 * reader). No device or account code here: the editor's first paint names
 * them.
 */
import type { LimitName } from './limits'

export type DraftStatus =
  | { kind: 'loading' }
  | { kind: 'new' }
  /** The account is sent these words: answered for over a second. */
  | { kind: 'saving' }
  /** On this device; the account is sent them in a moment, or is being
   * sent them and has not been slow yet. Never said as Saved. */
  | { kind: 'unsent' }
  | { kind: 'saved' }
  /** On this device only, by design: signed out, or not yet added. `own`:
   * it is one writer's (written signed in, or their press on it was not
   * answered), and only they are shown it here. */
  | { kind: 'device'; own?: true }
  /** On this device; the account does not have it yet. */
  | {
      kind: 'device-only'
      /** `waiting`: nothing goes from here yet (another tab sends these
       * words, or the account's copy has not been heard of). */
      reason:
        | 'offline'
        | 'failed'
        | 'too-large'
        | 'held'
        | 'waiting'
        /** The account says no one is signed in. */
        | 'signed-out'
        /** The account refused the request itself; not tried again. */
        | 'fault'
      limit?: LimitName
    }
  /** Neither this device nor the account holds the latest words.
   * `oneSlot`: this browser keeps one copy of a draft while its store does
   * not answer, and these words could not take that place. `sameDraft`: a
   * read of the place at that moment showed this draft's own words from
   * another tab; without it the holder is unknown. */
  | { kind: 'not-saved'; oneSlot?: boolean; sameDraft?: boolean }
  /** Published: not edited here. */
  | { kind: 'locked' }
  /** Not on this device and not in this account. */
  | { kind: 'gone' }

/** The top bar's words: short, so they fit beside Close, Read it and
 * Publish on a phone. The full sentence is `statusSentence`. */
export const STATUS_WORDS = {
  loading: '',
  new: 'New draft',
  saving: 'Saving…',
  unsent: 'On this device',
  saved: 'Saved',
  device: 'On this device',
  'device-only': 'On this device',
  'not-saved': 'Not saved',
  locked: 'Published',
  gone: '',
} as const satisfies Record<DraftStatus['kind'], string>

/** Said of a draft without an owner, whoever reads it: where the words are,
 * and who can see them. */
export const GUEST_DRAFT =
  'Only on this device. Anyone who uses this browser can open it.'

/** Said of a draft that is one writer's and that no account has. */
export const OWN_DRAFT =
  'Not in your account yet. Quilltip shows it here only when you are signed in.'

/** The button that puts this browser's draft in the account. */
export const ADD_TO_ACCOUNT = 'Add to your account'

export function statusWords(status: DraftStatus): string {
  return STATUS_WORDS[status.kind]
}

/**
 * The whole of a status that matters, said under the top bar while it
 * holds (and to a screen reader when it starts), or null when the short
 * words are the whole of it. A status that has a notice of its own (too
 * large, held, signed out, the one slot) says it there.
 */
export function statusSentence(status: DraftStatus): string | null {
  switch (status.kind) {
    case 'device':
      return status.own ? OWN_DRAFT : GUEST_DRAFT
    case 'device-only':
      switch (status.reason) {
        case 'offline':
        case 'failed':
          return 'Saved on this device. Not yet saved to your account. Trying again.'
        case 'waiting':
          return 'Saved on this device. Not yet saved to your account.'
        case 'fault':
          return 'Saved on this device. It could not be saved to your account.'
        default:
          return null
      }
    case 'not-saved':
      return status.oneSlot
        ? null
        : 'Not saved. Keep this page open and try again.'
    default:
      return null
  }
}

/** The kinds a screen reader hears when they change (never each save).
 * `own`: a draft of this device that only its writer is shown. */
export function announcedKind(
  status: DraftStatus
): 'saved' | 'device' | 'own' | 'device-only' | 'not-saved' | null {
  switch (status.kind) {
    case 'device':
      return status.own ? 'own' : 'device'
    case 'saved':
    case 'device-only':
    case 'not-saved':
      return status.kind
    default:
      return null
  }
}

export type DraftNotice =
  | { kind: 'kept-both'; title: string }
  | { kind: 'held' }
  | { kind: 'account-gone' }
  /** Deleted in another tab, and added again from this page. */
  | { kind: 'deleted' }
  /** Published somewhere else while this device held words it lacks. */
  | { kind: 'published-elsewhere'; title: string }

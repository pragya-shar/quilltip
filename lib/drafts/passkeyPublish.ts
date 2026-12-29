/**
 * A signed-out writer publishes by creating a passkey: what the
 * Publish sheet offers and says. Pure: no React, no network.
 *
 * The passkey is offered first only where it can be made here: the browser
 * has passkeys, the deployment's registration switch is open, and the
 * server has not refused passkeys on this page. Anywhere else the sheet is
 * the email one, unchanged.
 */
import type { PasskeyFailure } from '@/lib/passkey/ceremony'
import type { LoaderState } from '@/lib/passkey/loader'
import { SIGN_IN_STORAGE_UNAVAILABLE } from '@/lib/auth/storageProbe'
import { PAGE_RETIRED, PAGE_RETIRED_WORDS } from '@/lib/passkey/pageRetired'
import { ALREADY_SIGNED_IN } from '@/lib/passkey/alreadySignedIn'

export const PASSKEY_PUBLISH_WORDS = {
  primary: 'Create a passkey and publish',
  email: 'Use email instead',
  /** Under "Use email instead": what the email way gives up for now. */
  emailNoTips: 'With email, your article publishes without tips for now.',
  fine: 'A passkey is your face, fingerprint or screen lock. No password.',
  cancelled:
    'No account was made. Nothing was published. Your draft is still here.',
  unsupported:
    'This browser cannot make a passkey, so nothing was published. You can create an account with email.',
  offline: 'You are offline, so nothing was published. Your draft is here.',
  /** The primary after a lost answer: a tap sends that passkey's answer
   * again and never makes a second passkey. */
  sendAgain: 'Try again with the same passkey',
  lost: 'Your passkey was saved, but its answer did not arrive, so nothing was published. Tap I have an account and choose that passkey.',
  exists:
    'This device already has a Quilltip passkey, so nothing was published. Tap I have an account.',
  networkFull:
    'No new account can be made from this network right now, so nothing was published. This device saved a passkey named Quilltip that cannot sign in. You can delete it from your passwords.',
  paused:
    'New passkey accounts are paused right now, so nothing was published. You can use email instead.',
  tooLong: 'That took too long, so nothing was published. Try again.',
  busy: 'Passkeys are busy right now, so no passkey was made and nothing was published. You can use email instead, or try again in a few minutes.',
  notHere:
    'Passkeys are not available on this page, so nothing was published. You can use email instead.',
  /** The passkey code or its first challenge did not load: shown before any
   * press, and a press loads again. */
  loadFailed: 'Passkeys did not load. Tap to try again, or use email instead.',
  failed: 'That did not work, so nothing was published. Try again.',
  /** Another account's session signed this page out, and it was not
   * loaded again: no passkey is made here. */
  retired: PAGE_RETIRED_WORDS,
  /** The writer is signed in by now: no passkey was made (the page held a
   * session at the tap) or no account (the server saw one). The sheet
   * turns to the signed-in publish once the page reads its session. */
  signedIn: 'You are already signed in. Nothing was published.',
} as const

/**
 * Whether the sheet leads with the passkey: undefined while it is not known
 * yet and false where it cannot; the sheet is the email one unless true.
 */
export function offersPasskey(input: {
  signedOut: boolean
  supported: boolean
  /** `passkeys.registrationIsOpen`; undefined while unanswered. */
  registrationOpen: boolean | undefined
  loader: LoaderState
}): boolean | undefined {
  if (!input.signedOut || !input.supported) return false
  if (input.registrationOpen === undefined) return undefined
  if (!input.registrationOpen) return false
  // The server refuses passkeys on this page for good.
  return input.loader !== 'unavailable'
}

/** The line above the primary after a passkey that did not publish. */
export function passkeyPublishFailure(failure: PasskeyFailure): string {
  const w = PASSKEY_PUBLISH_WORDS
  switch (failure.kind) {
    case 'cancelled':
    // Only a run its caller stopped ends so, and this sheet stops none;
    // nothing was sent, as with a closed sheet.
    case 'stopped':
      return w.cancelled
    case 'unsupported':
      return w.unsupported
    case 'offline':
      return w.offline
    case 'unknown':
      return w.lost
    case 'superseded':
      return failure.reason === 'signed-out'
        ? failure.created
          ? 'Your account was created, but this browser was signed out. Nothing was published, and your words stay on this device.'
          : 'This browser was signed out before your sign-in finished. Nothing was published, and your words stay on this device.'
        : failure.created
          ? 'Your account was created, but this browser is signed in to another account now. Nothing was published, and your words stay on this device.'
          : 'This browser is signed in to another account now. Nothing was published, and your words stay on this device.'
    case 'refused':
      switch (failure.code) {
        case 'PASSKEY_EXISTS':
        case 'CREDENTIAL_IN_USE':
          return w.exists
        case 'PASSKEY_NETWORK_FULL':
          return w.networkFull
        case 'ACCOUNTS_PAUSED':
          return w.paused
        case 'CHALLENGE_EXPIRED':
        case 'CHALLENGE_USED':
        case 'CHALLENGE_NOT_FOUND':
          return w.tooLong
        case 'RATE_LIMITED':
        case 'PASSKEY_BUSY':
          return w.busy
        case 'PASSKEY_UNAVAILABLE':
        case 'ORIGIN_NOT_ALLOWED':
          return w.notHere
        case PAGE_RETIRED:
          return w.retired
        case ALREADY_SIGNED_IN:
          return w.signedIn
        case 'STORAGE_UNAVAILABLE':
          return SIGN_IN_STORAGE_UNAVAILABLE
        default:
          return w.failed
      }
  }
}

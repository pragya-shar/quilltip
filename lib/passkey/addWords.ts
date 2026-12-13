/**
 * What the add of a first passkey says (lib/passkey/addFlow.ts). One line
 * for every code the route (`/api/passkey/add`), the password check and
 * the finish (`addPasskey`) can answer, by where it was answered: before
 * the device made anything (`begin`, `confirm`), or after it saved a
 * passkey (`finish`), where a refusal says that the device may keep one.
 *
 * Codes only, as the module passes them on (`AddCode`); never an error's
 * own text.
 */
import { PAGE_RETIRED, PAGE_RETIRED_WORDS } from './pageRetired'

export const ADD_WORDS = {
  /** Before the password field. */
  intro:
    'Confirm your password. Then your device or password manager saves a passkey for your account.',
  passwordLabel: 'Password',
  confirm: 'Confirm password',
  notNow: 'Not now',
  /** The step with the button that opens the system sheet. */
  device: 'Your device or password manager saves a passkey for Quilltip.',
  create: 'Create passkey',
  adding: 'Adding your passkey…',
  /** A success for this attempt. Not "Tips are on": that comes later. */
  saved: 'Passkey saved.',
  /** The account check found a passkey, or the server said so. */
  hasPasskey: 'This account has a passkey.',
  /** The answer was lost: the outcome is not known. */
  unresolved:
    'Your device or password manager may have saved a passkey. We could not tell yet whether it was added to your account.',
  checkAgain: 'Check again',
  checking: 'Checking your account…',
  tryAgain: 'Try again',
} as const

/** The device may keep a passkey the account does not have. */
const KEPT =
  'Your device or password manager may keep a passkey for Quilltip that does not sign in to this account. You can remove it in its passkey settings.'

const notAdded = (why: string) => `${why} ${KEPT}`

export const SESSION_CHANGED = 'SESSION_CHANGED'
export const ADD_CANCELLED = 'ADD_CANCELLED'
export const ADD_DEVICE_UNSURE = 'ADD_DEVICE_UNSURE'
export const ADD_UNSUPPORTED = 'ADD_UNSUPPORTED'
export const ADD_OFFLINE = 'ADD_OFFLINE'
export const NOT_CONFIRMED = 'NOT_CONFIRMED'

/** Before the device made anything: the route, or the challenge after
 * the password. */
const BEGIN = {
  ORIGIN_NOT_ALLOWED: 'Adding a passkey is not available right now.',
  PASSKEY_UNAVAILABLE: 'Adding a passkey is not available right now.',
  NOT_SIGNED_IN: 'You are signed out. Sign in, then add a passkey.',
  SIGN_IN_AGAIN: 'Confirm your password to go on.',
  PASSKEY_EXISTS: ADD_WORDS.hasPasskey,
  ACCOUNTS_PAUSED: 'New passkeys are paused for now. Try again later.',
  PASSKEY_NETWORK_FULL: 'New passkeys are paused for now. Try again later.',
  PASSKEY_BUSY: 'Passkeys are busy right now. Try again in a few minutes.',
  PASSKEY_BUSY_REQUESTS:
    'Passkeys are busy right now. Try again in a few minutes.',
  PASSKEY_BUSY_NETWORK:
    'No new passkey can be added from this network right now. Try again later.',
  RATE_LIMITED: 'Too many tries. Wait a few minutes, then try again.',
  PASSKEY_FAILED: 'That did not work. Try again in a moment.',
  WALLET_NOT_VERIFIED:
    'This account has a linked wallet that is not verified, so a passkey cannot be added.',
} as const

/** The password check (`confirmPassword`). */
const CONFIRM = {
  INVALID_CREDENTIALS: 'That password does not match.',
  TOO_MANY_ATTEMPTS:
    'Too many tries. Wait a few minutes, then try again. Nothing changed.',
  NOT_SIGNED_IN: 'You are signed out. Nothing changed.',
  NO_PASSWORD:
    'This account has no password to confirm with, so a passkey cannot be added here. Nothing changed.',
  [NOT_CONFIRMED]: 'That did not work. Try again in a moment.',
  [ADD_OFFLINE]:
    'We could not reach Quilltip. Check your connection and try again.',
} as const

/** After the device saved a passkey: the finish refused it. */
const FINISH = {
  /** Before the resend of the same answer, with the password again. */
  PASSWORD_NOT_ACCEPTED: notAdded(
    'Your password was not accepted, so no passkey was added.'
  ),
  SIGN_IN_AGAIN: notAdded(
    'Your sign-in needs your password again, so no passkey was added.'
  ),
  NOT_SIGNED_IN: notAdded('You are signed out, so no passkey was added.'),
  PASSKEY_PROOF_NEEDED: notAdded(
    'This account has no password to confirm with, so no passkey was added.'
  ),
  PASSKEY_UNAVAILABLE: notAdded(
    'Adding a passkey is not available right now, so no passkey was added.'
  ),
  PASSKEY_INVALID: notAdded(
    'The passkey answer could not be read, so no passkey was added.'
  ),
  CHALLENGE_NOT_FOUND: notAdded(
    'The request ended before it finished, so no passkey was added.'
  ),
  CHALLENGE_EXPIRED: notAdded(
    'The request ended before it finished, so no passkey was added.'
  ),
  PASSKEY_NOT_VERIFIED: notAdded(
    'The passkey could not be checked, so it was not added.'
  ),
  CREDENTIAL_IN_USE: notAdded(
    'That passkey is already in use, so it was not added.'
  ),
  ACCOUNTS_PAUSED: notAdded(
    'New passkeys are paused for now, so it was not added.'
  ),
  PASSKEY_NETWORK_FULL: notAdded(
    'No new passkey can be added from this network right now, so it was not added.'
  ),
  WALLET_NOT_VERIFIED: notAdded(
    'This account has a linked wallet that is not verified, so no passkey was added.'
  ),
  PASSKEY_EXISTS: ADD_WORDS.hasPasskey,
  /** Not a refusal: the answer reached the server before. */
  CHALLENGE_USED: ADD_WORDS.unresolved,
  PASSKEY_FAILED: ADD_WORDS.unresolved,
} as const

/** Asked again for the password, to send the same answer once more. */
const AGAIN = {
  PASSWORD_NOT_ACCEPTED:
    'Your password was not accepted. Confirm it again to finish adding your passkey.',
  SIGN_IN_AGAIN: 'Confirm your password again to finish adding your passkey.',
} as const

/** On this page, before or around the system sheet. */
const PAGE = {
  [PAGE_RETIRED]: PAGE_RETIRED_WORDS,
  [SESSION_CHANGED]: 'Your sign-in changed. Start again.',
  [ADD_CANCELLED]: 'No passkey was added to your account. You can try again.',
  /** The sheet failed in a way that can come after the device saved a
   * passkey; nothing was sent. */
  [ADD_DEVICE_UNSURE]:
    'Your device or password manager may have saved a passkey. Nothing was sent to your account, so you can try again.',
  [ADD_UNSUPPORTED]: 'This browser cannot save a passkey.',
  [ADD_OFFLINE]:
    'We could not reach Quilltip. Check your connection and try again.',
} as const

export type BeginCode = keyof typeof BEGIN
export type ConfirmCode = keyof typeof CONFIRM
export type FinishCode = keyof typeof FINISH
export type AgainCode = keyof typeof AGAIN
export type PageCode = keyof typeof PAGE

/** Every code the add module passes on. Any other is `PASSKEY_FAILED`. */
export type AddCode = BeginCode | ConfirmCode | FinishCode | PageCode

export const ADD_CODES: ReadonlySet<string> = new Set<string>([
  ...Object.keys(BEGIN),
  ...Object.keys(CONFIRM),
  ...Object.keys(FINISH),
  ...Object.keys(PAGE),
])

/** Only listed codes leave the module. */
export const allowedCode = (code: string | null | undefined): AddCode =>
  code && ADD_CODES.has(code) ? (code as AddCode) : 'PASSKEY_FAILED'

const lineIn = (table: Record<string, string>, code: string) =>
  Object.prototype.hasOwnProperty.call(table, code) ? table[code] : undefined

/**
 * The line for a code, by where it was answered. A page code (retired,
 * changed sign-in, a closed sheet) says the same everywhere.
 */
export function addLine(
  at: 'begin' | 'confirm' | 'finish' | 'again',
  code: string
): string {
  const page = lineIn(PAGE, code)
  if (page) return page
  const table =
    at === 'begin'
      ? BEGIN
      : at === 'confirm'
        ? CONFIRM
        : at === 'again'
          ? AGAIN
          : FINISH
  return (
    lineIn(table, code) ??
    (at === 'finish'
      ? FINISH.PASSKEY_FAILED
      : at === 'confirm'
        ? CONFIRM.NOT_CONFIRMED
        : BEGIN.PASSKEY_FAILED)
  )
}

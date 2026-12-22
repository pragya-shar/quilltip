import { EMAIL_MAX_LENGTH } from '@/convex/lib/email'
import { PROFILE_NAME_MAX_LENGTH } from '@/lib/profile/profileRules'

/**
 * A failed sign-in or sign-up, said plainly: which field it is about (so
 * focus goes there) and one sentence. Raw server text is never shown, and
 * never read: a production deployment replaces a plain error's text with a
 * generic one, so the server answers with codes (convex/auth.ts) and only
 * the code decides the message.
 */
export type AuthMode = 'sign-in' | 'create'

export type AuthFailure = {
  field: 'email' | 'password' | null
  message: string
  /**
   * `email-in-use` when creating an account met an email that already has
   * one; a passkey failure's code otherwise (`passkeySignInFailure`).
   */
  code?: 'email-in-use' | (string & {})
}

/**
 * A lost reply cannot establish whether the operation completed.
 */
export const AUTH_MESSAGES = {
  network:
    'We could not reach Quilltip, so you are not signed in and nothing was sent. Check your connection and try again.',
  unconfirmed:
    'We couldn’t confirm whether you signed in. Check your connection, then reload to see your account.',
  networkCreate:
    'We couldn’t confirm whether your account was created. Reload, then create it again with the same email and password. If it was made, you’ll be signed in.',
  wrongPassword:
    'Check your email and password. After several wrong tries, wait a few minutes before trying again.',
  emailInUse:
    'We could not create an account with this email. If it is yours, sign in or reset your password.',
  tooManyCreate:
    'Too many tries with this email. If it is yours, sign in or reset your password.',
  weakPassword: 'Use at least 8 characters.',
  invalidEmail:
    'No account was made. Enter one email address, with no spaces, commas or angle brackets.',
  emailTooLong: `Use an email address of up to ${EMAIL_MAX_LENGTH} characters.`,
  nameTooLong: `Use a display name of up to ${PROFILE_NAME_MAX_LENGTH} characters.`,
  alreadySignedIn:
    'You are already signed in, so no new account was made. Load the page again to go on.',
  accountExists:
    'You already have an account with this email. Enter its password to sign in.',
  generic:
    'That did not work, so you are not signed in and nothing was sent. Try again in a moment.',
  genericCreate:
    'That did not work, so no account was made and nothing was sent. Try again in a moment.',
} as const

/** The server's code: a `ConvexError` carries it as its data. */
function codeOf(error: unknown): string | null {
  if (
    typeof error === 'object' &&
    error !== null &&
    'data' in error &&
    typeof (error as { data: unknown }).data === 'string'
  )
    return (error as { data: string }).data
  return null
}

/** Whether the failure is the connection's, as the browser reports it. */
export function isNetwork(error: unknown): boolean {
  if (error instanceof TypeError) return true
  const text = error instanceof Error ? error.message.toLowerCase() : ''
  return /failed to fetch|networkerror|network request failed|load failed|connection lost|websocket/.test(
    text
  )
}

export function authFailure(
  error: unknown,
  mode: AuthMode,
  online = true
): AuthFailure {
  const code = codeOf(error)
  // A code proves the server answered, so it decides the message, whatever
  // the browser says of its connection.
  if (!code && (!online || isNetwork(error)))
    return {
      field: null,
      message:
        mode === 'create'
          ? AUTH_MESSAGES.networkCreate
          : AUTH_MESSAGES.unconfirmed,
      code: 'lost-reply',
    }
  if (mode === 'create') {
    if (code === 'EMAIL_IN_USE')
      return {
        field: 'email',
        message: AUTH_MESSAGES.emailInUse,
        code: 'email-in-use',
      }
    // Only an email in use is counted, so a spent count also means the
    // email has an account: the form treats both the same way.
    if (code === 'SIGN_UP_RATE_LIMITED')
      return {
        field: 'email',
        message: AUTH_MESSAGES.tooManyCreate,
        code: 'email-in-use',
      }
    if (code === 'INVALID_PASSWORD')
      return { field: 'password', message: AUTH_MESSAGES.weakPassword }
    if (code === 'INVALID_EMAIL')
      return { field: 'email', message: AUTH_MESSAGES.invalidEmail }
    if (code === 'SIGN_UP_EMAIL_TOO_LONG')
      return { field: 'email', message: AUTH_MESSAGES.emailTooLong }
    if (code === 'SIGN_UP_NAME_TOO_LONG')
      return { field: null, message: AUTH_MESSAGES.nameTooLong }
    // A session reached the server first (another tab signed in).
    if (code === 'ALREADY_SIGNED_IN')
      return { field: null, message: AUTH_MESSAGES.alreadySignedIn }
    return { field: null, message: AUTH_MESSAGES.genericCreate }
  }
  // Older backends can still return a separate limit code.
  if (code === 'INVALID_CREDENTIALS' || code === 'TOO_MANY_ATTEMPTS')
    return { field: 'password', message: AUTH_MESSAGES.wrongPassword }
  return { field: null, message: AUTH_MESSAGES.generic }
}

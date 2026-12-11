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
 * Every failure says plainly what did not happen: a sign-in sent nothing,
 * and a failed sign-up made no account and sent nothing.
 */
export const AUTH_MESSAGES = {
  network:
    'We could not reach Quilltip, so you are not signed in and nothing was sent. Check your connection and try again.',
  networkCreate:
    'We could not reach Quilltip, so no account was made and nothing was sent. Check your connection and try again.',
  wrongPassword: 'That email and password do not match.',
  emailInUse:
    'We could not create an account with this email. If it is yours, sign in or reset your password.',
  tooManyCreate:
    'Too many tries with this email. If it is yours, sign in or reset your password.',
  weakPassword: 'Use at least 8 characters.',
  invalidEmail:
    'No account was made. Enter one email address, with no spaces, commas or angle brackets.',
  accountExists:
    'You already have an account with this email. Enter its password to sign in.',
  tooMany:
    'Too many tries, so you are not signed in and nothing was sent. Try again in an hour, or reset your password.',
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
function isNetwork(error: unknown): boolean {
  if (error instanceof TypeError) return true
  const text = error instanceof Error ? error.message.toLowerCase() : ''
  return /failed to fetch|networkerror|network request failed|load failed|connection lost|websocket/.test(
    text
  )
}

/** A sign-in over a held session that stopped before signing in
 * (lib/auth/signOutFirst.ts), by what is true afterwards. */
export const SWITCH_STOPPED = {
  signedIn:
    'Nothing changed: you are still signed in to the account that was here. Try again.',
  signedOut:
    'You are signed out here, and no other account was signed in. Try again.',
} as const
/** Added to a failure that came after the earlier session had ended. */
export const NOW_SIGNED_OUT = 'You are signed out here.'

/** What `error` from a sign-in says, and what is true after it. */
export function authFailure(
  error: unknown,
  mode: AuthMode,
  online = true
): AuthFailure {
  const stopped = error as { name?: string; stillSignedIn?: boolean } | null
  if (stopped?.name === 'SignOutUnfinished')
    return {
      field: null,
      message: stopped.stillSignedIn
        ? SWITCH_STOPPED.signedIn
        : SWITCH_STOPPED.signedOut,
    }
  const failure = failureOf(error, mode, online)
  return (error as { signedOutFirst?: boolean } | null)?.signedOutFirst
    ? { ...failure, message: `${failure.message} ${NOW_SIGNED_OUT}` }
    : failure
}

function failureOf(
  error: unknown,
  mode: AuthMode,
  online: boolean
): AuthFailure {
  const code = codeOf(error)
  if (!online || (!code && isNetwork(error)))
    return {
      field: null,
      message:
        mode === 'create' ? AUTH_MESSAGES.networkCreate : AUTH_MESSAGES.network,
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
    return { field: null, message: AUTH_MESSAGES.genericCreate }
  }
  // Signing in: one code for an unknown email and a wrong password.
  if (code === 'INVALID_CREDENTIALS')
    return { field: 'password', message: AUTH_MESSAGES.wrongPassword }
  if (code === 'TOO_MANY_ATTEMPTS')
    return { field: null, message: AUTH_MESSAGES.tooMany }
  return { field: null, message: AUTH_MESSAGES.generic }
}

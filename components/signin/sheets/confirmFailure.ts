/**
 * What the confirm sheet says when confirming fails. The person stays
 * signed in, so nothing here says otherwise. Codes only, as the server
 * sends them (convex/confirm.ts). A network failure does not say "Nothing
 * changed": the server may have confirmed before the reply was lost.
 */
export const CONFIRM_MESSAGES = {
  wrongPassword: 'That password does not match.',
  tooMany:
    'Too many tries. Wait a few minutes, then try again. Nothing changed.',
  network: 'We could not reach Quilltip. Check your connection and try again.',
  generic: 'That did not work. Try again in a moment.',
  signedOut: 'You are signed out. Nothing changed.',
  noPassword: 'This account has no password to confirm with. Nothing changed.',
} as const

export type ConfirmFailure = {
  field: 'password' | null
  message: string
}

function codeOf(error: unknown): string | null {
  return typeof error === 'object' &&
    error !== null &&
    'data' in error &&
    typeof (error as { data: unknown }).data === 'string'
    ? (error as { data: string }).data
    : null
}

export function confirmFailure(error: unknown, online = true): ConfirmFailure {
  const code = codeOf(error)
  if (code === 'INVALID_CREDENTIALS')
    return { field: 'password', message: CONFIRM_MESSAGES.wrongPassword }
  if (code === 'TOO_MANY_ATTEMPTS')
    return { field: null, message: CONFIRM_MESSAGES.tooMany }
  if (code === 'NOT_SIGNED_IN')
    return { field: null, message: CONFIRM_MESSAGES.signedOut }
  if (code === 'NO_PASSWORD')
    return { field: null, message: CONFIRM_MESSAGES.noPassword }
  const text = error instanceof Error ? error.message.toLowerCase() : ''
  // Any code proves the server answered: only a failure without one can be
  // the connection's.
  if (
    !code &&
    (!online ||
      error instanceof TypeError ||
      /failed to fetch|networkerror|network request failed|load failed|connection lost|websocket/.test(
        text
      ))
  )
    return { field: null, message: CONFIRM_MESSAGES.network }
  return { field: null, message: CONFIRM_MESSAGES.generic }
}

/**
 * What the confirm sheet says when confirming fails. The person stays
 * signed in, so nothing here says otherwise; every failure says nothing
 * changed. Codes only, as the server sends them (convex/auth.ts).
 */
export const CONFIRM_MESSAGES = {
  wrongPassword: 'That password does not match.',
  tooMany: 'Too many tries. Wait an hour, then try again. Nothing changed.',
  network:
    'We could not reach Quilltip. Check your connection and try again. Nothing changed.',
  generic: 'That did not work. Try again in a moment. Nothing changed.',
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
  const text = error instanceof Error ? error.message.toLowerCase() : ''
  if (
    !online ||
    (!code &&
      (error instanceof TypeError ||
        /failed to fetch|networkerror|network request failed|load failed|connection lost|websocket/.test(
          text
        )))
  )
    return { field: null, message: CONFIRM_MESSAGES.network }
  return { field: null, message: CONFIRM_MESSAGES.generic }
}

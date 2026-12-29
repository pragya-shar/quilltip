import { AUTH_MESSAGES, type AuthFailure } from '@/lib/auth/authErrors'
import {
  supersededMessage,
  type SupersededSurface,
} from '@/lib/auth/supersededCopy'
import type { PasskeyFailure } from './ceremony'

/**
 * The failure to show for a passkey sign-in, in the form's own words: each
 * says what did not happen. Null when there is nothing to say (the person
 * closed the system sheet: they know).
 */
export function passkeySignInFailure(
  failure: PasskeyFailure,
  surface: SupersededSurface = 'plain'
): AuthFailure | null {
  const fail = (code: string, message: string): AuthFailure => ({
    field: null,
    message,
    code,
  })
  switch (failure.kind) {
    case 'cancelled':
    // Only a creating run that its caller stopped ends so: never here.
    case 'stopped':
      return null
    case 'superseded':
      return fail(
        'SUPERSEDED_SIGN_IN',
        supersededMessage(surface, failure.reason, failure.created)
      )
    case 'unsupported':
      return fail(
        'PASSKEY_UNSUPPORTED',
        'This browser cannot use passkeys, so you are not signed in. Use your email, or open Quilltip in Safari or Chrome.'
      )
    case 'offline':
    // Only creating a passkey ends 'unknown'; a sign-in that lost its
    // answer is told as a network failure.
    case 'unknown':
      return fail('PASSKEY_OFFLINE', AUTH_MESSAGES.network)
    case 'refused':
      switch (failure.code) {
        case 'PASSKEY_NOT_RECOGNIZED':
          return fail(
            failure.code,
            'That passkey is not recognized, so you are not signed in and nothing was sent. Try another one, or use your email.'
          )
        case 'CHALLENGE_EXPIRED':
        case 'CHALLENGE_USED':
        case 'CHALLENGE_NOT_FOUND':
          return fail(
            failure.code,
            'That took too long, so you are not signed in and nothing was sent. Try again.'
          )
        case 'RATE_LIMITED':
          return fail(
            failure.code,
            'Too many tries, so you are not signed in and nothing was sent. Wait a minute, then try again.'
          )
        case 'PASSKEY_UNAVAILABLE':
        case 'ORIGIN_NOT_ALLOWED':
          return fail(
            failure.code,
            'Passkeys are not available on this page, so you are not signed in. Use your email.'
          )
        default:
          return fail('PASSKEY_FAILED', AUTH_MESSAGES.generic)
      }
  }
}

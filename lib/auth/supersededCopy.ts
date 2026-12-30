/**
 * Single source of truth for superseded sign-in and sign-up copy across every
 * surface (plain /signin, FirstTip / line tip, Publish, Follow, Keep).
 *
 * Built strictly from four beginnings (sign-in vs created account × another
 * account vs signed out) plus one surface-specific ending. "Your account was
 * created" is used ONLY when the server actually created a new account.
 */
import type { SupersededReason } from './moved'

export type SupersededSurface = 'plain' | 'tip' | 'publish' | 'follow' | 'keep'

/** Shown on an open /signin tab once this browser is signed in (whether the
 * same person or someone else signed in from another tab). */
export const BROWSER_SIGNED_IN_NOW = 'This browser is signed in now.'

/** Shown when an in-flight sign-in is dropped because another account signed in. */
export const ANOTHER_ACCOUNT_NOW =
  'This browser is signed in to another account now.'

/** One-shot sessionStorage key carrying a typed email across "Sign out first"
 * on /signin (password is never kept). */
export const SIGNIN_KEEP_EMAIL_KEY = 'quilltip:signin-keep-email'

export function supersededBeginning(
  reason: SupersededReason,
  created: boolean
): string {
  if (created) {
    return reason === 'signed-out'
      ? 'Your account was created, but this browser was signed out.'
      : 'Your account was created, but this browser is signed in to another account now.'
  }
  return reason === 'signed-out'
    ? 'This browser was signed out before your sign-in finished.'
    : ANOTHER_ACCOUNT_NOW
}

export function supersededEnding(
  surface: SupersededSurface,
  reason: SupersededReason,
  created: boolean
): string | null {
  switch (surface) {
    case 'plain':
      if (reason === 'another-account') return null
      return created ? 'Sign in to use it.' : 'Try again.'
    case 'tip':
      return 'Nothing was sent.'
    case 'publish':
      return 'Nothing was published, and your words stay on this device.'
    case 'follow':
      return 'The follow was not added.'
    case 'keep':
      return 'The line was not kept.'
  }
}

export function supersededMessage(
  surface: SupersededSurface,
  reason: SupersededReason,
  created: boolean
): string {
  const start = supersededBeginning(reason, created)
  const end = supersededEnding(surface, reason, created)
  return end ? `${start} ${end}` : start
}

export function surfaceForIntentKind(
  kind: string | null | undefined
): SupersededSurface {
  switch (kind) {
    case 'tip':
      return 'tip'
    case 'publish':
      return 'publish'
    case 'follow':
      return 'follow'
    case 'keep':
      return 'keep'
    default:
      return 'plain'
  }
}

export function keepSignInEmail(
  email: string,
  tab?: Pick<Storage, 'setItem' | 'removeItem'> | null
): void {
  try {
    const store =
      tab === undefined
        ? typeof window === 'undefined'
          ? null
          : window.sessionStorage
        : tab
    if (!store) return
    const trimmed = email.trim()
    if (trimmed) store.setItem(SIGNIN_KEEP_EMAIL_KEY, trimmed)
    else store.removeItem(SIGNIN_KEEP_EMAIL_KEY)
  } catch {
    // Storage blocked: proceed without keeping the email.
  }
}

export function takeKeptSignInEmail(
  tab?: Pick<Storage, 'getItem' | 'removeItem'> | null
): string {
  try {
    const store =
      tab === undefined
        ? typeof window === 'undefined'
          ? null
          : window.sessionStorage
        : tab
    if (!store) return ''
    const value = store.getItem(SIGNIN_KEEP_EMAIL_KEY) ?? ''
    store.removeItem(SIGNIN_KEEP_EMAIL_KEY)
    return value
  } catch {
    return ''
  }
}

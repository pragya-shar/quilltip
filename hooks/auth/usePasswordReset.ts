'use client'

import { useCallback, useRef, useState } from 'react'
import { useAuthActions } from '@convex-dev/auth/react'
import {
  forgetResetEmail,
  rememberResetEmail,
  resetRequestErrorCopy,
  resetVerifyErrorCopy,
} from '@/lib/auth/passwordReset'
import {
  AUTH_MESSAGES,
  NOW_SIGNED_OUT,
  SWITCH_STOPPED,
} from '@/lib/auth/authErrors'
import { signedOutFirst } from '@/lib/auth/signOutFirst'
import { useSignInAfterSignOut } from './useSignInAfterSignOut'

export type ResetFailure = {
  field: 'email' | 'code' | 'password' | null
  message: string
}

/** The server's error code (`ConvexError` data), or null. */
function codeOf(error: unknown): string | null {
  if (typeof error === 'object' && error !== null && 'data' in error) {
    const data = (error as { data: unknown }).data
    return typeof data === 'string' ? data : null
  }
  return null
}

const isNetwork = (error: unknown) =>
  error instanceof TypeError ||
  (typeof navigator !== 'undefined' && !navigator.onLine)

/** A failure, said with what is true after it: a sign-in over a held
 * session that stopped first, or one that failed after the earlier session
 * had ended here (lib/auth/signOutFirst.ts). */
function withSession(
  error: unknown,
  failure: () => ResetFailure
): ResetFailure {
  const stopped = error as { name?: string; stillSignedIn?: boolean } | null
  if (stopped?.name === 'SignOutUnfinished')
    return {
      field: null,
      message: stopped.stillSignedIn
        ? SWITCH_STOPPED.signedIn
        : SWITCH_STOPPED.signedOut,
    }
  const said = failure()
  return signedOutFirst(error)
    ? { ...said, message: `${said.message} ${NOW_SIGNED_OUT}` }
    : said
}

/**
 * Resetting a password with an emailed code: ask for a code, then set a new
 * password with it. The reset also signs this browser in; it signs out
 * again, so the journey ends with signing in with the new password, as on
 * every other device. One request at a time.
 */
export function usePasswordReset() {
  const { signOut } = useAuthActions()
  // Both steps go through Convex Auth's sign-in, which replaces the session
  // stored here: a session still held here ends first, by an explicit
  // sign-out (lib/auth/signOutFirst.ts). Asking for a code signs no one in.
  const signIn = useSignInAfterSignOut()
  const [pending, setPending] = useState(false)
  const running = useRef(false)

  const once = useCallback(
    async <T>(work: () => Promise<T>): Promise<T | null> => {
      if (running.current) return null
      running.current = true
      setPending(true)
      try {
        return await work()
      } finally {
        running.current = false
        setPending(false)
      }
    },
    []
  )

  const requestCode = useCallback(
    (email: string) =>
      once(async (): Promise<ResetFailure | 'sent' | 'sent-signed-out'> => {
        const held = signIn.held()
        try {
          await signIn('password', { email: email.trim(), flow: 'reset' })
          rememberResetEmail(email)
          return held ? 'sent-signed-out' : 'sent'
        } catch (error) {
          return withSession(error, () =>
            isNetwork(error)
              ? { field: null, message: AUTH_MESSAGES.network }
              : { field: null, message: resetRequestErrorCopy(codeOf(error)) }
          )
        }
      }),
    [once, signIn]
  )

  const setNewPassword = useCallback(
    (details: { email: string; code: string; password: string }) =>
      once(async (): Promise<ResetFailure | 'done'> => {
        try {
          await signIn('password', {
            email: details.email.trim(),
            code: details.code,
            newPassword: details.password,
            flow: 'reset-verification',
          })
        } catch (error) {
          return withSession(error, () => {
            if (isNetwork(error))
              return { field: null, message: AUTH_MESSAGES.network }
            const code = codeOf(error)
            const message = resetVerifyErrorCopy(code)
            if (code === 'PASSWORD_RESET_INVALID_CODE')
              return { field: 'code', message }
            if (code === 'INVALID_PASSWORD')
              return { field: 'password', message: AUTH_MESSAGES.weakPassword }
            return { field: null, message }
          })
        }
        await signOut().catch(() => undefined)
        forgetResetEmail()
        return 'done'
      }),
    [once, signIn, signOut]
  )

  return { requestCode, setNewPassword, pending }
}

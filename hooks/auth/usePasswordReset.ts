'use client'

import { useCallback, useRef, useState } from 'react'
import { useAuthActions } from '@convex-dev/auth/react'
import { SIGN_OUT_SERVER_LIMIT_MS } from '@/shell/signOut/serverLimit'
import { isMoved, useSignIn } from './useSignIn'
import {
  forgetResetEmail,
  rememberResetEmail,
  resetRequestErrorCopy,
  resetVerifyErrorCopy,
} from '@/lib/auth/passwordReset'
import {
  AUTH_MESSAGES,
  isNetwork as connectionLost,
} from '@/lib/auth/authErrors'

export type ResetFailure = {
  uncertain?: boolean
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

/** A failure without a code from the server: the connection's. A code
 * proves the server answered, so it decides, whatever the browser says of
 * its connection. */
const isNetwork = (error: unknown) =>
  !codeOf(error) &&
  (connectionLost(error) ||
    (typeof navigator !== 'undefined' && !navigator.onLine))

/**
 * Resetting a password with an emailed code: ask for a code, then set a new
 * password with it. The reset also signs this browser in; it signs out
 * again, waiting for the server no longer than any sign-out does, so the
 * journey ends with signing in with the new password, as on every other
 * device, from a full load of the sign-in page (components/signin/
 * ResetPassword.tsx). A reset that lands on another account than the
 * page's retires the page first (lib/auth/accountMove.ts). One request at
 * a time.
 */
export function usePasswordReset() {
  const signIn = useSignIn()
  const { signOut } = useAuthActions()
  const [pending, setPending] = useState(false)
  const [saving, setSaving] = useState(false)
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
      once(async (): Promise<ResetFailure | 'sent'> => {
        try {
          await signIn('password', { email: email.trim(), flow: 'reset' })
        } catch (error) {
          // Older backends can still send this code during a rollout.
          if (codeOf(error) !== 'PASSWORD_RESET_RATE_LIMITED') {
            if (isNetwork(error))
              return {
                field: null,
                message:
                  'We couldn’t confirm whether a code was sent. Check your email before you ask for another.',
              }
            return {
              field: null,
              message: resetRequestErrorCopy(codeOf(error)),
            }
          }
        }
        rememberResetEmail(email)
        return 'sent'
      }),
    [once, signIn]
  )

  const setNewPassword = useCallback(
    (details: { email: string; code: string; password: string }) =>
      once(async (): Promise<ResetFailure | 'done'> => {
        setSaving(true)
        try {
          await signIn('password', {
            email: details.email.trim(),
            code: details.code,
            newPassword: details.password,
            flow: 'reset-verification',
          })
        } catch (error) {
          if (!isMoved(error)) {
            if (isNetwork(error))
              return {
                field: null,
                uncertain: true,
                message:
                  'We couldn’t confirm whether your password changed. Check your connection, then try signing in with your new password.',
              }
            return verifyFailure(codeOf(error))
          }
        } finally {
          setSaving(false)
        }
        await import('@/shell/signOut/session').then(
          (m) => {
            try {
              m.recordSignOutTurn(window.localStorage)
            } catch {
              // Storage unavailable.
            }
          },
          () => {}
        )
        let timer: ReturnType<typeof setTimeout> | undefined
        await Promise.race([
          signOut().catch(() => undefined),
          new Promise((done) => {
            timer = setTimeout(done, SIGN_OUT_SERVER_LIMIT_MS)
          }),
        ])
        clearTimeout(timer)
        // Retire the page's client alongside signOut so no client-side return
        // to /signin reuses a bound client (lib/auth/accountMove.ts).
        await import('@/shell/signOut/session').then((m) => m.signedOut())
        forgetResetEmail()
        return 'done'
      }),
    [once, signIn, signOut]
  )

  return { requestCode, setNewPassword, pending, saving }
}

/** What a refused code or password says, and where. */
function verifyFailure(code: string | null): ResetFailure {
  const message = resetVerifyErrorCopy(code)
  if (code === 'PASSWORD_RESET_INVALID_CODE') return { field: 'code', message }
  if (code === 'INVALID_PASSWORD')
    return { field: 'password', message: AUTH_MESSAGES.weakPassword }
  return { field: null, message }
}

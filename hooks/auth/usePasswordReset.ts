'use client'

import { useCallback, useRef, useState } from 'react'
import { useAuthActions } from '@convex-dev/auth/react'
import { useConvex } from 'convex/react'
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
  const convex = useConvex() as { url?: string }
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
        const clientUrl =
          typeof convex.url === 'string' && convex.url ? convex.url : null
        let moved = false
        let move: typeof import('@/lib/auth/accountMove') | null = null
        let priorSession: string | null = null
        try {
          move = await import('@/lib/auth/accountMove')
          priorSession = clientUrl
            ? move.storedSubject({ url: clientUrl })
            : null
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
          moved = true
        } finally {
          setSaving(false)
        }
        // The code that clears the reading places loads only where somebody was
        // signed in. Every wait here keeps the page signed in for longer, and
        // `SignOutWatch` clears them too once it has seen that.
        const [session, atPress, reading] = await Promise.all([
          import('@/shell/signOut/session'),
          priorSession === null ? null : import('@/shell/signOut/clearAtPress'),
          priorSession === null ? null : import('@/hooks/read/clearReading'),
        ])
        const resetSession = session.takeResetSession()
        const activeUrl = clientUrl ?? resetSession?.url ?? null
        const currentStored =
          move && activeUrl ? move.storedSubject({ url: activeUrl }) : null
        const sameDeployment =
          resetSession !== null &&
          activeUrl !== null &&
          resetSession.url === activeUrl
        // Only where somebody was signed in: for a reset that began signed out
        // this form clears nothing itself.
        const endsOwnSession =
          priorSession !== null &&
          sameDeployment &&
          currentStored !== null &&
          (currentStored === resetSession.subject ||
            (currentStored === priorSession &&
              priorSession.split('|')[0] ===
                resetSession.subject.split('|')[0]))
        try {
          session.recordSignOutTurn(window.localStorage)
        } catch {
          // Storage unavailable.
        }
        if (endsOwnSession) {
          try {
            atPress?.clearBrowserReadingAtSignOut(window.localStorage)
          } catch {
            // Storage unavailable.
          }
        }
        // End the reset's own session over plain HTTP too so it never stays
        // alive on the server when `retire(gate)` already closed the socket
        // (`moved`) or before a same-account socket re-authenticates.
        const dropOnServer = resetSession
          ? session
              .endDroppedSession(resetSession.url, resetSession.jwt)
              .catch(() => false)
          : Promise.resolve(false)
        let timer: ReturnType<typeof setTimeout> | undefined
        const signOutLimitMs =
          moved && resetSession ? 300 : SIGN_OUT_SERVER_LIMIT_MS
        await Promise.all([
          dropOnServer,
          Promise.race([
            signOut().catch(() => undefined),
            new Promise((done) => {
              timer = setTimeout(done, signOutLimitMs)
            }),
          ]),
        ])
        clearTimeout(timer)
        // Verify the reset's own session was erased under Convex Auth's
        // refresh lock (never touching a different session stored elsewhere).
        if (resetSession) {
          try {
            await session.eraseUnderRefreshLock(
              window.localStorage,
              undefined,
              undefined,
              resetSession.subject
            )
          } catch {
            // Storage unavailable.
          }
        }
        // Retire the page's client alongside signOut so no client-side return
        // to /signin reuses a bound client (lib/auth/accountMove.ts).
        session.signedOut()
        // The sign-in is gone and has made room: say so to the other tabs where
        // the clear above found none. Not where a newer sign-in is stored: the
        // places are its reader's by now. After the retirement, which removes
        // the sign-in from before the reset where no server answered.
        if (
          endsOwnSession &&
          move &&
          activeUrl &&
          move.storedSubject({ url: activeUrl }) === null
        )
          reading?.finishSignOutClear()
        forgetResetEmail()
        return 'done'
      }),
    [convex, once, signIn, signOut]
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

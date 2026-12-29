'use client'

import { useCallback, useRef, useState } from 'react'
import {
  FreshSignInRequired,
  SignInStorageUnavailable,
  isSuperseded,
} from '@/lib/auth/moved'
import { SIGN_IN_STORAGE_UNAVAILABLE } from '@/lib/auth/storageProbe'
import { isMoved, useSignIn } from './useSignIn'
import {
  authFailure,
  type AuthFailure,
  type AuthMode,
} from '@/lib/auth/authErrors'
import { signInSession } from '@/lib/auth/session'

export type PasswordDetails = { email: string; password: string }

export type PasswordAuthResult =
  | { ok: true; account: string | null }
  | { ok: false; failure: AuthFailure }

/**
 * Signs in or creates an account with an email and a password. A second
 * submit while one is running is ignored. On success the session holds
 * "confirming" until the backend answers the new token. Creating an
 * account asks for nothing else and sends no money.
 */
export function usePasswordAuth() {
  const signIn = useSignIn()
  const [pending, setPending] = useState(false)
  const running = useRef(false)
  const submit = useCallback(
    async (
      mode: AuthMode,
      details: PasswordDetails
    ): Promise<PasswordAuthResult | null> => {
      if (running.current) return null
      running.current = true
      setPending(true)
      try {
        const res = await signIn('password', {
          email: details.email.trim(),
          password: details.password,
          flow: mode === 'create' ? 'signUp' : 'signIn',
        })
        signInSession.markSignedIn()
        return { ok: true, account: res.signedInAccount ?? null }
      } catch (error) {
        if (error instanceof SignInStorageUnavailable)
          return {
            ok: false,
            failure: {
              field: null,
              code: 'STORAGE_UNAVAILABLE',
              message: SIGN_IN_STORAGE_UNAVAILABLE,
            },
          }
        if (error instanceof FreshSignInRequired)
          return {
            ok: false,
            failure: {
              field: null,
              code: 'fresh-sign-in',
              message: error.storageUnreadable
                ? 'Quilltip can’t read this browser’s storage, which signing in needs. Your password was not sent. Allow site storage for Quilltip, then load sign-in again.'
                : 'This page is out of date. Your password was not sent.',
            },
          }
        if (isSuperseded(error))
          return {
            ok: false,
            failure: {
              field: null,
              code: 'SUPERSEDED_SIGN_IN',
              message:
                error.reason === 'signed-out'
                  ? error.created
                    ? 'Your account was created, but this browser was signed out. Sign in to use it.'
                    : 'This browser was signed out before your sign-in finished. Try again.'
                  : error.created
                    ? 'Your account was created, but this browser is signed in to another account now.'
                    : 'This browser is signed in to another account now.',
            },
          }
        // The page loads afresh instead: nothing goes on here.
        if (isMoved(error)) return null
        return {
          ok: false,
          failure: authFailure(
            error,
            mode,
            typeof navigator === 'undefined' ? true : navigator.onLine
          ),
        }
      } finally {
        running.current = false
        setPending(false)
      }
    },
    [signIn]
  )
  return { submit, pending }
}

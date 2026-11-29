'use client'

import '../signin.css'
import { useRef, useState, type FormEvent } from 'react'
import { useQuery } from 'convex/react'
import { useAuthActions } from '@convex-dev/auth/react'
import { api } from '@/convex/_generated/api'
import { Button } from '@/system/components/Button'
import { Notice } from '@/system/components/Notice'
import { TextField } from '@/system/components/TextField'
import type { SheetBodyProps } from '@/shell/sheets/types'
import { markConfirmed } from '@/shell/confirmYou'
import { SignOutControl } from '@/shell/signOut/SignOutControl'
import { confirmFailure } from './confirmFailure'

/**
 * "Confirm it's you" (shell/confirmYou.ts): the signed-in email, shown as
 * fixed text, and its password. Confirming signs in to the same account
 * again: Convex Auth makes a new session and ends the one held, so a change
 * that needs a fresh session can go ahead. Nothing else changes and nothing
 * is saved; the screen under the sheet waits for the person's own press.
 * Closing the sheet any other way changes nothing.
 */
export default function ConfirmYouBody({ close }: SheetBodyProps<unknown>) {
  const { signIn, signOut } = useAuthActions()
  const user = useQuery(api.users.getCurrentUser, {})
  const email = typeof user?.email === 'string' ? user.email.trim() : ''
  const password = useRef<HTMLInputElement>(null)
  const running = useRef(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault()
    if (running.current || !email) return
    const secret = password.current?.value ?? ''
    if (!secret) {
      setError('Enter your password.')
      password.current?.focus()
      return
    }
    running.current = true
    setPending(true)
    setError(null)
    setNotice(null)
    try {
      await signIn('password', { email, password: secret, flow: 'signIn' })
      markConfirmed()
      close()
    } catch (caught) {
      const failure = confirmFailure(
        caught,
        typeof navigator === 'undefined' ? true : navigator.onLine
      )
      if (failure.field === 'password') {
        setError(failure.message)
        password.current?.focus()
      } else setNotice(failure.message)
    } finally {
      running.current = false
      setPending(false)
    }
  }

  if (user === undefined)
    return <div className="qt-signin-sheet" aria-busy="true" />
  if (user === null || !email)
    return (
      <div className="qt-signin-sheet">
        <Notice tone="failure">
          This account has no password to confirm with. Nothing changed.
        </Notice>
      </div>
    )

  return (
    <div className="qt-signin-sheet">
      <form
        className="qt-signin__form"
        method="post"
        noValidate
        onSubmit={(event) => void onSubmit(event)}
        aria-busy={pending || undefined}
      >
        <p className="qt-signin-sheet__lead">
          Signed in as <strong className="qt-confirm__email">{email}</strong>
        </p>
        {/* For password managers: the account this password belongs to. */}
        <input
          type="email"
          name="email"
          autoComplete="username"
          value={email}
          readOnly
          hidden
        />
        <div className="qt-signin__keep" data-sheet-keep="">
          <TextField
            ref={password}
            id="confirm-you-password"
            label="Password"
            name="password"
            type="password"
            autoComplete="current-password"
            enterKeyHint="go"
            error={error ?? undefined}
            onChange={() => error && setError(null)}
          />
          {notice ? (
            <Notice tone="failure" live>
              {notice}
            </Notice>
          ) : null}
          <Button variant="primary" type="submit" block loading={pending}>
            Confirm
          </Button>
        </div>
      </form>
      <div className="qt-confirm__other">
        <span>Not you?</span>
        <SignOutControl
          variant="quiet"
          signOut={signOut}
          onSignedOut={() => window.location.assign('/')}
        />
      </div>
    </div>
  )
}

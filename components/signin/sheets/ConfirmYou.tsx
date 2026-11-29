'use client'

import '../signin.css'
import { useRef, useState, type FormEvent } from 'react'
import { useAction, useConvex, useQuery } from 'convex/react'
import { useAuthActions } from '@convex-dev/auth/react'
import { api } from '@/convex/_generated/api'
import { Button } from '@/system/components/Button'
import { Notice } from '@/system/components/Notice'
import { TextField } from '@/system/components/TextField'
import type { SheetBodyProps } from '@/shell/sheets/types'
import {
  beginConfirm,
  endConfirm,
  type ConfirmYouProps,
} from '@/shell/confirmYou'
import { SignOutControl } from '@/shell/signOut/SignOutControl'
import { CONFIRM_MESSAGES, confirmFailure } from './confirmFailure'

/**
 * "Confirm it's you" (shell/confirmYou.ts): the signed-in email, shown as
 * fixed text, and its password. Confirming asks the server to check the
 * password against the caller's own account (convex/confirm.ts, never by
 * the email shown) and mark the session held fresh; it counts as
 * confirmed only once the server then says the session is fresh. That
 * answer ends the call even if the sheet was closed meanwhile. Nothing else
 * changes and nothing is saved; the screen under the sheet waits for the
 * person's own press. Closing the sheet any other way changes nothing.
 */
export default function ConfirmYouBody({
  props,
  close,
}: SheetBodyProps<ConfirmYouProps | undefined>) {
  const call = props?.call ?? 0
  const { signOut } = useAuthActions()
  const user = useQuery(api.users.getCurrentUser, {})
  const confirmPassword = useAction(api.confirm.confirmPassword)
  const convex = useConvex()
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
    beginConfirm(call)
    let fresh = false
    let mine = false
    try {
      await confirmPassword({ password: secret })
      // The server's own answer for the token this client holds.
      fresh = await convex.query(api.confirm.sessionIsFresh, {})
      if (!fresh) setNotice(CONFIRM_MESSAGES.generic)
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
      mine = endConfirm(call, fresh)
    }
    if (fresh && mine) close()
  }

  if (user === undefined)
    return <div className="qt-signin-sheet" aria-busy="true" />
  if (user === null)
    return (
      <div className="qt-signin-sheet">
        <Notice tone="failure">{CONFIRM_MESSAGES.signedOut}</Notice>
      </div>
    )
  if (!email)
    return (
      <div className="qt-signin-sheet">
        <Notice tone="failure">{CONFIRM_MESSAGES.noPassword}</Notice>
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

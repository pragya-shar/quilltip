'use client'

import { useEffect, useRef, useState } from 'react'
import { Button } from '@/system/components/Button'
import { Notice } from '@/system/components/Notice'
import { focusDestination } from '@/system/inputModality'
import { usePasskeyAuth } from '@/hooks/auth/usePasskeyAuth'
import type { AuthMode } from '@/lib/auth/authErrors'
import type { PasskeyFailure } from '@/lib/passkey/ceremony'

/** One sentence for a failure, or null when there is nothing to say (the
 * person closed the system sheet: they know). */
export function passkeyMessage(failure: PasskeyFailure): string | null {
  switch (failure.kind) {
    case 'cancelled':
      return null
    case 'unsupported':
      return 'This browser cannot use passkeys. Open Quilltip in Safari or Chrome, or use your email.'
    case 'offline':
      return 'You are offline. Check your connection and try again.'
    case 'refused':
      switch (failure.code) {
        case 'PASSKEY_NOT_RECOGNIZED':
          return 'That passkey is not recognized here. Try another one, or use your email.'
        case 'CREDENTIAL_IN_USE':
          return 'That passkey already has an account. Sign in with it instead.'
        case 'CHALLENGE_EXPIRED':
        case 'CHALLENGE_USED':
        case 'CHALLENGE_NOT_FOUND':
          return 'That took too long. Try again.'
        case 'ACCOUNTS_PAUSED':
          return 'New accounts are paused for now. Try again later, or use your email.'
        case 'RATE_LIMITED':
          return 'Too many tries. Wait a minute, then try again.'
        case 'PASSKEY_UNAVAILABLE':
        case 'ORIGIN_NOT_ALLOWED':
          return 'Passkeys are not available on this page. Use your email.'
        default:
          return 'That did not work. Try again, or use your email.'
      }
  }
}

/**
 * The passkey way in, above the email form. Create: "Continue with a
 * passkey" makes the account with one system prompt. Sign in: "Sign in with
 * a passkey". It is always drawn (a browser with no passkeys is told so on
 * the press), so nothing moves when the page script arrives. On success it
 * calls `onSignedIn`, and the form's own wait for the backend takes over.
 */
export function PasskeyChoice({
  mode,
  onSignedIn,
  hidden,
}: {
  mode: AuthMode
  onSignedIn: () => void
  hidden?: boolean
}) {
  const { run, pending } = usePasskeyAuth(
    mode === 'create' ? 'register' : 'signIn'
  )
  const [message, setMessage] = useState<string | null>(null)
  const notice = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (message) focusDestination(notice.current)
  }, [message])
  useEffect(() => setMessage(null), [mode])

  const press = () => {
    // The system sheet opens inside this press: nothing is awaited first.
    const started = run()
    if (!started) return
    setMessage(null)
    void started.then((result) => {
      if (result.ok) onSignedIn()
      else setMessage(passkeyMessage(result.failure))
    })
  }

  return (
    <div className="qt-signin__passkey" hidden={hidden}>
      {message ? (
        <div ref={notice} tabIndex={-1} className="qt-signin__notice">
          <Notice tone="failure">{message}</Notice>
        </div>
      ) : null}
      <Button
        type="button"
        variant="primary"
        size="l"
        block
        loading={pending}
        onClick={press}
      >
        {mode === 'create'
          ? 'Continue with a passkey'
          : 'Sign in with a passkey'}
      </Button>
      {mode === 'create' ? (
        <p className="qt-signin__fine">
          Face ID, a fingerprint or your screen lock makes your account. If you
          lose every device with this passkey, we cannot recover your balance.
        </p>
      ) : null}
      <p className="qt-signin__divider">
        <span>
          {mode === 'create' ? 'Or use an email' : 'Or use your email'}
        </span>
      </p>
    </div>
  )
}

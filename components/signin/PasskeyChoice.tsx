'use client'

import { useEffect, useState } from 'react'
import { Button } from '@/system/components/Button'
import { usePasskeyAuth } from '@/hooks/auth/usePasskeyAuth'
import { usePasskeySupported } from '@/hooks/auth/usePasskeySupported'
import { AUTH_MESSAGES, type AuthFailure } from '@/lib/auth/authErrors'
import type { PasskeyFailure } from '@/lib/passkey/ceremony'
import { PASSKEY_HINT_MS, PASSKEY_LOOK } from '@/lib/passkey/promptWait'

/**
 * The failure to show for a passkey sign-in, in the form's own words: each
 * says what did not happen. Null when there is nothing to say (the person
 * closed the system sheet: they know).
 */
export function passkeySignInFailure(
  failure: PasskeyFailure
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

/**
 * "Sign in with a passkey", in sign-in mode only (a newcomer is offered a
 * passkey by the start sheet; the create form is for people who chose
 * email). Leading, it is the form's primary button above the email fields.
 * Otherwise (no passkeys can be made here, so a newcomer has none) it is a
 * quiet button under the form, for people who already have one. Nothing is
 * drawn where the browser has no passkeys. Success joins the form's own wait
 * for the backend; a failure goes to the form's one notice.
 */
export function PasskeyChoice({
  lead,
  onSignedIn,
  onFailure,
  hidden,
  blocked,
  clearNote,
  onPending,
}: {
  /** Above the email form as the primary button; else quiet, under it. */
  lead: boolean
  onSignedIn: () => void
  /** Called with null when a new try starts, to clear an earlier notice. */
  onFailure: (failure: AuthFailure | null) => void
  hidden?: boolean
  /** Another sign-in is on its way: shown, but a press does nothing. */
  blocked?: boolean
  /** Increments when the email form is submitted, clearing any earlier line
   * even when client validation stops the submit before `blocked` turns true. */
  clearNote?: number
  /** Told when this passkey sign-in starts and ends waiting. */
  onPending?: (pending: boolean) => void
}) {
  const supported = usePasskeySupported()
  const { run, cancel, pending, state } = usePasskeyAuth('signIn')
  useEffect(() => {
    onPending?.(pending)
  }, [pending, onPending])
  // Unanswered for a while: where to look, and the way out.
  const [late, setLate] = useState(false)
  // Refused at once with no prompt to see: said under the button, no focus move.
  const [unused, setUnused] = useState(false)
  const [seenClear, setSeenClear] = useState(clearNote)
  if (clearNote !== seenClear) {
    setSeenClear(clearNote)
    if (unused) setUnused(false)
  }
  if (blocked && unused) setUnused(false)
  useEffect(() => {
    if (!pending) return
    const timer = setTimeout(() => setLate(true), PASSKEY_HINT_MS)
    return () => {
      clearTimeout(timer)
      setLate(false)
    }
  }, [pending])
  // Gone from the page: it waits for nothing any more.
  useEffect(() => () => onPending?.(false), [onPending])
  if (!supported) return null

  const press = () => {
    if (blocked) return
    // Ready: the system sheet opens inside this press, nothing awaited
    // first. After a failed load the press loads it again (and returns
    // null); the person taps once more when it is ready.
    const started = run()
    setUnused(false)
    if (!started) return
    onFailure(null)
    void started.then((result) => {
      if (result.ok) onSignedIn()
      else if (result.instant) setUnused(true)
      else onFailure(passkeySignInFailure(result.failure))
    })
  }

  // Busy until the passkey code has loaded: the label stays and a press is
  // ignored, never lost silently. The email form below works meanwhile.
  const busy = pending || state === 'idle' || state === 'loading'
  // The server refuses passkeys on this page for good: no press is offered.
  const unavailable = state === 'unavailable'
  const note = unavailable
    ? 'Passkeys are not available on this page. Use your email.'
    : state === 'failed'
      ? 'Passkeys did not load. Tap to try again, or use your email.'
      : unused
        ? 'No passkey was used, so you are not signed in. Tap to try again, or use your email.'
        : null
  return (
    <div
      className="qt-signin__passkey"
      data-lead={lead || undefined}
      hidden={hidden}
    >
      {lead ? null : (
        <p className="qt-signin__passkey-lead-in">Already have a passkey?</p>
      )}
      <Button
        type="button"
        variant={lead ? 'primary' : 'quiet'}
        size="l"
        block
        loading={busy}
        unavailable={unavailable || blocked || undefined}
        onClick={press}
        aria-describedby={note ? 'signin-passkey-note' : undefined}
      >
        Sign in with a passkey
      </Button>
      {late ? (
        <>
          <p className="qt-signin__passkey-note" role="status">
            {PASSKEY_LOOK}
          </p>
          <Button type="button" variant="quiet" block onClick={cancel}>
            Cancel
          </Button>
        </>
      ) : null}
      {note ? (
        <p
          id="signin-passkey-note"
          className="qt-signin__passkey-note"
          role="status"
        >
          {note}
        </p>
      ) : null}
      {lead ? (
        <p className="qt-signin__divider">
          <span>Or with your email</span>
        </p>
      ) : null}
    </div>
  )
}

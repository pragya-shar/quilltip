'use client'

import { useEffect, useState } from 'react'
import { Button } from '@/system/components/Button'
import { usePasskeyAuth } from '@/hooks/auth/usePasskeyAuth'
import { usePasskeySupported } from '@/hooks/auth/usePasskeySupported'
import { AUTH_MESSAGES, type AuthFailure } from '@/lib/auth/authErrors'
import {
  SIGN_IN_STORAGE_UNAVAILABLE,
  canSaveSignInStorage,
} from '@/lib/auth/storageProbe'
import {
  supersededMessage,
  type SupersededSurface,
} from '@/lib/auth/supersededCopy'
import { PASSKEY_HINT_MS, PASSKEY_LOOK } from '@/lib/passkey/promptWait'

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
  supersededSurface = 'plain',
}: {
  /** Above the email form as the primary button; else quiet, under it. */
  lead: boolean
  onSignedIn: (account: string | null) => void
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
  /** Surface context for superseded sign-in wording. */
  supersededSurface?: SupersededSurface
}) {
  const supported = usePasskeySupported()
  const { run, cancel, pending, state, failureOf } = usePasskeyAuth('signIn')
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
    setUnused(false)
    if (!canSaveSignInStorage()) {
      onFailure({
        field: null,
        code: 'STORAGE_UNAVAILABLE',
        message: SIGN_IN_STORAGE_UNAVAILABLE,
      })
      return
    }
    // Ready: the system sheet opens inside this press, nothing awaited
    // first. After a failed load the press loads it again (and returns
    // null); the person taps once more when it is ready.
    const started = run()
    if (!started) return
    onFailure(null)
    void started.then((result) => {
      if (result.ok) onSignedIn(result.signedInAccount ?? null)
      else if (result.instant) setUnused(true)
      else if (result.failure.kind === 'superseded')
        onFailure({
          field: null,
          code: 'SUPERSEDED_SIGN_IN',
          message: supersededMessage(
            supersededSurface,
            result.failure.reason,
            result.failure.created
          ),
        })
      else
        onFailure(
          failureOf
            ? failureOf(result.failure)
            : result.failure.kind === 'cancelled' ||
                result.failure.kind === 'stopped'
              ? null
              : {
                  field: null,
                  code: 'PASSKEY_FAILED',
                  message: AUTH_MESSAGES.generic,
                }
        )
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

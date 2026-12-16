'use client'

import { useState } from 'react'
import { usePasskeyAuth } from '@/hooks/auth/usePasskeyAuth'
import { usePasskeySupported } from '@/hooks/auth/usePasskeySupported'
import type { PasskeyFailure } from '@/lib/passkey/ceremony'
import { Icon } from '@/system/components/Icon'
import { TextLink } from '@/system/components/TextLink'
import { FingerprintIcon } from '@/system/icons'
import { showToast } from '@/system/toast'

const LATER =
  'No new account can be made right now. Try again in a few minutes.'

/** Why no account was made, after a tip that was. */
function why(failure: PasskeyFailure): string {
  if (failure.kind === 'cancelled')
    return 'No account was made. Your tip was sent.'
  if (failure.kind === 'offline')
    return 'You are offline, so no account was made. Try again when you are back.'
  if (failure.kind === 'unknown')
    return 'Not confirmed. If your account was made, the passkey signs you in.'
  if (failure.kind === 'refused' && /BUSY|FULL|PAUSED/.test(failure.code))
    return LATER
  return 'That did not work, so no account was made. Try again.'
}

/**
 * The way to an account for a reader who tipped without one: the system's
 * passkey prompt, from this press, with no form. Its code and challenge load
 * with the receipt, so a press can open the prompt at once. Where no passkey
 * can be made (this browser, or this page), it says what it opens instead:
 * the email form. Nothing about the tip changes either way.
 */
export function SaveAccount({
  onForm,
}: {
  /** Opens the sign-in sheet: to make an account, or to sign in. */
  onForm: (mode: 'create' | 'sign-in') => void
}) {
  const supported = usePasskeySupported()
  const { run, pending, state } = usePasskeyAuth('register')
  const [note, setNote] = useState<string | null>(null)
  /** A passkey whose account is not known: it signs in, never a second one. */
  const [unknown, setUnknown] = useState(false)
  const email =
    !supported || state === 'unavailable' || state === 'retired' || unknown

  const press = () => {
    if (email) return onForm(unknown ? 'sign-in' : 'create')
    if (pending) return
    // Nothing awaited first: the prompt opens inside this press.
    const started = run()
    if (!started)
      return setNote(
        state === 'busy' ? LATER : 'Getting ready. Press again in a moment.'
      )
    setNote(null)
    started.then(
      (result) => {
        if (result.ok) {
          // Signed in from here: the receipt ends with the reader who had no
          // account, so the page says it.
          showToast({ title: 'Your account is saved.', tone: 'done' })
          return
        }
        setUnknown(result.failure.kind === 'unknown')
        setNote(why(result.failure))
      },
      // Another sign-in holds this browser: the page loads afresh.
      () => {}
    )
  }
  return (
    <>
      <button
        type="button"
        className="qt-receipt__save"
        aria-busy={pending || undefined}
        onClick={press}
      >
        <Icon icon={FingerprintIcon} size={24} />
        <span>
          <strong>
            {unknown
              ? 'Sign in with your passkey'
              : email
                ? 'Save with an account'
                : 'Save with a passkey'}
          </strong>
          <span>
            {unknown
              ? 'Opens the sign-in.'
              : email
                ? 'With your email and a password.'
                : 'Makes your account. No email, no password.'}
          </span>
        </span>
      </button>
      <p className="qt-receipt__terms">
        <span role="status">{note}</span>
        {note || email ? null : (
          <>
            By saving you agree to the <TextLink href="/terms">Terms</TextLink>.
          </>
        )}
      </p>
    </>
  )
}

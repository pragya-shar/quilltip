'use client'

import { useState } from 'react'
import { usePasskeyAuth } from '@/hooks/auth/usePasskeyAuth'
import { usePasskeySupported } from '@/hooks/auth/usePasskeySupported'
import { canSaveSignInStorage } from '@/lib/auth/storageProbe'
import type { PasskeyFailure } from '@/lib/passkey/ceremony'
import { Icon } from '@/system/components/Icon'
import { TextLink } from '@/system/components/TextLink'
import { FingerprintIcon } from '@/system/icons'
import { showToast } from '@/system/toast'

const MAKES = 'Makes your account. No email, no password.'
const READY = 'Getting ready. Press again in a moment.'
const LATER = 'No new account right now. Try again later.'
const CANCELLED = 'No account was made. Your tip was sent.'
const BLOCKED = 'Site data is blocked. No account was made.'
const OFFLINE = 'You are offline. No account was made.'
const FAILED = 'That did not work. Try again.'
const UNKNOWN = 'Not confirmed yet. Sign in to find out.'
const FORM = 'With your email and a password.'

const SAVE = 'Save with a passkey'
const SIGN_IN = 'Sign in with your passkey'
const SAVE_FORM = 'Save with an account'

/** What the button can come to say, and its line: the room of the tallest is
 * kept, in any font and text size, so the button and what is over it stay put
 * when one takes another's place. */
const LABELS = [SAVE, SIGN_IN, SAVE_FORM]
const LINES = [
  MAKES,
  READY,
  LATER,
  CANCELLED,
  BLOCKED,
  OFFLINE,
  FAILED,
  UNKNOWN,
  FORM,
]
const room = (said: readonly string[]) =>
  said.map((line) => <span key={line} data-room={line} />)

/** Why no account was made, after a tip that was. Short: at twice the text
 * size the button and its terms still fit the receipt together. */
function why(failure: PasskeyFailure): string {
  if (failure.kind === 'cancelled') return CANCELLED
  if (failure.kind === 'offline') return OFFLINE
  if (failure.kind === 'unknown') return UNKNOWN
  if (failure.kind === 'refused' && failure.code === 'STORAGE_UNAVAILABLE')
    return BLOCKED
  if (failure.kind === 'refused' && /BUSY|FULL|PAUSED/.test(failure.code))
    return LATER
  return FAILED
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
    if (!canSaveSignInStorage()) return setNote(BLOCKED)
    // Nothing awaited first: the prompt opens inside this press.
    const started = run()
    if (!started) return setNote(state === 'busy' ? LATER : READY)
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
      {/* Over the button, so wherever the receipt is scrolled to, a press
          that can make an account has it in view: a second press too. After
          one that leads to a sign-in, or to the form, its place stays. */}
      {email && !note ? null : (
        <p className="qt-receipt__terms" data-off={email ? '' : undefined}>
          By saving you agree to the <TextLink href="/terms">Terms</TextLink>.
        </p>
      )}
      <button
        type="button"
        className="qt-receipt__save"
        aria-busy={pending || undefined}
        onClick={press}
      >
        <Icon icon={FingerprintIcon} size={24} />
        <span>
          <strong className="qt-receipt__line">
            <span>{unknown ? SIGN_IN : email ? SAVE_FORM : SAVE}</span>
            {room(LABELS)}
          </strong>
          {/* Why it did not work takes this line's place: nothing moves
              under the finger. */}
          <span className="qt-receipt__line">
            <span data-why={note ? '' : undefined}>
              {note ?? (email ? FORM : MAKES)}
            </span>
            {room(LINES)}
          </span>
        </span>
      </button>
      <span role="status" className="qt-visually-hidden">
        {note}
      </span>
    </>
  )
}

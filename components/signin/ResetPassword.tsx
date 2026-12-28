'use client'

import { PasswordProgress } from './PasswordProgress'
import { signInHref } from '@/shell/signIn'
import './signin.css'
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
} from 'react'
import { Button } from '@/system/components/Button'
import { Notice } from '@/system/components/Notice'
import { TextField } from '@/system/components/TextField'
import { focusDestination } from '@/system/inputModality'
import { useEarlySubmit } from '@/components/auth/useEarlySubmit'
import { keepHandedIntent } from '@/lib/auth/intentStore'
import { usePasswordReset } from '@/hooks/auth/usePasswordReset'
import { recallResetEmail } from '@/lib/auth/passwordReset'
import {
  SIGN_IN_STORAGE_UNAVAILABLE,
  canSaveSignInStorage,
} from '@/lib/auth/storageProbe'
import {
  PASSWORD_RULES_ATTRIBUTE,
  passwordRuleMessage,
} from '@/lib/validations/password-rules'

type Step = 'request' | 'sent' | 'verify' | 'done'
type Errors = { email?: string; code?: string; password?: string }

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/**
 * Reset a password: ask for a code by email, then choose a new password with
 * the code. A link from the email opens on the second step with its code
 * filled in (the code travels in the fragment, never to a server). Errors
 * land on their field; a message about the whole step takes focus. It ends
 * with signing in with the new password.
 */
export function ResetPassword({
  returnTo = '/',
  onFinished,
}: {
  returnTo?: string
  /** Told once the reset verification finishes (succeeded or uncertain), so
   * the page header switches its Back control to a full load of /signin. */
  onFinished?: () => void
}) {
  const [step, setStep] = useState<Step>('request')
  const [errors, setErrors] = useState<Errors>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [uncertain, setUncertain] = useState(false)
  const { requestCode, setNewPassword, pending, saving } = usePasswordReset()
  const email = useRef<HTMLInputElement>(null)
  const linkEmail = useRef<HTMLInputElement>(null)
  const code = useRef<HTMLInputElement>(null)
  const password = useRef<HTMLInputElement>(null)
  const notice = useRef<HTMLDivElement>(null)
  const heading = useRef<HTMLParagraphElement>(null)
  const [prefill, setPrefill] = useState({ email: '', code: '' })
  // A press before the page script runs is held, then sent once from here.
  const earlyRequest = useEarlySubmit('reset-request')
  const earlyVerify = useEarlySubmit('reset-verify')

  useLayoutEffect(() => {
    const fragment = new URLSearchParams(location.hash.slice(1))
    const fromLink = (fragment.get('code') ?? '').replace(/\D/g, '').slice(0, 8)
    // The code leaves the address as soon as it is read, so it is not kept
    // in history, a bookmark or a shared link. It goes only to the reset call.
    if (location.hash)
      history.replaceState(
        history.state,
        '',
        location.pathname + location.search
      )
    // The request form is replaced on a link visit. Keep anything already
    // typed or autofilled before this effect, ahead of a remembered address.
    const address = email.current?.value || recallResetEmail()
    // Strict Mode can repeat the effect after the fragment has gone.
    setPrefill((old) => ({ email: address, code: fromLink || old.code }))
    if (fromLink) {
      linkEmail.current = email.current
      setStep('verify')
    }
    // A kept intent the sheet did not hand to this page is not its own.
    keepHandedIntent({ consume: false })
  }, [])
  useLayoutEffect(() => {
    if (step !== 'verify' || !linkEmail.current) return
    // Autofill can write without an event after the fragment read. Take the
    // outgoing field's final value before the replacement form paints.
    const latest = linkEmail.current.value
    linkEmail.current = null
    if (latest && email.current) email.current.value = latest
  }, [step])
  useEffect(() => {
    if (formError) focusDestination(notice.current)
  }, [formError])
  useEffect(() => {
    if (step === 'sent' || step === 'done') focusDestination(heading.current)
  }, [step])

  const focusFirst = (found: Errors) => {
    const first = (['email', 'code', 'password'] as const).find(
      (key) => found[key]
    )
    if (first) ({ email, code, password })[first].current?.focus()
  }

  const onRequest = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const value = email.current?.value ?? ''
    const found: Errors = !value.trim()
      ? { email: 'Enter your email.' }
      : !EMAIL.test(value.trim())
        ? { email: 'Enter an email like name@example.com.' }
        : {}
    setErrors(found)
    setFormError(null)
    if (found.email) return focusFirst(found)
    if (!canSaveSignInStorage()) {
      setFormError(SIGN_IN_STORAGE_UNAVAILABLE)
      return
    }
    const result = await requestCode(value)
    if (result === null) return
    if (result === 'sent') {
      setPrefill((p) => ({ ...p, email: value.trim() }))
      setStep('sent')
    } else setFormError(result.message)
  }

  const onVerify = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const values = {
      email: email.current?.value ?? '',
      code: (code.current?.value ?? '').replace(/\s/g, ''),
      password: password.current?.value ?? '',
    }
    const found: Errors = {}
    if (!EMAIL.test(values.email.trim()))
      found.email = 'Enter the email you asked for the code with.'
    if (!/^\d{8}$/.test(values.code))
      found.code = 'Enter the 8-digit code from the email.'
    const rule = passwordRuleMessage(values.password)
    if (rule) found.password = rule
    setErrors(found)
    setFormError(null)
    if (Object.keys(found).length > 0) return focusFirst(found)
    if (!canSaveSignInStorage()) {
      setFormError(SIGN_IN_STORAGE_UNAVAILABLE)
      return
    }
    const result = await setNewPassword(values)
    if (result === null) return
    if (result === 'done') {
      onFinished?.()
      return setStep('done')
    }
    if (result.uncertain) {
      if (password.current) password.current.value = ''
      if (code.current) code.current.value = ''
      onFinished?.()
      setUncertain(true)
    }
    if (result.field) {
      setErrors({ [result.field]: result.message })
      focusFirst({ [result.field]: result.message })
    } else setFormError(result.message)
  }

  if (step === 'done')
    return (
      <div className="qt-signin">
        <p className="qt-signin__status" ref={heading} tabIndex={-1}>
          Your password is changed. Sign in with it.
        </p>
        {/* A plain link, so a full load: the reset's session leaves no
            client behind it (hooks/auth/usePasswordReset.ts). */}
        <a
          className="qt-button"
          data-variant="primary"
          data-size="l"
          data-block
          href={signInHref(returnTo === '/' ? undefined : returnTo)}
        >
          <span className="qt-button__label">Sign in</span>
        </a>
      </div>
    )

  if (step === 'sent')
    return (
      <div className="qt-signin">
        <p className="qt-signin__status" ref={heading} tabIndex={-1}>
          Check your email
        </p>
        <p className="qt-signin__switch">
          If this email has an account and we can send a code, check your inbox.
          Delivery may take a few minutes.
        </p>
        <Button
          variant="primary"
          size="l"
          block
          onClick={() => setStep('verify')}
        >
          Enter your code
        </Button>
      </div>
    )

  return (
    <div className="qt-signin">
      {formError ? (
        <div ref={notice} tabIndex={-1} className="qt-signin__notice">
          <Notice tone="failure">{formError}</Notice>
        </div>
      ) : null}
      {saving ? <PasswordProgress initial="Saving your password…" /> : null}
      {uncertain ? (
        <a
          className="qt-button"
          data-variant="primary"
          data-size="l"
          data-block
          href={signInHref(returnTo === '/' ? undefined : returnTo)}
        >
          Sign in
        </a>
      ) : step === 'request' ? (
        <form
          {...earlyRequest}
          key="request"
          className="qt-signin__form"
          method="post"
          noValidate
          onSubmit={onRequest}
          aria-busy={pending || undefined}
        >
          <p className="qt-signin__switch">
            Enter your email and we send you a code to choose a new password.
          </p>
          <TextField
            ref={email}
            id="reset-email"
            label="Email"
            name="email"
            type="email"
            inputMode="email"
            autoComplete="email"
            autoCapitalize="none"
            spellCheck={false}
            defaultValue={prefill.email}
            error={errors.email}
          />
          <Button
            type="submit"
            variant="primary"
            size="l"
            block
            loading={pending}
          >
            Send a code
          </Button>
          <p className="qt-signin__switch">
            Have a code?{' '}
            <button
              type="button"
              className="qt-signin__text-button"
              onClick={() => {
                const address = email.current?.value ?? ''
                setPrefill((old) => ({ ...old, email: address }))
                setStep('verify')
              }}
            >
              Enter it
            </button>
          </p>
        </form>
      ) : (
        <form
          {...earlyVerify}
          key="verify"
          className="qt-signin__form"
          method="post"
          noValidate
          onSubmit={onVerify}
          aria-busy={pending || undefined}
        >
          <TextField
            ref={email}
            id="reset-email"
            label="Email"
            name="email"
            type="email"
            inputMode="email"
            autoComplete="email"
            autoCapitalize="none"
            spellCheck={false}
            defaultValue={prefill.email}
            error={errors.email}
          />
          <TextField
            ref={code}
            id="reset-code"
            label="Code from the email"
            name="code"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={8}
            defaultValue={prefill.code}
            error={errors.code}
          />
          <TextField
            ref={password}
            id="reset-password"
            label="New password"
            name="password"
            type="password"
            autoComplete="new-password"
            {...{ passwordrules: PASSWORD_RULES_ATTRIBUTE }}
            hint="At least 8 characters. A few words make a good one."
            error={errors.password}
          />
          <Button
            type="submit"
            variant="primary"
            size="l"
            block
            loading={pending}
          >
            Change password
          </Button>
          <p className="qt-signin__switch">
            No code?{' '}
            <button
              type="button"
              className="qt-signin__text-button"
              disabled={pending}
              onClick={() => setStep('request')}
            >
              Send one
            </button>
          </p>
        </form>
      )}
    </div>
  )
}

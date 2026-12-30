'use client'

import './signin.css'
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
} from 'react'
import { api } from '@/lib/convex/api'
import { EMAIL_MAX_LENGTH, signUpAddress } from '@/convex/lib/email'
import { useQueryState } from '@/lib/convex/useQueryState'
import { Button } from '@/system/components/Button'
import { Notice } from '@/system/components/Notice'
import { TextField } from '@/system/components/TextField'
import { TextLink } from '@/system/components/TextLink'
import { focusDestination } from '@/system/inputModality'
import { useEarlySubmit } from '@/components/auth/useEarlySubmit'
import { useAuthPhase } from '@/hooks/auth/useAuthPhase'
import { PasswordProgress } from './PasswordProgress'
import { usePasswordAuth } from '@/hooks/auth/usePasswordAuth'
import { runAfterSignIn } from '@/lib/auth/afterSignIn'
import { PasskeyChoice } from './PasskeyChoice'
import { usePasskeySupported } from '@/hooks/auth/usePasskeySupported'
import {
  knownPasskeyRegistration,
  rememberPasskeyRegistration,
} from '@/lib/auth/passkeyRegistration'
import { signInHref } from '@/shell/signInHref'
import { resetHref } from './resetHref'
import { AUTH_MESSAGES, type AuthMode } from '@/lib/auth/authErrors'
import {
  SIGN_IN_STORAGE_UNAVAILABLE,
  canSaveSignInStorage,
} from '@/lib/auth/storageProbe'
import {
  supersededMessage,
  type SupersededSurface,
} from '@/lib/auth/supersededCopy'
import { handOverIntent, markIntentSignedIn } from '@/lib/auth/intentStore'
import { CONFIRM_MS, signInSession } from '@/lib/auth/session'
import { isTokenKey, tokenKey, tokenPair } from '@/lib/payments/store'
import {
  PASSWORD_RULES_ATTRIBUTE,
  passwordRuleMessage,
} from '@/lib/validations/password-rules'

type FieldErrors = { email?: string; password?: string }

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/** The server's password rule, for password managers that generate one. */
const PASSWORD_RULES: Record<string, string> = {
  passwordrules: PASSWORD_RULES_ATTRIBUTE,
}

function check(mode: AuthMode, email: string, password: string): FieldErrors {
  const errors: FieldErrors = {}
  const address = email.trim()
  if (!address) errors.email = 'Enter your email.'
  else if (mode === 'create' && address.length > EMAIL_MAX_LENGTH)
    errors.email = AUTH_MESSAGES.emailTooLong
  else if (mode === 'create' && signUpAddress(address) === null)
    errors.email = AUTH_MESSAGES.invalidEmail
  else if (mode !== 'create' && !EMAIL.test(address))
    errors.email = 'Enter an email like name@example.com.'
  if (!password) errors.password = 'Enter your password.'
  else if (mode === 'create')
    errors.password = passwordRuleMessage(password) ?? undefined
  return errors
}

/** The user the session stored here names now (Convex Auth's token). */
const signedInUserNow = () => tokenPair()?.split('|')[0] ?? null

/** Said when another tab ends this sign-in while it is confirmed. */
const SIGNED_OUT_ELSEWHERE =
  'This browser was signed out in another tab, so you are not signed in here.'
const ANOTHER_ACCOUNT_HERE =
  'Another account was signed in on this browser in another tab, so this sign-in stopped here.'

/**
 * Sign in, or create an account, with an email and a password: the form the
 * sign-in sheet and the /signin page share. A real form with labelled
 * fields, so password managers fill it. An error says what is wrong, once,
 * with focus on the field it is about. After a sign-in succeeds the form
 * waits until the backend confirms it, then calls `onSignedIn`. It never
 * acts on what the person was doing; that stays theirs to press again.
 */
export function SignInForm({
  open = true,
  initialMode = 'sign-in',
  idPrefix = 'signin',
  onModeChange,
  onSignedIn,
  returnTo,
  passkeyRegistration,
  createLabel = 'Create account',
  supersededSurface = 'plain',
  initialEmail,
  onEmailChange,
  onSigningInChange,
  hasAnotherAccount,
  onAnotherAccountPresent,
}: {
  /** A closing sheet stays mounted through its exit animation. */
  open?: boolean
  initialMode?: AuthMode
  /** The create button's words, when creating does more than make the
   * account (a newcomer's Publish: the draft is published). */
  createLabel?: string
  /**
   * Whether passkeys can be made here, when the page knew it before this
   * form's first paint (the /signin page reads it on the server). Without
   * it the form takes what this page load already knows, else closed.
   */
  passkeyRegistration?: boolean
  /**
   * Starts the fields' ids. They are fixed, not generated: a press held
   * before the page script runs is matched to the fields React draws by
   * id, also when React draws the form anew. Unique per form on a page.
   */
  idPrefix?: string
  /** Told when the person switches between signing in and creating. */
  onModeChange?: (mode: AuthMode) => void
  onSignedIn: () => void
  /** Where the person goes back to; carried to the reset page. */
  returnTo?: string
  /** Surface context for superseded sign-in/sign-up wording. */
  supersededSurface?: SupersededSurface
  /** Email restored after "Sign out first" on /signin (never password). */
  initialEmail?: string
  /** Tracks typed email for "Sign out first" on /signin. */
  onEmailChange?: (value: string) => void
  /** True while this form is actively signing in or confirming a sign-in. */
  onSigningInChange?: (active: boolean) => void
  /** Synchronous check for a readable account already stored in this browser. */
  hasAnotherAccount?: () => boolean
  /** Called before submitting when another account is already stored here. */
  onAnotherAccountPresent?: (typedEmail: string) => void
}) {
  const [mode, setMode] = useState<AuthMode>(initialMode)
  const [errors, setErrors] = useState<FieldErrors>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [fresh, setFresh] = useState<'blocked' | 'uncertain' | null>(null)
  const [passwordAttempt, setPasswordAttempt] = useState(false)
  const interrupted = useRef(false)
  const uncertain = (message: string) => {
    if (password.current) password.current.value = ''
    setFormError(message)
    setFresh('uncertain')
  }
  const [showPassword, setShowPassword] = useState(false)
  const [waiting, setWaiting] = useState(false)
  // Signing in where passkeys work, the passkey leads only while passkeys
  // can be made here: closed, a newcomer has none, so the email form leads
  // and the passkey stays below it for people who already have one. The
  // order is chosen once, at mount, from what is known by the first paint;
  // an answer that arrives later never moves the fields or the passkey
  // button (it would remount it mid-press). Not known counts as closed.
  const [passkeyLeads] = useState(
    () => (passkeyRegistration ?? knownPasskeyRegistration()) === true
  )
  const passkeyFirst =
    usePasskeySupported() && mode === 'sign-in' && passkeyLeads
  // Read for the next form this page load opens. The non-throwing read: a
  // backend without the function (deployed apart from the site) or any
  // error counts as closed, and never takes the screen down.
  const registration = useQueryState(
    api.passkeys.registrationIsOpen,
    mode === 'sign-in' ? {} : 'skip',
    { callerIndependent: true }
  )
  const answered =
    registration.status === 'success' ? registration.data === true : undefined
  useEffect(() => {
    if (passkeyRegistration !== undefined)
      rememberPasskeyRegistration(passkeyRegistration)
  }, [passkeyRegistration])
  useEffect(() => {
    if (answered !== undefined) rememberPasskeyRegistration(answered)
  }, [answered])
  const { submit, pending: emailPending } = usePasswordAuth(supersededSurface)
  // A passkey sign-in on its way: the email form and the mode switch wait
  // for it, as the passkey waits for them.
  const [passkeyPending, setPasskeyPending] = useState(false)
  // Stays true across a create -> EMAIL_IN_USE -> sign-in fallback so the
  // cross-tab session listener never drops between the two submits.
  const [emailFlowActive, setEmailFlowActive] = useState(false)
  const [emailSubmit, setEmailSubmit] = useState(0)
  const pending = emailPending || passkeyPending || emailFlowActive
  const passkeyChoice =
    mode === 'sign-in' ? (
      <PasskeyChoice
        lead={passkeyFirst}
        hidden={waiting}
        // While an email sign-in or create is on its way, no other sign-in
        // may start: its account would get what this one was for.
        blocked={emailPending || emailFlowActive}
        clearNote={emailSubmit}
        supersededSurface={supersededSurface}
        onPending={(active) => {
          setPasskeyPending(active)
          if (active) onSigningInChange?.(true)
        }}
        onSignedIn={(account) => {
          if (interrupted.current) return
          setPasswordAttempt(false)
          // The intent kept in this tab is this sign-in's, bound to the
          // authoritative account returned by auth:signIn.
          markIntentSignedIn(account)
          setFormError(null)
          noteSignedIn(account)
          setWaiting(true)
        }}
        onFailure={(failure) => setFormError(failure?.message ?? null)}
      />
    ) : null
  const phase = useAuthPhase()
  const email = useRef<HTMLInputElement>(null)
  const password = useRef<HTMLInputElement>(null)
  const notice = useRef<HTMLDivElement>(null)
  const status = useRef<HTMLParagraphElement>(null)
  // A press before the page script runs is held, then sent once from here.
  const early = useEarlySubmit('signin')
  // Signed in and handed over: the status stays (the page may still wait a
  // moment before it leaves; the form never comes back idle).
  const [handedOver, setHandedOver] = useState(false)
  const done = useRef(onSignedIn)
  // The user this form's own sign-in signed in, taken strictly from that
  // auth:signIn answer: the after-sign-in steps act for that user, never for
  // one another tab signs in before they run (and do nothing when null).
  const signedInAs = useRef<string | null>(null)
  const noteSignedIn = (account: string | null) => {
    signedInAs.current = account
  }
  useEffect(() => {
    done.current = onSignedIn
  })
  useEffect(() => {
    onSigningInChange?.(pending || waiting || handedOver)
  }, [onSigningInChange, pending, waiting, handedOver])
  useEffect(() => {
    const existing = email.current?.value ?? ''
    if (existing) onEmailChange?.(existing)
  }, [onEmailChange])
  useEffect(() => {
    if (!initialEmail || !email.current || email.current.value) return
    email.current.value = initialEmail
    onEmailChange?.(initialEmail)
  }, [initialEmail, onEmailChange])

  // Signed in and confirmed by the backend: the after-sign-in steps run
  // (each bounded in time, none able to hold the person), anything they say
  // is shown, and the caller takes over.
  useEffect(() => {
    if (!open || !waiting || handedOver || phase !== 'signed-in') return
    let live = true
    void runAfterSignIn(undefined, {
      // Only the user read when this sign-in finished: never whoever is
      // signed in by the time the steps run.
      user: signedInAs.current,
    }).then((notices) => {
      if (!live || interrupted.current) return
      setHandedOver(true)
      done.current()
      if (notices.length === 0) return
      // A notice never covers the sign-in sheet: it waits for it to close.
      void Promise.all([import('./afterSignInSheet'), import('@/system/toast')])
        .then(([{ afterSignInSheet }, { showToast }]) => {
          afterSignInSheet(() => {
            for (const title of notices) showToast({ title, tone: 'done' })
          })
        })
        .catch(() => {})
    })
    return () => {
      live = false
    }
  }, [open, waiting, handedOver, phase])
  // A reply to a dismissed form cannot hand this tab's intent to a different
  // account or start the fallback. Cross-tab sign-ins and sign-outs while a
  // press is in flight are settled authoritatively by `enter()` so a
  // same-account sign-in still carries out this tab's kept press once, and a
  // dropped press receives its exact server outcome (`SupersededSignIn`).
  useLayoutEffect(() => {
    interrupted.current = !open
    return () => {
      interrupted.current = true
    }
  }, [open])
  // If another tab clears all site storage (`event.key === null`) while a
  // press is pending, stop waiting and clear the password. Token-key writes
  // (`event.key !== null`) are left to `enter()` so same-account sign-ins,
  // later-press wins, and exact `SupersededSignIn` copy settle authoritatively.
  useEffect(() => {
    if (!open || !pending) return
    const cleared = (event: StorageEvent) => {
      if (event.key !== null) return
      interrupted.current = true
      if (password.current) password.current.value = ''
      setFresh('blocked')
      setFormError(
        'Your session changed in another tab. Load sign-in again to continue.'
      )
    }
    window.addEventListener('storage', cleared)
    return () => window.removeEventListener('storage', cleared)
  }, [open, pending])
  // Another tab signs out, or signs another account in, while this sign-in
  // is confirmed or its steps run: said at once, never after the wait.
  useEffect(() => {
    if (!open || !waiting || handedOver) return
    const check = () => {
      const was = signedInAs.current
      if (!was || !tokenKey()) return
      const now = signedInUserNow()
      if (now === was) return
      signInSession.settle()
      setWaiting(false)
      setFormError(now ? ANOTHER_ACCOUNT_HERE : SIGNED_OUT_ELSEWHERE)
    }
    const onStorage = (event: StorageEvent) => {
      if (isTokenKey(event.key)) check()
    }
    // Once now: a change between this sign-in's end and this watch is
    // heard too.
    check()
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [open, waiting, handedOver])
  // A timeout cannot tell us whether the password session was accepted.
  useEffect(() => {
    if (!open || !waiting || handedOver) return
    const id = window.setTimeout(() => {
      signInSession.settle()
      setWaiting(false)
      if (passwordAttempt) return uncertain(AUTH_MESSAGES.unconfirmed)
      setFormError(
        'Signing in is taking longer than usual. Check your connection and try again.'
      )
    }, CONFIRM_MS)
    return () => window.clearTimeout(id)
  }, [open, waiting, handedOver, passwordAttempt])
  useEffect(() => {
    if (formError) focusDestination(notice.current)
  }, [formError])
  useEffect(() => {
    if (waiting) focusDestination(status.current)
  }, [waiting])

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!open || pending || waiting) return
    const typedEmail = email.current?.value ?? ''
    if (onAnotherAccountPresent && hasAnotherAccount?.()) {
      if (password.current) password.current.value = ''
      onAnotherAccountPresent(typedEmail)
      return
    }
    setEmailSubmit((n) => n + 1)
    const values = {
      email: typedEmail,
      password: password.current?.value ?? '',
    }
    const found = check(mode, values.email, values.password)
    setErrors(found)
    setFormError(null)
    if (found.email || found.password) {
      ;(found.email ? email : password).current?.focus()
      return
    }
    if (!canSaveSignInStorage()) {
      setFormError(SIGN_IN_STORAGE_UNAVAILABLE)
      return
    }
    onSigningInChange?.(true)
    setPasswordAttempt(true)
    setEmailFlowActive(true)
    let enteredWait = false
    try {
      const result = await submit(mode, values)
      if (!result || interrupted.current) return
      if (result.ok) {
        // The intent kept in this tab is this sign-in's; a create's success
        // says this call made the account. The fallback below and a passkey
        // sign-in never do: the account was already there.
        markIntentSignedIn(result.account, undefined, {
          created: mode === 'create',
        })
        noteSignedIn(result.account)
        enteredWait = true
        setWaiting(true)
        return
      }
      if (result.failure.code === 'lost-reply')
        return uncertain(result.failure.message)
      if (result.failure.code === 'fresh-sign-in') {
        if (password.current) password.current.value = ''
        setFormError(result.failure.message)
        setFresh('blocked')
        return
      }
      if (result.failure.code === 'SUPERSEDED_SIGN_IN') {
        if (password.current) password.current.value = ''
        setFormError(result.failure.message)
        return
      }
      // Creating an account with an email that has one (EMAIL_IN_USE): the
      // form signs in with the password typed, for a returning reader who did
      // not switch. If another account already signed in while the create was
      // in flight, stop without sending a second request (no account was made).
      if (result.failure.code === 'email-in-use') {
        setMode('sign-in')
        onModeChange?.('sign-in')
        if (hasAnotherAccount?.() || signedInUserNow()) {
          if (password.current) password.current.value = ''
          setFormError(
            supersededMessage(supersededSurface, 'another-account', false)
          )
          return
        }
        const again = await submit('sign-in', values)
        if (!again || interrupted.current) return
        if (again.ok) {
          markIntentSignedIn(again.account)
          noteSignedIn(again.account)
          enteredWait = true
          setWaiting(true)
          return
        }
        if (password.current) password.current.value = ''
        if (again.failure.code === 'SUPERSEDED_SIGN_IN') {
          setFormError(again.failure.message)
          return
        }
        if (again.failure.code === 'lost-reply')
          return uncertain(again.failure.message)
        if (again.failure.code === 'fresh-sign-in') {
          setFormError(
            'This page is out of date. Load sign-in again to continue.'
          )
          setFresh('blocked')
          return
        }
        // A sign-in that may not be tried now says so; otherwise the account
        // exists and its password is what is asked for.
        if (again.failure.field === 'password')
          setErrors({ password: AUTH_MESSAGES.accountExists })
        else setFormError(again.failure.message)
        password.current?.focus()
        return
      }
      const { field, message } = result.failure
      if (field) {
        setErrors({ [field]: message })
        ;(field === 'email' ? email : password).current?.focus()
      } else setFormError(message)
    } finally {
      setEmailFlowActive(false)
      if (!enteredWait) onSigningInChange?.(false)
    }
  }

  const switchMode = () => {
    const next = mode === 'sign-in' ? 'create' : 'sign-in'
    setMode(next)
    onModeChange?.(next)
    setErrors({})
    setFormError(null)
  }

  if (fresh)
    return (
      <div className="qt-signin">
        <div ref={notice} tabIndex={-1} className="qt-signin__notice">
          <Notice tone="failure">{formError}</Notice>
        </div>
        <a
          className="qt-button"
          data-variant="primary"
          data-size="l"
          data-block
          href={signInHref(returnTo === '/' ? undefined : returnTo)}
        >
          {fresh === 'uncertain' ? 'Reload and check' : 'Load sign-in again'}
        </a>
      </div>
    )
  return (
    <div className="qt-signin">
      {formError ? (
        <div ref={notice} tabIndex={-1} className="qt-signin__notice">
          <Notice tone="failure">{formError}</Notice>
        </div>
      ) : null}
      {open && emailPending ? (
        <PasswordProgress
          key={mode}
          initial={mode === 'create' ? 'Creating your account…' : 'Signing in…'}
        />
      ) : null}
      {waiting ? (
        <p
          className="qt-signin__status"
          ref={status}
          tabIndex={-1}
          role="status"
        >
          {handedOver
            ? 'Signed in. Taking you back…'
            : passwordAttempt
              ? 'Checking your sign-in…'
              : 'Signing you in…'}
        </p>
      ) : null}
      {/* Signing in with a passkey: one system prompt signs in. Its
          success joins the same wait as a password's; its failure is the
          form's one notice. Outside the kept block: the fields and the
          submit stay above the keyboard, not this button. */}
      {passkeyFirst ? passkeyChoice : null}
      {/* method="post" keeps an email and password out of the address if
          the form is sent before the page's script has loaded; on /signin
          the early-submit script holds that press until the script runs. */}
      <form
        {...early}
        className="qt-signin__form"
        method="post"
        noValidate
        onSubmit={onSubmit}
        aria-busy={emailPending || waiting || undefined}
        hidden={waiting}
      >
        <TextField
          ref={email}
          id={`${idPrefix}-email`}
          label="Email"
          name="email"
          type="email"
          inputMode="email"
          // "username" is the field password managers save and fill.
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          // The keyboard's key moves on to the password; it never sends a
          // form with the password still empty.
          enterKeyHint="next"
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || password.current?.value) return
            event.preventDefault()
            password.current?.focus()
          }}
          error={errors.email}
          onChange={() => {
            if (errors.email) setErrors((e) => ({ ...e, email: undefined }))
            onEmailChange?.(email.current?.value ?? '')
          }}
        />
        {/* The password, its button and the other way in stay in view
            together above a keyboard: the shell's sheet keeps a
            data-sheet-keep block visible while focus is inside it. */}
        <div className="qt-signin__keep" data-sheet-keep="">
          <div className="qt-signin__password">
            <TextField
              ref={password}
              id={`${idPrefix}-password`}
              label="Password"
              name="password"
              type={showPassword ? 'text' : 'password'}
              autoComplete={
                mode === 'create' ? 'new-password' : 'current-password'
              }
              enterKeyHint="go"
              {...(mode === 'create' ? PASSWORD_RULES : null)}
              // The rule shows once: an error about it takes the hint's place.
              hint={
                mode === 'create' && !errors.password
                  ? 'At least 8 characters. A few words make a good one.'
                  : undefined
              }
              error={errors.password}
              onChange={() =>
                errors.password &&
                setErrors((e) => ({ ...e, password: undefined }))
              }
            />
            <button
              type="button"
              className="qt-signin__text-button qt-signin__reveal"
              aria-label={showPassword ? 'Hide password' : 'Show password'}
              aria-pressed={showPassword}
              onClick={() => setShowPassword((on) => !on)}
            >
              {showPassword ? 'Hide' : 'Show'}
            </button>
          </div>
          <Button
            type="submit"
            variant={passkeyFirst ? 'secondary' : 'primary'}
            size="l"
            block
            loading={emailPending}
            unavailable={passkeyPending || undefined}
          >
            {/* While a press made before the page script ran is held, CSS
                shows "One moment…" in place of the label. */}
            <span className="qt-signin__ready">
              {mode === 'create' ? createLabel : 'Sign in'}
            </span>
            <span className="qt-signin__held" aria-hidden="true">
              One moment…
            </span>
          </Button>
          {/* The other way in is as easy to find as this one: most people
              who meet the sheet from a first tip are new. */}
          <div className="qt-signin__other" hidden={waiting}>
            <Button
              variant="secondary"
              size="l"
              block
              // Not while a sign-in or create is on its way: an
              // unavailable button ignores the press (see PasskeyChoice).
              unavailable={pending || undefined}
              onClick={switchMode}
            >
              {mode === 'sign-in' ? 'Create an account' : 'I have an account'}
            </Button>
          </div>
        </div>
      </form>
      {waiting ? null : (
        <>
          {mode === 'sign-in' ? (
            <div className="qt-signin__row">
              {/* The email typed here fills the reset page (kept in this
                  tab, never in an address), and the kept intent goes with
                  the person to the sign-in pages. */}
              <span
                onClickCapture={() => {
                  try {
                    window.sessionStorage.setItem(
                      'quilltip.reset-email',
                      (email.current?.value ?? '').trim()
                    )
                  } catch {}
                  handOverIntent()
                }}
              >
                <TextLink href={resetHref(returnTo)} variant="standalone">
                  Forgot your password?
                </TextLink>
              </span>
            </div>
          ) : null}
          {passkeyFirst ? null : passkeyChoice}
          {mode === 'create' ? (
            <p className="qt-signin__fine">
              Creating an account sends no money.
            </p>
          ) : null}
          <p className="qt-signin__terms">
            By continuing you agree to the{' '}
            <TextLink href="/terms">Terms</TextLink>.
          </p>
        </>
      )}
    </div>
  )
}

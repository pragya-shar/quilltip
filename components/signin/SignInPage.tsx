'use client'

import './signin.css'
import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { useConvex } from 'convex/react'
import type { GatedConvexClient } from '@/components/providers/AuthSessionProvider'
import { hasAuthToken } from '@/shell/prePaint'
import { Heading } from '@/system/components/Heading'
import { Notice } from '@/system/components/Notice'
import {
  SIGNED_OUT_THIS_DEVICE,
  takeSignedOutThisDevice,
  takeTipsLeft,
} from '@/shell/signOut/note'
import { useAuthPhase } from '@/hooks/auth/useAuthPhase'
import type { AuthMode } from '@/lib/auth/authErrors'
import { keepHandedIntent, readIntentKind } from '@/lib/auth/intentStore'
import { sameSitePath } from '@/lib/auth/returnPath'
import {
  surfaceForIntentKind,
  takeKeptSignInEmail,
  type SupersededSurface,
} from '@/lib/auth/supersededCopy'
import { tokenAccount } from '@/lib/auth/tokenSubject'
import { SignInForm } from './SignInForm'
import type { GoBackPlan } from './goBack'
import { useGoBack } from './useGoBack'

const AnotherAccountPanel = lazy(() => import('./AnotherAccountPanel'))

/** How long a held session token may keep the form hidden while auth has
 * not answered; after that the form shows, so a slow backend never leaves
 * an empty page. */
export const HELD_WAIT_MS = 3_000

const HEADINGS: Record<AuthMode, string> = {
  'sign-in': 'Sign in to Quilltip',
  create: 'Create your account',
}

/** True when this browser's storage is readable and holds no session token. */
function storageEmpty(): boolean {
  try {
    return !hasAuthToken(window.localStorage)
  } catch {
    return false
  }
}

/** True only when storage holds a readable account token (never on damaged
 * or unreadable tokens, which still trigger FreshSignInRequired). */
function hasReadableStoredAccount(url: string): boolean {
  try {
    const key = `__convexAuthJWT_${url.replace(/[^a-zA-Z0-9]/g, '')}`
    return tokenAccount(window.localStorage.getItem(key)) !== null
  } catch {
    return false
  }
}

/**
 * The /signin page's working part: the heading and the same form as the
 * sheet. After a sign-in it goes back to the page the person came from (a
 * same-site path only; `useGoBack`); that page shows any kept intent
 * ready, and acts on nothing. Someone who is already signed in never sees the form: the page
 * replaces itself with the way back. `children` is the no-script note,
 * shown under the heading.
 */
export function SignInPage({
  returnTo,
  plan,
  initialMode,
  passkeyRegistration,
  children,
}: {
  returnTo: string
  plan: GoBackPlan
  initialMode: AuthMode
  /** Whether passkeys can be made here, read on the server. */
  passkeyRegistration?: boolean
  children?: ReactNode
}) {
  const convex = useConvex() as GatedConvexClient
  const phase = useAuthPhase()
  const destination = sameSitePath(returnTo)
  const goBack = useGoBack(plan)
  const [mode, setMode] = useState<AuthMode>(initialMode)
  // A client-side return to /signin (for example Back after a password reset
  // or after an earlier session ended) can arrive with a retired or earlier-
  // bound client while storage is already empty. Reload /signin once so the
  // reader signs in on the first press with a clean client, and hide the form
  // only once that reload has actually started.
  const needsReload =
    typeof window !== 'undefined' &&
    Boolean(convex.retired || convex.bound) &&
    storageEmpty()
  const [reloadingSignIn, setReloadingSignIn] = useState(false)
  useEffect(() => {
    if (!needsReload) return
    let active = true
    void import('@/shell/signOut/session')
      .then((m) => {
        if (active && m.reloadFreshSignIn()) setReloadingSignIn(true)
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [needsReload])
  // Whether the person was already signed in when the page opened; a
  // sign-in made here hands over to the form's own return.
  const [arrivedSignedIn, setArrivedSignedIn] = useState<boolean | null>(null)
  const [waitedLong, setWaitedLong] = useState(false)
  const [anotherAccount, setAnotherAccount] = useState(false)
  const [keptEmail, setKeptEmail] = useState('')
  const [supersededSurface, setSupersededSurface] =
    useState<SupersededSurface>('plain')
  const typedEmailRef = useRef('')
  const signingInHereRef = useRef(false)
  const checkOtherAccount = useCallback(
    () => hasReadableStoredAccount(convex.url),
    [convex.url]
  )
  const onEmailChange = useCallback((value: string) => {
    typedEmailRef.current = value
  }, [])
  const onSigningInChange = useCallback((active: boolean) => {
    signingInHereRef.current = active
  }, [])
  const onAnotherAccountPresent = useCallback((emailValue: string) => {
    typedEmailRef.current = emailValue
    setAnotherAccount(true)
  }, [])
  useEffect(() => {
    if (arrivedSignedIn === null && phase !== 'loading')
      setArrivedSignedIn(phase === 'signed-in')
  }, [arrivedSignedIn, phase])
  useEffect(() => {
    if (arrivedSignedIn) goBack('replace')
  }, [arrivedSignedIn, goBack])
  useEffect(() => {
    // A kept intent the sheet did not hand to this page is not this
    // sign-in's: dropped. A handed one is kept for this visit only.
    keepHandedIntent({ consume: true })
    setSupersededSurface(surfaceForIntentKind(readIntentKind()))
    const email = takeKeptSignInEmail()
    if (email) {
      typedEmailRef.current = email
      setKeptEmail(email)
    }
  }, [])
  // Another tab signs in while this /signin tab stands open: show a clear
  // choice without naming the other account or silently landing as them.
  useEffect(() => {
    if (arrivedSignedIn !== false || reloadingSignIn) return
    const sync = () => {
      if (signingInHereRef.current) return
      const present = hasReadableStoredAccount(convex.url)
      if (present) {
        // Capture any value typed before scripts attached or filled by a
        // password manager before AnotherAccountPanel replaces SignInForm.
        const liveInput = document.getElementById('signin-email')
        if (liveInput instanceof HTMLInputElement && liveInput.value)
          typedEmailRef.current = liveInput.value
      }
      setAnotherAccount((was) => {
        if (was && !present && typedEmailRef.current)
          setKeptEmail(typedEmailRef.current)
        return present
      })
    }
    const onStorage = (event: StorageEvent) => {
      if (event.storageArea !== window.localStorage) return
      if (
        event.key === null ||
        event.key ===
          `__convexAuthJWT_${convex.url.replace(/[^a-zA-Z0-9]/g, '')}`
      )
        sync()
    }
    const onVisible = () => {
      if (document.visibilityState === 'visible') sync()
    }
    const onShow = (event: PageTransitionEvent) => {
      if (event.persisted) sync()
    }
    window.addEventListener('storage', onStorage)
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('pageshow', onShow)
    return () => {
      window.removeEventListener('storage', onStorage)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('pageshow', onShow)
    }
  }, [arrivedSignedIn, reloadingSignIn, convex.url])
  useEffect(() => {
    const id = window.setTimeout(() => setWaitedLong(true), HELD_WAIT_MS)
    return () => window.clearTimeout(id)
  }, [])
  // A sign-out the server did not answer in time ended on this device only:
  // said once, here, within a minute (shell/signOut/note.ts).
  const [signedOutHere, setSignedOutHere] = useState(false)
  // And of the saved first tip it was to drop, how that stands: only here,
  // in the tab that signed out, and only while it is certain that nobody has
  // signed in.
  const [tipLeft, setTipLeft] = useState<string | null>(null)
  useEffect(() => {
    const here = takeSignedOutThisDevice()
    const tips = takeTipsLeft()
    setSignedOutHere(here)
    if (!here || tips.length === 0) return
    let gone = false
    let stop = () => {}
    void import('@/shell/signOut/savedTipDrop').then(
      (m) => {
        if (!gone) stop = m.followSavedTips(tips, setTipLeft)
      },
      () => {}
    )
    return () => {
      gone = true
      stop()
    }
  }, [])
  // While a held token is being checked the form is hidden (CSS reads the
  // shell's session marker), so a signed-in arrival sees no flash of it.
  const leaving = arrivedSignedIn || reloadingSignIn
  const state = leaving
    ? 'leaving'
    : phase === 'loading' && !waitedLong
      ? 'loading'
      : 'ready'
  return (
    <>
      <Heading level={1} variant="title">
        {HEADINGS[mode]}
      </Heading>
      {children}
      {signedOutHere ? (
        <Notice tone="done" live>
          {SIGNED_OUT_THIS_DEVICE}
          {tipLeft && phase === 'signed-out' ? ` ${tipLeft}` : null}
        </Notice>
      ) : null}
      <div
        className="qt-signin-page__live"
        data-state={state}
        aria-busy={state !== 'ready' || undefined}
      >
        {leaving ? null : anotherAccount ? (
          <Suspense fallback={null}>
            <AnotherAccountPanel
              destination={destination}
              signInUrl={
                typeof window === 'undefined'
                  ? '/signin'
                  : `${window.location.pathname}${window.location.search}`
              }
              typedEmail={typedEmailRef.current}
            />
          </Suspense>
        ) : (
          <>
            <SignInForm
              initialMode={initialMode}
              passkeyRegistration={passkeyRegistration}
              onModeChange={setMode}
              onSignedIn={() => goBack('push')}
              returnTo={destination}
              supersededSurface={supersededSurface}
              initialEmail={keptEmail || undefined}
              onEmailChange={onEmailChange}
              onSigningInChange={onSigningInChange}
              hasAnotherAccount={checkOtherAccount}
              onAnotherAccountPresent={onAnotherAccountPresent}
            />
          </>
        )}
      </div>
    </>
  )
}

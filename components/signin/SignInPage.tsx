'use client'

import './signin.css'
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { useRouter } from 'next/navigation'
import { Heading } from '@/system/components/Heading'
import { Notice } from '@/system/components/Notice'
import {
  SIGNED_OUT_THIS_DEVICE,
  takeSignedOutThisDevice,
} from '@/shell/signOut/note'
import { useAuthPhase } from '@/hooks/auth/useAuthPhase'
import type { AuthMode } from '@/lib/auth/authErrors'
import { leaveWhenQuiet } from '@/lib/auth/leaveWhenQuiet'
import { keepHandedIntent } from '@/lib/auth/intentStore'
import { sameSitePath } from '@/lib/auth/returnPath'
import { SignInForm } from './SignInForm'
import { goBackPlan } from './goBack'

/**
 * Goes back to `destination` once signed in. A page the build names as
 * the shell's is reached inside the app: the same client already holds the
 * new session, and no unload happens, so nothing can ask "Leave page?".
 * Anything else (a legacy page, with its own layout and client, or a path
 * the build does not name) takes a full page load. That load waits until
 * the auth library's refresh of the new token has begun and ended
 * (`leaveWhenQuiet`, which asks the page with a marked `beforeunload`),
 * since the library asks "Leave page?" while it runs. If the refresh has
 * not begun within 600 ms, or not ended within 2 s, the page leaves anyway
 * and the browser may still ask.
 */
function useGoBack(destination: string) {
  const router = useRouter()
  return useCallback(
    (how: 'push' | 'replace') => {
      const plan = goBackPlan(destination)
      if (plan.kind === 'in-app') {
        router[how](plan.target)
        return
      }
      void leaveWhenQuiet(
        () =>
          how === 'replace'
            ? window.location.replace(plan.target)
            : window.location.assign(plan.target),
        plan.limitMs,
        window,
        plan.awaitGuardMs
      )
    },
    [router, destination]
  )
}

/** How long a held session token may keep the form hidden while auth has
 * not answered; after that the form shows, so a slow backend never leaves
 * an empty page. */
export const HELD_WAIT_MS = 3_000

const HEADINGS: Record<AuthMode, string> = {
  'sign-in': 'Sign in to Quilltip',
  create: 'Create your account',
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
  initialMode,
  passkeyRegistration,
  children,
}: {
  returnTo: string
  initialMode: AuthMode
  /** Whether passkeys can be made here, read on the server. */
  passkeyRegistration?: boolean
  children?: ReactNode
}) {
  const phase = useAuthPhase()
  const destination = sameSitePath(returnTo)
  const goBack = useGoBack(destination)
  const [mode, setMode] = useState<AuthMode>(initialMode)
  // Whether the person was already signed in when the page opened; a
  // sign-in made here hands over to the form's own return.
  const [arrivedSignedIn, setArrivedSignedIn] = useState<boolean | null>(null)
  const [waitedLong, setWaitedLong] = useState(false)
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
  }, [])
  useEffect(() => {
    const id = window.setTimeout(() => setWaitedLong(true), HELD_WAIT_MS)
    return () => window.clearTimeout(id)
  }, [])
  // A sign-out the server did not answer in time ended on this device only:
  // said once, here, within a minute (shell/signOut/note.ts).
  const [signedOutHere, setSignedOutHere] = useState(false)
  useEffect(() => setSignedOutHere(takeSignedOutThisDevice()), [])
  // While a held token is being checked the form is hidden (CSS reads the
  // shell's session marker), so a signed-in arrival sees no flash of it.
  const state = arrivedSignedIn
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
        </Notice>
      ) : null}
      <div
        className="qt-signin-page__live"
        data-state={state}
        aria-busy={state !== 'ready' || undefined}
      >
        {arrivedSignedIn ? null : (
          <>
            <SignInForm
              initialMode={initialMode}
              passkeyRegistration={passkeyRegistration}
              onModeChange={setMode}
              onSignedIn={() => goBack('push')}
              returnTo={destination}
            />
          </>
        )}
      </div>
    </>
  )
}

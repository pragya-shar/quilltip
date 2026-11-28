'use client'

import './signin.css'
import { useEffect, useState } from 'react'
import { Button } from '@/system/components/Button'
import { TestnetNote } from '@/system/components/TestnetNote'
import { useAuthPhase } from '@/hooks/auth/useAuthPhase'
import type { AuthMode } from '@/lib/auth/authErrors'
import { sameSitePath } from '@/lib/auth/returnPath'
import { SignInForm } from './SignInForm'

/**
 * The /signin page's working part: the same form as the sheet. After a
 * sign-in it goes back to the page the person came from (a same-site path
 * only), with a full page load so a page from either layout gets the new
 * session; that page shows any kept intent ready, and acts on nothing.
 * Someone who arrives already signed in is told so, with a way on.
 */
export function SignInPage({
  returnTo,
  initialMode,
}: {
  returnTo: string
  initialMode: AuthMode
}) {
  const phase = useAuthPhase()
  const destination = sameSitePath(returnTo)
  // Whether the person was already signed in when the page opened; a
  // sign-in made here hands over to the form's own return.
  const [arrivedSignedIn, setArrivedSignedIn] = useState<boolean | null>(null)
  useEffect(() => {
    if (arrivedSignedIn === null && phase !== 'loading')
      setArrivedSignedIn(phase === 'signed-in')
  }, [arrivedSignedIn, phase])
  if (arrivedSignedIn)
    return (
      <div className="qt-signin-page__live qt-signin">
        <p className="qt-signin__status">You are signed in.</p>
        <Button variant="primary" href={destination}>
          Continue
        </Button>
      </div>
    )
  return (
    <div className="qt-signin-page__live">
      <SignInForm
        initialMode={initialMode}
        onSignedIn={() => window.location.assign(destination)}
        returnTo={destination}
      />
      <TestnetNote />
    </div>
  )
}

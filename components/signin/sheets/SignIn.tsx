'use client'

import '../signin.css'
import { useEffect, useMemo, useState } from 'react'
import type { SheetBodyProps } from '@/shell/sheets/types'
import { clearIntent, parseIntent, saveIntent } from '@/lib/auth/intent'
import { withFragment } from '@/lib/auth/returnPath'
import { surfaceForIntentKind } from '@/lib/auth/supersededCopy'
import { lead, publishesOnCreate } from './signInLead'
import { SignInForm } from '../SignInForm'

export type SignInProps =
  | { intent?: unknown; mode?: 'sign-in' | 'create' }
  | null
  | undefined

/**
 * The sign-in sheet (declared in shell/sheets/signin.ts; any surface opens
 * it with `openSignIn(intent)`). It keeps what the person was doing for
 * after sign-in, shows it at the top, signs in or creates an account, and
 * closes, leaving them where they were. It never acts on the intent, with
 * one exception it says on the sheet: a newcomer's publish that carries a
 * name and link is published when the account is created here. A tip
 * needs its own press afterwards.
 */
export default function SignInBody({
  props,
  close,
  open,
  openingKey,
}: SheetBodyProps<SignInProps>) {
  const intent = useMemo(() => {
    try {
      return parseIntent(props?.intent)
    } catch {
      // A value whose reading throws is no intent.
      return null
    }
  }, [props])
  useEffect(() => {
    if (intent) {
      saveIntent(intent)
      return
    }
    // Opened without an intent: an older one kept in this tab is not this
    // sign-in's, and is dropped.
    clearIntent()
    // A caller that built its intent by hand: the person still signs in,
    // without it; the caller's mistake is said where its author looks.
    if (props?.intent)
      console.error(
        'openSignIn: that intent is not valid. Build it with tipIntent, keepIntent, publishIntent, followIntent or draftIntent from lib/auth/intent.'
      )
  }, [intent, props])
  const [mode, setMode] = useState<'sign-in' | 'create'>(
    () =>
      props?.mode ?? (intent && intent.kind !== 'draft' ? 'create' : 'sign-in')
  )
  const line = intent && 'passage' in intent ? intent.passage : null
  const words = lead(intent, mode)
  return (
    <div className="qt-signin-sheet">
      {line ? (
        <p className="qt-signin-sheet__line">
          <span>{line.text}</span>
        </p>
      ) : null}
      {words ? <p className="qt-signin-sheet__lead">{words}</p> : null}
      <SignInForm
        key={openingKey}
        open={open}
        idPrefix="signin-sheet"
        // Opened from an act (a tip, a keep, a follow, a publish), the
        // person is most likely new: the sheet starts with creating an
        // account. Opened plainly, or to save a draft whose session ended,
        // it starts with signing in.
        initialMode={mode}
        onModeChange={setMode}
        createLabel={
          publishesOnCreate(intent) ? 'Create account and publish' : undefined
        }
        supersededSurface={surfaceForIntentKind(intent?.kind)}
        onSignedIn={close}
        returnTo={withFragment(
          `${window.location.pathname}${window.location.search}`,
          window.location.hash
        )}
      />
    </div>
  )
}

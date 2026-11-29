'use client'

import { useEffect, useRef, useState } from 'react'
import { Button } from '@/system/components/Button'
import { Notice } from '@/system/components/Notice'
import { loadSignOutFlow, warmSignOutFlowWhenIdle } from './loadSignOutFlow'
import {
  endOnThisDevice,
  noteSignedOutThisDevice,
  UNVERIFIED_SIGN_OUT,
} from './thisDevice'
import type { SignOutWarning } from './types'
import { useSignOutViewer } from './viewer'

type Flow = Awaited<ReturnType<typeof loadSignOutFlow>>

type SignOutControlProps = {
  /** Convex Auth's `useAuthActions().signOut`. */
  signOut: () => Promise<void>
  /** After the sign-out, where the surface goes next. */
  onSignedOut?: () => void
  /** The packages' warnings by default (shell/signOut/<package>.ts). */
  warnings?: readonly SignOutWarning[]
  limitMs?: number
  /** The button's weight: secondary by default; quiet where another
   * action on the screen must lead (the confirm sheet's "Not you?"). */
  variant?: 'secondary' | 'quiet'
}

/**
 * Sign out, asking first when a package says sign-out would strand
 * something: the dialog shows each sentence once, with "Sign out anyway"
 * and "Stay". With nothing to say it signs out at once. Each check gets
 * the signed-in user's id from the shell (`SignOutViewerContext`). A
 * warning check, or the id, that fails or runs late never blocks; the
 * cleanups run after either way (`signOutHere`).
 *
 * Only the button is in a page's first load. The flow and the dialog are
 * one chunk, warmed once the page is idle and loaded on press. If it does
 * not load, the press says so, with Try again and a sign-out on this
 * device that needs neither that code nor the server (`endOnThisDevice`):
 * Sign out never does nothing.
 */
export function SignOutControl({
  signOut,
  onSignedOut,
  warnings,
  limitMs,
  variant = 'secondary',
}: SignOutControlProps) {
  const viewer = useSignOutViewer()
  // Who is signing out, asked when the sign-out starts, for the actions
  // that run before it too.
  const who = useRef<string | null>(null)
  const flow = useRef<Flow | null>(null)
  const [checking, setChecking] = useState(false)
  const [said, setSaid] = useState<string[] | null>(null)
  const [leaving, setLeaving] = useState(false)
  const [unverified, setUnverified] = useState(false)
  const [unloaded, setUnloaded] = useState(false)

  useEffect(() => warmSignOutFlowWhenIdle(), [])

  const leave = async () => {
    const loaded = flow.current
    if (!loaded) return
    setLeaving(true)
    try {
      const outcome = await loaded.leaveHere(signOut, who.current)
      if (outcome === 'unverified') {
        setUnverified(true)
        return
      }
      if (outcome === 'this-device') {
        // Ended here only: said on the sign-in page, reached with a full
        // page load so no copy of the token stays in memory.
        noteSignedOutThisDevice()
        window.location.replace('/signin')
        return
      }
      onSignedOut?.()
    } finally {
      setLeaving(false)
      setSaid(null)
    }
  }

  const start = async () => {
    setChecking(true)
    setUnverified(false)
    setUnloaded(false)
    try {
      try {
        flow.current = await loadSignOutFlow()
      } catch {
        setUnloaded(true)
        return
      }
      // Who is signing out, from the shell, for every check.
      const { userId, sentences } = await flow.current.checkSignOut(
        viewer,
        warnings,
        limitMs
      )
      who.current = userId
      if (sentences.length > 0) setSaid(sentences)
      else await leave()
    } finally {
      setChecking(false)
    }
  }

  const Dialog = flow.current?.SignOutDialog
  return (
    <>
      <Button
        variant={variant}
        loading={checking || (leaving && !said)}
        onClick={() => void start()}
      >
        Sign out
      </Button>
      {unverified ? (
        <Notice tone="failure" live>
          {UNVERIFIED_SIGN_OUT}
        </Notice>
      ) : null}
      {unloaded ? (
        <Notice
          tone="failure"
          live
          title="Sign-out did not load."
          action={
            <Button variant="secondary" onClick={() => void start()}>
              Try again
            </Button>
          }
        >
          <Button
            variant="quiet"
            onClick={() => setUnverified(!endOnThisDevice())}
          >
            Sign out on this device
          </Button>
        </Notice>
      ) : null}
      {said !== null && Dialog ? (
        <Dialog
          said={said}
          leaving={leaving}
          onLeave={() => void leave()}
          onStay={() => setSaid(null)}
        />
      ) : null}
    </>
  )
}

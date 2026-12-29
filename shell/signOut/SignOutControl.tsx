'use client'

import { useEffect, useRef, useState } from 'react'
import { Button } from '@/system/components/Button'
import { Notice } from '@/system/components/Notice'
import { loadForSignOut, warmSignOutFlowWhenIdle } from './loadSignOutFlow'
import { savedTipsHere } from './savedTipNote'
import {
  endOnThisDevice,
  signInPageOf,
  UNVERIFIED_SIGN_OUT,
} from './thisDevice'
import type { SignOutWarning } from './types'
import { useSignOutViewer } from './viewer'

type Flow = Awaited<ReturnType<typeof loadForSignOut>>

type SignOutControlProps = {
  /** Convex Auth's `useAuthActions().signOut`. */
  signOut: () => Promise<void>
  /** After the sign-out, the address the full load goes to. One that ended on
   * this device only goes to the sign-in page, and to this address only where
   * it is that page (`signInPageOf`). */
  signedOutTo?: string
  /** The gallery only, whose sign-out signs nobody out: said instead of
   * the load. */
  demo?: () => void
  /** The packages' warnings by default (shell/signOut/<package>.ts). */
  warnings?: readonly SignOutWarning[]
  limitMs?: number
  /** Whether a sign-out runs or asks here, from its press on. False again only
   * where the session can go on: the person stays, the sign-out did not load,
   * or it could not be confirmed. */
  onUnderWay?: (underWay: boolean) => void
  /** The profile can disappear while the SDK is still erasing storage. */
  onUnverified?: () => void
  initiallyUnverified?: boolean
  /** The button's weight: secondary by default; quiet where another
   * action on the screen must lead (the confirm sheet's "Not you?"). */
  variant?: 'secondary' | 'quiet'
  /** Button label ("Sign out" by default; "Sign out first" on /signin when
   * another account arrived in this browser). */
  label?: string
  /** Optional button size override. */
  size?: 'm' | 'l'
  /** Optional full-width button. */
  block?: boolean
  /** Runs synchronously right before leaving after a confirmed or device-only
   * sign-out (never called if the person chooses Stay). */
  onBeforeLeave?: () => void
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
 * not load, the press says so, with Try again and a sign-out that needs
 * none of that code (`endOnThisDevice`: the server is asked, bounded, and
 * the sign-in ends on this device either way): Sign out never does
 * nothing.
 */
export function SignOutControl({
  signOut,
  signedOutTo = '/',
  demo,
  warnings,
  limitMs,
  onUnderWay,
  onUnverified,
  initiallyUnverified = false,
  variant = 'secondary',
  label = 'Sign out',
  size,
  block,
  onBeforeLeave,
}: SignOutControlProps) {
  const viewer = useSignOutViewer()
  const button = useRef<HTMLButtonElement & HTMLAnchorElement>(null)
  const focusOnMount = useRef(initiallyUnverified)
  // Who is signing out, asked when the sign-out starts, for the actions
  // that run before it too.
  const who = useRef<string | null>(null)
  const flow = useRef<Flow | null>(null)
  const [checking, setChecking] = useState(false)
  const [said, setSaid] = useState<string[] | null>(null)
  const [leaving, setLeaving] = useState(false)
  // Signed out: the page goes next, and nothing here is for this session.
  const [left, setLeft] = useState(false)
  const [unverified, setUnverified] = useState(initiallyUnverified)
  const [unloaded, setUnloaded] = useState(false)

  useEffect(() => {
    if (focusOnMount.current) button.current?.focus({ preventScroll: true })
    return warmSignOutFlowWhenIdle()
  }, [])

  const underWay = checking || leaving || said !== null || left
  const tell = useRef(onUnderWay)
  useEffect(() => {
    tell.current = onUnderWay
  })
  useEffect(() => tell.current?.(underWay), [underWay])

  const failed = () => {
    setLeft(false)
    setUnverified(true)
    onUnverified?.()
  }

  const leave = async () => {
    const loaded = flow.current
    if (!loaded) return
    setLeaving(true)
    try {
      const outcome = await loaded.leaveHere(signOut, who.current, !!demo)
      if (outcome === 'unverified') {
        failed()
        return
      }
      if (outcome === 'this-device') {
        // Ended here only (noted by the sign-out): said on the sign-in
        // page, reached with a full page load so no copy of the token
        // stays in memory.
        onBeforeLeave?.()
        setLeft(true)
        window.location.replace(signInPageOf(signedOutTo))
        return
      }
      // The account's end is the page's end: a full load, so nothing of
      // the session stays in this page's memory or connection.
      if (demo) {
        demo()
        return
      }
      onBeforeLeave?.()
      setLeft(true)
      window.location.assign(signedOutTo)
    } catch {
      failed()
    } finally {
      setLeaving(false)
      setSaid(null)
    }
  }

  const start = async () => {
    // A sign-out already under way (here, or on this device only) is not
    // started twice.
    if (leaving) return
    setChecking(true)
    setUnverified(false)
    setUnloaded(false)
    try {
      try {
        flow.current = await loadForSignOut()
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
        ref={button}
        variant={variant}
        size={size}
        block={block}
        loading={checking || (leaving && !said)}
        onClick={() => void start()}
      >
        {label}
      </Button>
      {unverified ? (
        <Notice tone="failure" live className="qt-sign-out__notice">
          {UNVERIFIED_SIGN_OUT}
        </Notice>
      ) : null}
      {unloaded ? (
        <Notice
          tone="failure"
          live
          className="qt-sign-out__notice"
          title={
            <>
              <span className="qt-sign-out__word">Sign-out</span> did not load.
            </>
          }
          action={
            <Button
              variant="secondary"
              unavailable={leaving}
              onClick={() => void start()}
            >
              Try again
            </Button>
          }
        >
          {savedTipsHere().length > 0 ? (
            <p>
              Your saved tip is dropped when you next open Quilltip here with a
              connection.
            </p>
          ) : null}
          <Button
            variant="quiet"
            loading={leaving}
            onClick={() => {
              setLeaving(true)
              onBeforeLeave?.()
              void endOnThisDevice(signOut, undefined, signedOutTo)
                .then((ended) => {
                  if (ended) setLeft(true)
                  else failed()
                }, failed)
                .finally(() => setLeaving(false))
            }}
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

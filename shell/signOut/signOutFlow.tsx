'use client'

/**
 * The work behind the sign-out control (SignOutControl.tsx) and its
 * "Sign out?" dialog, in one chunk that is never in a page's first load:
 * the control warms it once the page is idle and loads it on press
 * (loadSignOutFlow.ts). Who is signing out, the packages' warnings, and the
 * sign-out itself (`signOutHere`, with every package's cleanups).
 */
import { useLayoutEffect, useRef } from 'react'
import { Button } from '@/system/components/Button'
import { Dialog } from '@/system/components/Dialog'
import {
  SELF_CLOSE_HOLD_MS,
  isPointerClick,
  pressedAt,
} from '@/system/pressGuard'
import { WARNING_LIMIT_MS, signOutWarnings } from './index'
import { signOutEverywhere, type SignOutOutcome } from './session'
import type { SignOutWarning } from './types'
import type { SignOutViewer } from './viewer'

/** The signed-in user's id, or null when it is not known within `limitMs`. */
async function whoIsSigningOut(
  viewer: SignOutViewer,
  limitMs: number
): Promise<string | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      viewer(),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), limitMs)
      }),
    ])
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Who is signing out and what the packages would say first, each bounded by
 * `limitMs` (WARNING_LIMIT_MS by default): a check that fails or runs late
 * says nothing and never blocks.
 */
export async function checkSignOut(
  viewer: SignOutViewer,
  warnings: readonly SignOutWarning[] | undefined,
  limitMs: number | undefined
): Promise<{ userId: string | null; sentences: string[] }> {
  const limit = limitMs ?? WARNING_LIMIT_MS
  const userId = await whoIsSigningOut(viewer, limit)
  const sentences = await signOutWarnings(warnings, limit, { userId })
  return { userId, sentences }
}

/** Signs out through the shell's one sign-out, the cleanups after. The
 * gallery's sign-out (`demo`) signs nobody out, and leaves the page as it
 * is. */
export function leaveHere(
  signOut: () => Promise<void>,
  userId: string | null,
  demo = false
): Promise<SignOutOutcome> {
  return demo
    ? signOutEverywhere(signOut, userId, undefined, undefined, () => {})
    : signOutEverywhere(signOut, userId)
}

/**
 * A button that takes no pointer's press for a second after it comes.
 *
 * "Sign out anyway" acts on the press, and the question comes when the checks
 * have answered, not when the person chose: two checks of up to
 * `WARNING_LIMIT_MS` each after the press on "Sign out", and this code's load
 * on first use. A second tap, or one made because nothing seemed to happen,
 * would answer a question nobody has read. A key's press and an assistive
 * one are taken at once, and so is every press on "Stay" and on Close.
 */
function useHeldAsItComes<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  useLayoutEffect(() => {
    const until = performance.now() + SELF_CLOSE_HOLD_MS
    const swallow = (event: MouseEvent) => {
      // The press's own time: a busy page can handle it after the hold.
      const at = pressedAt(event)
      const { target, detail } = event
      if (at >= until || !(target instanceof Node)) return
      if (!ref.current?.contains(target)) return
      const pointerType = (event as Partial<PointerEvent>).pointerType
      if (!isPointerClick({ target, detail, pointerType }, at)) return
      event.preventDefault()
      event.stopImmediatePropagation()
    }
    window.addEventListener('click', swallow, true)
    return () => window.removeEventListener('click', swallow, true)
  }, [])
  return ref
}

/**
 * "Sign out?" with what sign-out would strand, once each sentence, and
 * "Sign out anyway" or "Stay".
 */
export function SignOutDialog({
  said,
  leaving,
  onLeave,
  onStay,
}: {
  said: readonly string[]
  leaving: boolean
  onLeave: () => void
  onStay: () => void
}) {
  const anyway = useHeldAsItComes<HTMLButtonElement & HTMLAnchorElement>()
  return (
    <Dialog
      open
      onClose={onStay}
      role="alertdialog"
      title="Sign out?"
      description={said.join(' ')}
      actions={
        <>
          <Button
            ref={anyway}
            variant="danger"
            loading={leaving}
            onClick={onLeave}
          >
            Sign out anyway
          </Button>
          <Button variant="secondary" onClick={onStay}>
            Stay
          </Button>
        </>
      }
    />
  )
}

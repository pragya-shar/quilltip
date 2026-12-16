'use client'

/**
 * The work behind the sign-out control (SignOutControl.tsx) and its
 * "Sign out?" dialog, in one chunk that is never in a page's first load:
 * the control warms it once the page is idle and loads it on press
 * (loadSignOutFlow.ts). Who is signing out, the packages' warnings, and the
 * sign-out itself (`signOutHere`, with every package's cleanups).
 */
import { Button } from '@/system/components/Button'
import { Dialog } from '@/system/components/Dialog'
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
  return (
    <Dialog
      open
      onClose={onStay}
      role="alertdialog"
      title="Sign out?"
      description={said.join(' ')}
      actions={
        <>
          <Button variant="danger" loading={leaving} onClick={onLeave}>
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

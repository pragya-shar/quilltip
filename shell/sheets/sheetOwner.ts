import { useContext, useLayoutEffect, useRef, useState } from 'react'
import {
  AuthSessionContext,
  PrivateView,
  VisiblePair,
} from '@/lib/auth/privateView'
import { SELF_CLOSE_HOLD_MS, holdPresses } from '@/system/pressGuard'

/**
 * Whose a sheet is. A sheet belongs to the account that is signed in while
 * it is open, unless its id stands here: so a new sheet is private without a
 * line of its own.
 */
const NOT_AN_ACCOUNTS: ReadonlySet<string> = new Set([
  // Open to everyone, signed in or not. They show what stands on the page
  // under them and the choice just made.
  'sign-in',
  'read-share',
  'read-no-key-tip',
  'read-wallet-tip',
  'writer-share',
  'write-wallet',
  // A person with no account opens it, and the account can come while it is
  // open. It has its own words for a sign-out (components/newcomer/flow.ts).
  'first-tip',
  // A guest can open it too. The editor covers it while the sign-in is
  // checked and closes it when the draft is not the viewer's.
  'write-publish',
  // Its "Sign out" stays to say how that sign-out ended. The screens with
  // that button name no passkey (components/you/passkeys/screens.ts).
  'you-passkeys',
])

export const belongsToAccount = (id: string) => !NOT_AN_ACCOUNTS.has(id)

/** Whether a sheet's account is here: `checked` while the page asks again
 * whether the sign-in still stands, `gone` for good once it does not. */
export type SheetOwner = 'here' | 'checked' | 'gone'

/**
 * Whether the account that a sheet belongs to is here, from the state by which
 * every private view of the page hides itself. When the account is gone, the
 * open sheet closes as by the reader's own Close: what it sent goes on, and
 * nothing is sent, cancelled or forgotten.
 */
export function useSheetOwner(
  id: string,
  open: boolean,
  close: () => void
): SheetOwner {
  const visibility = useContext(PrivateView)
  // Just signed in, and the server has not answered yet: not signed out.
  const confirming =
    useContext(AuthSessionContext)?.awaitingConfirmation ?? false
  const account = useContext(VisiblePair)?.split('|')[0]
  const [first, setFirst] = useState<string>()
  const [gone, setGone] = useState(false)
  const own = belongsToAccount(id)
  const here = visibility === 'current'
  if (own && here && account && first === undefined) setFirst(account)
  const ends =
    own &&
    (gone ||
      (visibility === 'signed-out' && !confirming) ||
      (first !== undefined && !!account && account !== first))
  if (ends && !gone) setGone(true)
  const closing = useRef(close)
  useLayoutEffect(() => {
    closing.current = close
  })
  // Before the browser draws: the sheet leaves in the same frame. The reader
  // did not choose that moment, so a press meant for the sheet, by finger or
  // by key, does nothing on the page under it (system/pressGuard, rule 6). A
  // sheet that was asked for with nobody here holds nothing. One whose code
  // was still on its way counts as open.
  const stood = useRef(false)
  useLayoutEffect(() => {
    if (!open) return
    if (!ends) stood.current = true
    else {
      if (stood.current) holdPresses(SELF_CLOSE_HOLD_MS, { keyboard: true })
      closing.current()
    }
  }, [ends, open])
  if (ends) return 'gone'
  return !own || here ? 'here' : 'checked'
}

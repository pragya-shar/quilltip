'use client'

import {
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
} from 'react'
import { PrivateView, VisiblePair } from '@/lib/auth/privateView'
import { KeptBody } from '@/shell/sheets/KeptBody'
import { SELF_CLOSE_HOLD_MS, holdPresses } from '@/system/pressGuard'
import { pressedTip } from './FirstTip'
import { ShownFirstTip } from './ShownFirstTip'

/** `checked` while nobody can say yet whose page this is, `gone` once the tip's
 * account is not here. */
type Stand = 'here' | 'checked' | 'gone'

/**
 * The first tip's sheet, private once it tells of a press that is not the one
 * that opened it: the tip under way, by its writer, its article and its
 * amount. That belongs to the account it is for. While the page asks whether
 * that sign-in still stands, nothing of it is in the page; then it is as it
 * was, and takes no press for a second (shell/sheets/KeptBody.tsx). Signed out,
 * or with another account here, the sheet closes, and what it sent goes on.
 *
 * The account the tip itself makes is its own. The page can hold that sign-in
 * a moment before the flow has heard whose it is: shown again once it has.
 */
export function OwnFirstTip(sheet: ComponentProps<typeof ShownFirstTip>) {
  const { flow, props, open, close } = sheet
  const owner = useSyncExternalStore(flow.subscribe, flow.owner, () => null)
  const visibility = useContext(PrivateView)
  const account = useContext(VisiblePair)?.split('|')[0]
  const here = visibility === 'current' ? account : undefined
  const [seen, setSeen] = useState(false)
  if (!seen && owner !== null && here === owner) setSeen(true)
  const pressed = useMemo(() => pressedTip(props), [props])
  const stands = (): Stand => {
    if (!flow.tellsOfAnother(pressed)) return 'here'
    if (visibility === 'current') {
      if (!here || here === owner) return 'here'
      return owner === null && flow.opening() ? 'checked' : 'gone'
    }
    // No account yet: the page is its reader's, as at the press.
    if (owner === null) return 'here'
    // Its own sign-in can be stored here before the page has it: only one
    // that this sheet saw, or that is not stored any more, was signed out.
    return visibility === 'signed-out' && (seen || !flow.ownerStored())
      ? 'gone'
      : 'checked'
  }
  const stand = stands()

  const [closed, setClosed] = useState(false)
  const stood = useRef(false)
  // Before the browser draws: the sheet leaves in the same frame, and a press
  // meant for it does nothing on the page under it (system/pressGuard, rule 6).
  useLayoutEffect(() => {
    if (!open || closed) return
    if (stand !== 'gone') {
      stood.current = true
      return
    }
    // A new press met an earlier one's end: that goes, and this press has its
    // own start.
    if (!stood.current && flow.forgetEnded()) return
    setClosed(true)
    if (stood.current) holdPresses(SELF_CLOSE_HOLD_MS, { keyboard: true })
    close()
  }, [open, closed, stand, flow, close])
  if (closed || stand === 'gone') return null
  return (
    <KeptBody away={stand === 'checked'}>
      <ShownFirstTip {...sheet} />
    </KeptBody>
  )
}

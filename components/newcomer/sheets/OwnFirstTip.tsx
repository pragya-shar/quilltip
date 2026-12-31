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
 * The first tip's sheet, private once it tells of a first tip: the one under
 * way, or how it ended, by its writer, its article and its amount. That belongs
 * to the account it is for, also when the next reader presses the very same
 * tip. While the page asks whether that sign-in still stands, nothing of it is
 * in the page; then it is as it was, and takes no press for a second
 * (shell/sheets/KeptBody.tsx). Signed out, or with another account here, the
 * sheet closes, and what it sent goes on. A new press gets its own start.
 *
 * The account the tip itself makes is its own. The page can hold that sign-in
 * a moment before the flow has heard whose it is. The sheet it was pressed in,
 * and the one the tip opens by itself to say what became of it, are that
 * reader's from the start: they stay as they are until an account that stood by
 * them goes. Any other opening is somebody's new press, and waits for the name.
 */
export function OwnFirstTip(sheet: ComponentProps<typeof ShownFirstTip>) {
  const { flow, props, open, close } = sheet
  const owner = useSyncExternalStore(flow.subscribe, flow.owner, () => null)
  const visibility = useContext(PrivateView)
  const account = useContext(VisiblePair)?.split('|')[0]
  const here = visibility === 'current' ? account : undefined
  const pressed = useMemo(() => pressedTip(props), [props])
  const byItself = props?.byItself === true
  const tells = flow.tellsOfAnother(null)
  const [pressedHere, setPressedHere] = useState(byItself || !tells)
  if (!pressedHere && !tells) setPressedHere(true)
  const own = pressedHere && !flow.tellsOfAnother(pressed)
  /** The account that stood by what this sheet tells. */
  const [seen, setSeen] = useState<string | null>(null)
  const stands = (): Stand => {
    if (!tells) return 'here'
    if (visibility === 'current') {
      if (!here || here === owner) return 'here'
      // Nobody said whose it is yet: the first account beside it, no other.
      const its = own && owner === null && (!seen || seen === here)
      // A sign-in under way ends with a name: this one, or not.
      if (flow.opening()) return its ? 'here' : 'checked'
      // The account opened, and got no name: the one that is here.
      return its && !flow.unconfirmed() ? 'here' : 'gone'
    }
    if (own && !seen) return 'here'
    if (visibility === 'checking') return 'checked'
    // No account yet: the page is its reader's, as at the press.
    if (owner === null) return seen ? 'gone' : 'here'
    // Its own sign-in can be stored here before the page has it: only one
    // that this sheet saw, or that is not stored any more, was signed out.
    return seen || !flow.ownerStored() ? 'gone' : 'checked'
  }
  const stand = stands()
  if (tells && here && here !== seen && stand === 'here') setSeen(here)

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
    if (!stood.current && !byItself && flow.forgetEnded()) return
    setClosed(true)
    if (stood.current) holdPresses(SELF_CLOSE_HOLD_MS, { keyboard: true })
    close()
  }, [open, closed, stand, byItself, flow, close])
  if (closed || stand === 'gone') return null
  return (
    <KeptBody away={stand === 'checked'}>
      <ShownFirstTip {...sheet} />
    </KeptBody>
  )
}

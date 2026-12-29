'use client'

import { useLayoutEffect, useState, type ReactNode } from 'react'
import { useAuthPhase } from '@/hooks/auth/useAuthPhase'
import { useBoundAccount } from '@/hooks/auth/useBoundAccount'
import { readIntent, takeIntent } from '@/lib/auth/intent'
import { Dock } from '@/shell/Dock'
import { Button } from '@/system/components/Button'
import { pressedNow, type PressedNow } from './pressedArticle'
import { CHECK_FAILED, tipWaitsFor } from './pressedTip'

/** Not public any more, or its tips are off. */
export const OFFER_GONE = 'You can no longer tip the article you chose.'
/** The smallest tip is larger now than the pressed one. */
export const OFFER_HIGHER =
  'The article you chose no longer takes a tip that small.'
/** Another reader is signed in: the offer was not theirs. */
export const OFFER_OTHER =
  'Another account is signed in now. Check the amount before you tip.'
export const OFFER_CHECKING = 'Checking the article you wanted to tip.'

/** What a signed-out press left for the dock, once its reader signed in. */
export type Offer = {
  /** The article that was pressed, also when a newer one is out: the dock
   * tips this one, and starts at `cents` at most. */
  pressed?: PressedNow & { cents: number }
  /** In the dock's place: there is nothing to tip, or not yet. Beside
   * `pressed`: once that article goes while the page is open. */
  instead?: ReactNode
  /** Why nothing came back, for the dock's note. */
  said?: ReactNode
}

const inDock = (words: string, action: ReactNode = null) => (
  <Dock className="qt-read__dock">
    <p className="qt-read__dock-line" role="status">
      {words}
    </p>
    {action}
  </Dock>
)

/** The tip that waited here, for one reader on one writer's page. `other`:
 * it was somebody else's, and is dropped. */
type Kept = { writer: string; by: string } & (
  | { state: 'checking' | 'unknown' | 'gone' | 'higher' | 'none' | 'other' }
  | { state: 'here'; pressed: PressedNow & { cents: number } }
)

/**
 * A tip a signed-out reader pressed on this page, taken back once, after
 * the sign-in that followed it (lib/auth/intent), for the reader who signed
 * in. The dock then tips the article that was pressed, at the pressed amount
 * or less, or says that it cannot: never a newer article in its place.
 * Nothing opens and nothing is sent, the reader presses again.
 *
 * It is taken only once the article is known to take that tip, or not to.
 * With no answer it stays kept: for Try again, and for a reload.
 *
 * It draws nothing itself; `onOffer` tells the dock. Null: nothing waits.
 */
export function KeptOffer({
  userId,
  waited = null,
  onOffer,
}: {
  /** The writer whose page this is. */
  userId: string
  /** The account a tip waited for on this page. When another one is here by
   * the time it is taken, there is nothing to take (lib/auth/intent). */
  waited?: string | null
  onOffer: (offer: Offer | null) => void
}) {
  const phase = useAuthPhase()
  const bound = useBoundAccount()
  const here = phase === 'signed-in' ? bound : null
  const [kept, setKept] = useState<Kept | null>(null)
  const [run, setRun] = useState(0)

  // Before the paint, as below.
  useLayoutEffect(() => {
    // Signed out: nobody's. The same reader starts anew.
    if (phase === 'signed-out') setKept(null)
    if (!here) return
    const at = window.location.pathname
    const mine = { writer: userId, by: here }
    const pressed = tipWaitsFor() === here ? readIntent() : null
    if (pressed?.kind !== 'tip' || pressed.passage) {
      // Another reader's goes now, unread (lib/auth/intent).
      takeIntent('tip', at, here)
      setKept((now) => {
        const last = now?.writer === userId ? now : null
        if (last?.by === here)
          // Asked about, and gone from this tab since: nothing waits.
          return last.state === 'checking' || last.state === 'unknown'
            ? { ...mine, state: 'none' }
            : last
        const theirs = last
          ? last.state !== 'none'
          : !!waited && waited !== here
        return { ...mine, state: theirs ? 'other' : 'none' }
      })
      return
    }
    setKept({ ...mine, state: 'checking' })
    let over = false
    const { cents } = pressed.amount
    void pressedNow(pressed.articleId, userId, cents).then((now) => {
      if (over) return
      if (!now) return setKept({ ...mine, state: 'unknown' })
      // Taken here, by the reader it waited for, or not at all.
      if (!takeIntent('tip', at, here))
        return setKept({ ...mine, state: 'none' })
      setKept(
        typeof now === 'string'
          ? { ...mine, state: now }
          : { ...mine, state: 'here', pressed: { ...now, cents } }
      )
    })
    return () => {
      over = true
    }
  }, [phase, here, userId, waited, run])

  const own =
    kept?.writer === userId && (!here || kept.by === here) ? kept : null
  // Before the paint: the dock never states another article or a larger
  // amount first.
  useLayoutEffect(() => {
    const words = {
      gone: OFFER_GONE,
      higher: OFFER_HIGHER,
      checking: OFFER_CHECKING,
    }
    // While it is not known who is here, a tip that waits is not drawn over.
    const state =
      own?.state ??
      (phase !== 'signed-out' && tipWaitsFor() ? 'checking' : 'none')
    if (state === 'none') onOffer(null)
    else if (own?.state === 'here')
      onOffer({ pressed: own.pressed, instead: inDock(OFFER_GONE) })
    else if (state === 'other')
      onOffer({ said: <span role="status">{OFFER_OTHER} </span> })
    else if (state === 'unknown')
      onOffer({
        instead: inDock(
          CHECK_FAILED,
          <Button variant="secondary" block onClick={() => setRun(run + 1)}>
            Try again
          </Button>
        ),
      })
    else if (state !== 'here') onOffer({ instead: inDock(words[state]) })
  }, [phase, own, run, onOffer])
  return null
}

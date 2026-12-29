'use client'

import {
  useLayoutEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react'
import { useAuthPhase } from '@/hooks/auth/useAuthPhase'
import { takeIntent } from '@/lib/auth/intent'
import { paymentsStore } from '@/lib/payments/store'
import { Dock } from '@/shell/Dock'

/** The article is another one now, or none: said, and nothing is kept. */
export const OFFER_GONE = 'The article you wanted to tip is no longer here.'
/** Another reader is signed in: the offer was not theirs. */
export const OFFER_OTHER =
  'Another account is signed in now. Check the amount before you tip.'

/** What a signed-out press left for the dock, once its reader signed in. */
export type Offer = {
  /** The most the tip button may start at. Null: nothing came back. */
  cents: number | null
  /** Why nothing came back, for the dock's note. */
  said: ReactNode
  /** In the dock's place, where there is no article to tip. */
  gone: ReactNode
}

/** The reader of a session pair (`user|session`). */
const readerOf = (pair: string | null) => pair?.split('|')[0]

const inDock = (words: string) => (
  <Dock className="qt-read__dock">
    <p className="qt-read__dock-line" role="status">
      {words}
    </p>
  </Dock>
)

/**
 * A tip a signed-out reader pressed on this page, taken back once, after
 * the sign-in that followed it (lib/auth/intent). Only its amount, as a
 * ceiling, and only for the same article and the reader who signed in:
 * nothing opens and nothing is sent, the reader presses again. It draws
 * nothing itself; `onOffer` tells the dock.
 */
export function KeptOffer({
  userId,
  articleId,
  waited = null,
  onOffer,
}: {
  /** The writer whose page this is. */
  userId: string
  /** The article the dock tips now; null when it has none. */
  articleId: string | null
  /** The account a tip waited for on this page. When another one is here by
   * the time it is taken, there is nothing to take (lib/auth/intent). */
  waited?: string | null
  onOffer: (offer: Offer | null) => void
}) {
  const phase = useAuthPhase()
  const session = useSyncExternalStore(
    paymentsStore.subscribe,
    () => paymentsStore.get().session,
    () => null
  )
  const [kept, setKept] = useState<{
    writer: string
    articleId: string
    cents: number
    by: string | null
  } | null>(null)
  // Before the paint, as below.
  useLayoutEffect(() => {
    if (phase !== 'signed-in') return
    // The token is written before the page says "signed in".
    paymentsStore.readSession()
    const tip = takeIntent('tip', window.location.pathname)
    if (!tip || tip.passage) return
    setKept({
      writer: userId,
      articleId: tip.articleId,
      cents: tip.amount.cents,
      by: paymentsStore.get().session,
    })
  }, [phase, userId])

  const here = kept?.writer === userId && session ? kept : null
  const same = here?.by === session
  const words = !here
    ? waited && session && waited !== readerOf(session)
      ? OFFER_OTHER
      : null
    : !same
      ? // The same reader, signed in again, chose nothing in this session.
        readerOf(here.by) === readerOf(session)
        ? null
        : OFFER_OTHER
      : here.articleId === articleId
        ? null
        : OFFER_GONE
  const cents = here && same && !words ? here.cents : null
  // Before the paint: the dock never states a larger amount first.
  useLayoutEffect(() => {
    onOffer(
      cents === null && !words
        ? null
        : {
            cents,
            said: words && <span role="status">{words} </span>,
            // With no article to tip there is no amount to check.
            gone: words === OFFER_OTHER ? null : inDock(words ?? OFFER_GONE),
          }
    )
  }, [cents, words, onOffer])
  return null
}

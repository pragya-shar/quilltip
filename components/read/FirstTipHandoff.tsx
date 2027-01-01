'use client'

import { useEffect, useRef } from 'react'
import { paymentsStore } from '@/lib/payments/store'
import type { TipController } from '@/hooks/read/payments'
import { useFirstTip, type FirstTipState } from '@/shell/firstTipState'
import { firstTip } from '@/shell/firstTip'
import type { ChosenLine } from './LineEngine'
import type { IslandArticle } from './readModel'
import { targetsShown } from './targetsShown'

/** The user the bar's session is signed in as now, or null. */
const sessionUser = () => {
  paymentsStore.readSession()
  return paymentsStore.get().session?.split('|')[0] ?? null
}

type Props = {
  article: Pick<IslandArticle, 'id'>
  /** Tells the bar the store's first tip for this article, as it changes. */
  onState: (state: FirstTipState) => void
  /** The bar's controller can send for the signed-in reader now. */
  ready: boolean
  /** The line the bar shows as chosen. */
  passage: ChosenLine | null
  /** The line a first tip was pressed on, by the store's copy of it. */
  lineOf: (state: FirstTipState) => ChosenLine | undefined
  /** The bar's controller: its target, its amount and how to set it. */
  tip: Pick<TipController, 'target' | 'amount' | 'setAmount' | 'held'>
  /** The controller can send now. */
  sendable: boolean
  /** Tipping is off on this bar (a final refusal, or the price pause). */
  off: boolean
  /** The bar's tip was refused at its press's price: nothing was signed. */
  priceStopped: boolean
  /** Sends through the bar's controller, as its own press does. */
  send: (
    line: ChosenLine | null,
    options: Parameters<TipController['tip']>[0]
  ) => void
  onHanded: () => void
  /** The bar's phase, and whether a failure is still being checked. */
  phase: string
  checking: boolean
  /** One sentence the bar says with Sent. */
  onSaid: (note: string) => void
}

/**
 * A newcomer's first tip, handed to the tip bar: mounted from the press
 * that opened the first-tip sheet, so none of it is in the page's first
 * load. It tells the bar the store's state (the bar draws "Sending").
 * Ready: sent once through the bar's controller, for exactly the line and
 * amount its press stated, then settled on Sent or a confirmed refusal.
 * Not taken when the store has let it go (`handed` false). Draws nothing.
 */
export default function FirstTipHandoff({
  article,
  onState,
  ready,
  passage: shown,
  lineOf,
  tip,
  sendable: canSend,
  off,
  priceStopped,
  send,
  onHanded,
  phase,
  checking,
  onSaid,
}: Props) {
  const newcomer = useFirstTip(article.id)
  // This bar says a first tip's end (FirstTipView's note): the store raises
  // no notice of its own while it is here.
  useEffect(() => firstTip.listen(), [])
  // The tip's own line, from this hand-off's own state: the bar learns the
  // state from this hand-off, one draw later, and meanwhile may show no
  // line at all (back on the article, nothing chosen yet).
  const passage =
    (newcomer.phase === 'opening' ||
      newcomer.phase === 'ready' ||
      newcomer.phase === 'handed') &&
    lineOf(newcomer)
      ? lineOf(newcomer)!
      : shown
  const amountCents = tip.amount?.cents ?? null
  const setAmount = tip.setAmount
  // The controller's target is the line held, and it can send. One held for a
  // session that is over cannot: the tip waits for the new session's, and ends
  // by itself as not sent when none comes (READY_WAIT_MS, shell/firstTip.ts).
  const sendable =
    !tip.held &&
    (tip.target
      ? targetsShown(tip.target, article.id, passage)
      : passage === null) &&
    canSend
  useEffect(() => onState(newcomer), [newcomer, onState])
  // Tipping off here before the tip was taken: it ends now, unsent, and
  // never waits under "Sending". A tip already taken is not touched.
  const offId =
    off && (newcomer.phase === 'opening' || newcomer.phase === 'ready')
      ? newcomer.id
      : null
  useEffect(() => {
    if (offId) firstTip.endedOff(offId)
  }, [offId])
  const sent = useRef<{
    id: string
    note: string | null
    /** The bar's button has left its idle state for it. */
    begun?: true
  } | null>(null)
  useEffect(() => {
    if (newcomer.phase !== 'ready' || !ready) return
    if (sent.current?.id === newcomer.id) return
    const line = newcomer.passage
    const sameAsShown = line
      ? passage?.text === line.text &&
        passage.startOffset === line.startOffset &&
        passage?.endOffset === line.endOffset
      : passage === null
    const store = Promise.resolve(firstTip)
    // Another line, or this bar signed in as another user (a sign-in in
    // another tab): this tip is not sent from here, and the bar says so.
    // No user known for the account: not sent from here either.
    const otherUser = !newcomer.account || sessionUser() !== newcomer.account
    if (!sameAsShown || otherUser) {
      void store.then((firstTip) => firstTip.dropped(newcomer.id))
      return
    }
    // The controller's amount first; this runs again once it is set.
    if (amountCents !== newcomer.amount.cents) {
      setAmount(newcomer.amount.cents)
      return
    }
    if (!sendable) return
    const { id, note, priceUsd, first, pressedAt } = newcomer
    const { steady = null, seenRevision = null } = newcomer
    // No press price: never handed, nothing signed; it ends as not sent.
    if (!priceUsd) {
      void store.then((firstTip) => firstTip.endedOff(id))
      return
    }
    void store.then((firstTip) => {
      // False when the store let it go, or an earlier run took it.
      if (!firstTip.handed(id)) return
      sent.current = { id, note: note ?? null }
      performance.mark('qt:first-tip:handed')
      onHanded()
      // At the press's price: a price that moved while the account opened
      // is refused by the signer, never signed at the new price. Under the
      // gift ask's request, only if the bar's tip is that same tip. With the
      // time of the press: the signature is the last to ask how old it is.
      // It waited, for its account or its key.
      send(passage, {
        pressPriceUsd: priceUsd,
        ...(first ? { first } : {}),
        ...{ at: pressedAt, steady, seenRevision, waited: true },
      })
    })
    // `send` and `setAmount` read the bar's current controller.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [newcomer, ready, amountCents, sendable])
  // A tip sent here ends an earlier first tip's "not sent" for this
  // reader: no bar says it again.
  useEffect(() => {
    if (phase === 'sent') firstTip.tipSent()
  }, [phase])
  useEffect(() => {
    const handed = sent.current
    if (!handed) return
    // Settled on Sent or a confirmed refusal. An outcome still being
    // checked keeps the hold; the store ends it at HANDED_LIMIT_MS.
    const refused = phase === 'failed' && !checking
    // Or once the button is free again: the press was let go (`dropped`,
    // lib/payments/tip-machine.ts), or its session is over. Idle before it
    // began is only the moment between the hand-over and the send.
    const over = phase === 'idle' && !!handed.begun
    if (phase !== 'idle') handed.begun = true
    if (phase !== 'sent' && !refused && !over) return
    // Refused at its press's price: not sent, not charged, said so; the
    // account stays ready, and the next press is an ordinary one.
    if (refused && priceStopped) firstTip.notSigned(handed.id)
    else firstTip.settled(handed.id)
    if (phase === 'sent') performance.mark('qt:first-tip:sent')
    if (phase === 'sent' && handed.note) onSaid(handed.note)
    sent.current = null
    // `onSaid` sets the bar's sentence.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, checking, priceStopped])
  return null
}

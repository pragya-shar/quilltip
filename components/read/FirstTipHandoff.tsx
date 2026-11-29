'use client'

import { useEffect, useRef } from 'react'
import {
  TipControl,
  type TipControlProps,
} from '@/system/components/TipControl'
import type { FirstTipState } from '@/shell/firstTipState'
import type { ChosenLine } from './LineEngine'

type Props = {
  /** The store's first tip for this article (never idle here). */
  newcomer: FirstTipState
  /** The bar's controller can send for the signed-in reader now. */
  ready: boolean
  /** The line the bar shows as chosen. */
  passage: ChosenLine | null
  /** The controller's amount, in cents. */
  amountCents: number | null
  setAmount: (cents: number) => void
  /** The controller's target matches the line, and it can send. */
  sendable: boolean
  /** Sends through the bar's controller, as its own press does. */
  send: (line: ChosenLine | null) => void
  onHanded: () => void
  /** The bar's phase, and whether a failure is still being checked. */
  phase: string
  checking: boolean
  /** One sentence the bar says with Sent. */
  onSaid: (note: string) => void
}

/**
 * A newcomer's first tip, handed to the tip bar: loaded only once a first
 * tip exists on this article, so none of it is in the page's first load.
 * Ready: sent once through the bar's controller, for exactly the line and
 * amount its press stated, then settled on Sent or a confirmed refusal.
 * Not taken when the store has let it go (`handed` false). Draws nothing.
 */
export default function FirstTipHandoff({
  newcomer,
  ready,
  passage,
  amountCents,
  setAmount,
  sendable,
  send,
  onHanded,
  phase,
  checking,
  onSaid,
}: Props) {
  const sent = useRef<{ id: string; note: string | null } | null>(null)
  useEffect(() => {
    if (newcomer.phase !== 'ready' || !ready) return
    if (sent.current?.id === newcomer.id) return
    const line = newcomer.passage
    const sameAsShown = line
      ? passage?.startOffset === line.startOffset &&
        passage?.endOffset === line.endOffset
      : passage === null
    // The first tip's rules are loaded already: they wrote this state.
    const store = import('@/shell/firstTip').then((m) => m.firstTip)
    if (!sameAsShown) {
      void store.then((firstTip) => firstTip.dropped(newcomer.id))
      return
    }
    // The controller's amount first; this runs again once it is set.
    if (amountCents !== newcomer.amount.cents) {
      setAmount(newcomer.amount.cents)
      return
    }
    if (!sendable) return
    const { id, note } = newcomer
    void store.then((firstTip) => {
      // False when the store let it go, or an earlier run took it.
      if (!firstTip.handed(id)) return
      sent.current = { id, note: note ?? null }
      onHanded()
      send(passage)
    })
    // `send` and `setAmount` read the bar's current controller.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [newcomer, ready, amountCents, sendable])
  useEffect(() => {
    const handed = sent.current
    if (!handed) return
    // Settled on Sent or a confirmed refusal. An outcome still being
    // checked keeps the hold; the store ends it at HANDED_LIMIT_MS.
    const refused = phase === 'failed' && !checking
    if (phase !== 'sent' && !refused) return
    void import('@/shell/firstTip').then((m) => m.firstTip.settled(handed.id))
    if (phase === 'sent' && handed.note) onSaid(handed.note)
    sent.current = null
    // `onSaid` sets the bar's sentence.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, checking])
  return null
}

/** The bar while a first tip's account opens: taken, not sent. */
export function FirstTipOpening({
  amount,
  detail,
  passage,
  recipient,
  recipientFirstName,
}: {
  amount: NonNullable<TipControlProps['amount']>
  detail: string
  passage: boolean
  recipient: string
  recipientFirstName?: string
}) {
  return (
    <TipControl
      state={{ phase: 'other', words: 'Sending', amount, busy: true, detail }}
      amount={amount}
      amounts={[]}
      onAmountChange={() => {}}
      onTip={() => {}}
      recipient={recipient}
      recipientFirstName={recipientFirstName}
      target={passage ? 'passage' : 'article'}
      allowOther={false}
    />
  )
}

'use client'

import { Button } from '@/system/components/Button'
import { Spinner } from '@/system/components/Spinner'
import type { WalletTipPhase } from '@/lib/walletTip/flow'
import type { WalletRow } from '@/lib/walletTip/services'
import { WORDS } from '@/lib/walletTip/words'
import type { WithoutWallet } from '../walletTip'
import { WalletChooseStep } from './WalletChooseStep'
import type { Shown } from './PasskeyHere'

/** Base units as testnet XLM, at most 7 decimals, without trailing zeros. */
export function xlmOf(baseUnits: string): string {
  const padded = baseUnits.padStart(8, '0')
  const fraction = padded.slice(-7).replace(/0+$/, '')
  const whole = padded.slice(0, -7)
  return fraction ? `${whole}.${fraction}` : whole
}

/** A step under way: a spinner, the words, and one line under them. */
function waiting(words: string, fine?: string) {
  return (
    <>
      <p className="qt-add__body qt-add__status">
        <Spinner /> {words}
      </p>
      {fine ? <p className="qt-add__fine">{fine}</p> : null}
    </>
  )
}

/** An end with nothing more to do here: its words and Done. */
function ended(words: string, close: () => void) {
  return (
    <>
      <p className="qt-add__body">{words}</p>
      <Button variant="secondary" block onClick={close}>
        {WORDS.done}
      </Button>
    </>
  )
}

/**
 * The wallet tip sheet's state: the wallet choice, a step under way, or
 * the end. Sent only for a receipt the server verified.
 */
export function WalletTipBody({
  phase,
  writerName,
  load,
  onChoose,
  withoutWallet = null,
  shown,
  close,
}: {
  phase: WalletTipPhase
  writerName: string
  load: () => Promise<WalletRow[]>
  onChoose: (row: WalletRow) => void
  /** The tip without a wallet, where the bar offers it. */
  withoutWallet?: WithoutWallet | null
  /** The tip this sheet shows: the tip without a wallet is bound to it. */
  shown: Shown
  close: () => void
}) {
  switch (phase.phase) {
    case 'loading':
      return waiting('Checking your wallet.')
    case 'choose':
      return (
        <>
          {phase.note ? <p className="qt-add__body">{phase.note}</p> : null}
          <WalletChooseStep
            load={load}
            onChoose={onChoose}
            pendingId={phase.connecting}
            withoutWallet={withoutWallet}
            shown={shown}
            close={close}
          />
        </>
      )
    case 'preparing':
      return waiting(WORDS.preparing)
    case 'approve':
      return waiting(WORDS.approve, WORDS.approveFine)
    case 'sending':
      return waiting(WORDS.sending, WORDS.sendingFine)
    case 'waiting':
      return waiting(WORDS.waiting, WORDS.waitingFine)
    case 'sent': {
      const paid = phase.receipt.paid
      return (
        <>
          <p className="qt-add__body" data-sent="">
            {WORDS.sent(writerName || phase.receipt.writerName)}
          </p>
          {paid ? (
            <p className="qt-add__fine">
              {xlmOf(paid.gross)} testnet XLM: {xlmOf(paid.net)} to the writer,{' '}
              {xlmOf(paid.fee)} to Quilltip.
            </p>
          ) : null}
          <p className="qt-add__fine">{WORDS.sentFine}</p>
          <Button variant="primary" block onClick={close}>
            {WORDS.done}
          </Button>
        </>
      )
    }
    case 'cancelled':
      return ended(WORDS.cancelled, close)
    case 'not-sent':
      return ended(phase.message, close)
    case 'review':
      return ended(phase.message, close)
  }
}

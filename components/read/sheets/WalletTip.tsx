'use client'

import '../../pocket/money/addMoney.css'
import { useSyncExternalStore } from 'react'
import { PassageMark } from '@/system/components/PassageMark'
import { Prose } from '@/system/components/Prose'
import { WalletChoice } from '@/components/pocket/money/WalletChoice'
import type { SheetBodyProps } from '@/shell/sheets/types'
import { TESTNET, WORDS, amountLine } from '@/lib/walletTip/words'
import type { WalletTipProps } from '../walletTip'
import { walletTip } from '../walletTipStore'

/**
 * Which wallet pays: Tip from wallet's one sheet, opened by a press on the
 * tip bar when no wallet is connected here. The reader's choice connects it
 * and asks it for the one approval; the sheet closes, and the bar says the
 * rest. Closing it sends nothing. A lazily loaded sheet body
 * (shell/sheets/read.ts).
 */
export default function WalletTip({
  props,
  close,
}: SheetBodyProps<WalletTipProps>) {
  const now = useSyncExternalStore(
    walletTip.subscribe,
    walletTip.get,
    walletTip.get
  )
  const choice = now?.phase.phase === 'choose' ? now.phase : null
  return (
    <div className="qt-add" data-wallet-tip="choose">
      {props.line ? (
        <Prose variant="line">
          <p>
            <PassageMark state="chosen">{props.line.text}</PassageMark>
          </p>
        </Prose>
      ) : null}
      <p className="qt-add__lead">
        {amountLine(props.amountDisplay)} to {props.writerName}
      </p>
      <div className="qt-add__content">
        {/* Mounted empty, so a connection that did not happen is said. */}
        <p className="qt-add__body" role="status">
          {choice?.note}
        </p>
        <WalletChoice
          title={WORDS.choose}
          load={walletTip.wallets}
          onChoose={walletTip.choose}
          onNoWallet={close}
          pendingId={choice?.connecting ?? null}
          note={WORDS.chooseNote}
        />
      </div>
      <p className="qt-add__foot">{TESTNET}</p>
    </div>
  )
}

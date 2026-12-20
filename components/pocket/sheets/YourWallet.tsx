'use client'

import '../money/addMoney.css'
import type { SheetBodyProps } from '@/shell/sheets/types'
import type { WalletSheetProps } from '../sheetIds'
import { TESTNET_FOOT } from '@/lib/addMoney/words'
import { EarningsWalletFlow } from '../money/EarningsWalletFlow'
import { useAddMoneyServices } from '../money/services'

/**
 * The writer's earnings wallet sheet (declared in shell/sheets/pocket.ts as
 * `WALLET_SHEET`): confirm the wallet earnings go to, or replace it. Opened
 * from "Your earnings" and from an article's tips step on the write desk,
 * which it returns to on close. It loads the wallet services with it, so
 * the wallet kit and the Stellar client never reach a first load. The
 * testnet line shows from the first frame, before anything has loaded.
 */
export default function YourWalletSheet({
  props,
  close,
}: SheetBodyProps<WalletSheetProps>) {
  const loaded = useAddMoneyServices()
  if (loaded.status !== 'ready')
    return (
      <div className="qt-add" data-sheet="pocket-wallet">
        {loaded.status === 'failed' ? (
          <p className="qt-add__body">
            This did not load. Check your connection, then try again. Your
            earnings are safe.
          </p>
        ) : (
          <p className="qt-add__body qt-add__status" role="status">
            Checking your account.
          </p>
        )}
        <p className="qt-add__foot">{TESTNET_FOOT}</p>
      </div>
    )
  return (
    <EarningsWalletFlow
      services={loaded.services}
      close={close}
      from={props?.from ?? 'pocket'}
    />
  )
}

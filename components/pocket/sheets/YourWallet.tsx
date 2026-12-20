'use client'

import '../money/addMoney.css'
import type { SheetBodyProps } from '@/shell/sheets/types'
import type { WalletSheetProps } from '../sheetIds'
import { EarningsWalletFlow } from '../money/EarningsWalletFlow'
import { useAddMoneyServices } from '../money/services'

/**
 * The writer's earnings wallet sheet (declared in shell/sheets/pocket.ts as
 * `WALLET_SHEET`): confirm the wallet earnings go to, or replace it. Opened
 * from "Your earnings" and from an article's tips step on the write desk,
 * which it returns to on close. It loads the wallet services with it, so
 * the wallet kit and the Stellar client never reach a first load.
 */
export default function YourWalletSheet({
  props,
  close,
}: SheetBodyProps<WalletSheetProps>) {
  const loaded = useAddMoneyServices()
  if (loaded.status === 'failed')
    return (
      <p className="qt-add__body">
        This did not load. Check your connection, then try again. Your earnings
        are safe.
      </p>
    )
  if (loaded.status === 'loading')
    return (
      <p className="qt-add__body qt-add__status" role="status">
        Checking your account.
      </p>
    )
  return (
    <EarningsWalletFlow
      services={loaded.services}
      close={close}
      from={props?.from ?? 'pocket'}
    />
  )
}

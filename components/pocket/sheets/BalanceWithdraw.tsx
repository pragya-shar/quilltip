'use client'

import '../money/addMoney.css'
import { useState } from 'react'
import type { SheetBodyProps } from '@/shell/sheets/types'
import { BalanceWithdrawFlow } from '../money/BalanceWithdrawFlow'
import { useAddMoneyServices } from '../money/services'

/**
 * The reader's balance withdrawal sheet (declared in shell/sheets/pocket.ts
 * as `BALANCE_WITHDRAW_SHEET`): a closing balance, once unlocked, back to
 * the reader's own wallet. It loads the wallet services with it, so the
 * wallet kit and the Stellar client never reach a first load. Not the
 * writer's earnings withdrawal (./Withdraw.tsx).
 */
export default function BalanceWithdrawSheet({
  close,
}: SheetBodyProps<unknown>) {
  const loaded = useAddMoneyServices()
  // Whether this sheet opened by saying "Checking your balance." while the
  // services loaded: the flow then does not say it again.
  const [saidLoading] = useState(() => loaded.status === 'loading')
  if (loaded.status === 'failed')
    return (
      <p className="qt-add__body">
        Withdrawing did not load. Check your connection, then try again. Your
        balance is safe.
      </p>
    )
  if (loaded.status === 'loading')
    return (
      <p className="qt-add__body qt-add__status" role="status">
        Checking your balance.
      </p>
    )
  return (
    <BalanceWithdrawFlow
      services={loaded.services}
      close={close}
      loadingSaid={saidLoading}
    />
  )
}

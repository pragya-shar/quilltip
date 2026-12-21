'use client'

import '../money/addMoney.css'
import { useState } from 'react'
import type { SheetBodyProps } from '@/shell/sheets/types'
import type { BalanceWithdrawProps } from '../sheetIds'
import { BalanceWithdrawFlow } from '../money/BalanceWithdrawFlow'
import { StartWithdrawalFlow } from '../money/StartWithdrawalFlow'
import { useAddMoneyServices } from '../money/services'

/**
 * The reader's balance withdrawal sheet (declared in shell/sheets/pocket.ts
 * as `BALANCE_WITHDRAW_SHEET`), in two steps that happen 3 days apart:
 * opened with `{ start: true }`, it starts the withdrawal of an open
 * balance; otherwise it withdraws a closing balance, once unlocked, to the
 * reader's own wallet. It loads the wallet services with it, so the wallet
 * kit and the Stellar client never reach a first load. Not the writer's
 * earnings withdrawal (./Withdraw.tsx).
 */
export default function BalanceWithdrawSheet({
  props,
  close,
}: SheetBodyProps<BalanceWithdrawProps>) {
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
  return props?.start ? (
    <StartWithdrawalFlow
      services={loaded.services}
      close={close}
      loadingSaid={saidLoading}
    />
  ) : (
    <BalanceWithdrawFlow
      services={loaded.services}
      close={close}
      loadingSaid={saidLoading}
      practice={props?.practice ?? null}
    />
  )
}

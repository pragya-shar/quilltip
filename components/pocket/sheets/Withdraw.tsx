'use client'

import '../pocket.css'
import { useEffect, useState } from 'react'
import { TestnetNote } from '@/system/components/TestnetNote'
import type { SheetBodyProps } from '@/shell/sheets/types'
import { sheetStack } from '@/shell/sheetStack'
import { usePocketSource } from '@/lib/pocket/source'
import { usePocketWithdrawal } from '@/lib/pocket/withdrawalSource'
import {
  LONG_CHECK_MS,
  shortenWithdrawalAddress,
  withdrawalMoney,
  withdrawalView,
} from '@/lib/pocket/withdrawal'
import { MoneyActPanel } from '../MoneyActPanel'
import { WithdrawFigure } from '../WithdrawFigure'

export default function WithdrawBody({
  close,
  openingKey,
}: SheetBodyProps<unknown>) {
  const source = usePocketSource()
  const earnings = source.useEarnings()
  const withdrawal = usePocketWithdrawal(source, earnings)
  const status = withdrawal?.status
  const checkingJob = status?.state === 'checking' ? status.jobId : null
  const [longCheck, setLongCheck] = useState<typeof checkingJob>(null)
  useEffect(() => {
    if (!checkingJob) return
    const timer = window.setTimeout(
      () => setLongCheck(checkingJob),
      LONG_CHECK_MS
    )
    return () => window.clearTimeout(timer)
  }, [checkingJob])

  const view = withdrawalView(
    status,
    Boolean(checkingJob && longCheck === checkingJob)
  )
  const ready = status?.state === 'ready'
  const receipt = withdrawal?.receipt
  const message = receipt
    ? `Received. ${receipt.display} is in your wallet.`
    : view.message
  const amount = ready ? status.amountBaseUnits : null
  const isCurrentOpening = () =>
    sheetStack.get().some((entry) => entry.key === openingKey && entry.open)

  return (
    <div className="qt-pocket__sheet">
      <MoneyActPanel
        action={view.action}
        message={message}
        announcement={
          receipt?.spoken
            ? `Received. ${receipt.spoken} is in your wallet.`
            : undefined
        }
        busy={
          status?.state === 'sending' ||
          status?.state === 'checking' ||
          status?.state === 'still_checking'
        }
        failed={status?.state === 'not_sent'}
        onAction={
          view.action === 'Done'
            ? close
            : () => void withdrawal?.start(isCurrentOpening)
        }
      >
        {ready ? (
          <>
            <WithdrawFigure
              money={withdrawalMoney(earnings, amount)}
              token={amount ? source.format.token(amount) : null}
              size="l"
            />
            {status.address ? (
              <p className="qt-pocket__plain">
                To your wallet {shortenWithdrawalAddress(status.address)} on
                Stellar testnet. Quilltip pays the network fee.
              </p>
            ) : null}
            <p className="qt-pocket__plain">
              Withdraws everything that has arrived.
            </p>
          </>
        ) : null}
      </MoneyActPanel>
      {amount || receipt ? <TestnetNote /> : null}
    </div>
  )
}

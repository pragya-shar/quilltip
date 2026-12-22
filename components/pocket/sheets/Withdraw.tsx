'use client'

import '../pocket.css'
import { useEffect, useRef, useState } from 'react'
import { TestnetNote } from '@/system/components/TestnetNote'
import type { SheetBodyProps } from '@/shell/sheets/types'
import { sheetStack } from '@/shell/sheetStack'
import { usePocketSource } from '@/lib/pocket/source'
import { usePocketWithdrawal } from '@/lib/pocket/withdrawalSource'
import {
  LONG_CHECK_MS,
  shortenWithdrawalAddress,
  walletCollect,
  withdrawalMoney,
  withdrawalView,
} from '@/lib/pocket/withdrawal'
import { EARNINGS_PAID_IN_XLM } from '../copy'
import { MoneyActPanel } from '../MoneyActPanel'
import { WithdrawFigure } from '../WithdrawFigure'
import { ClaimSheet } from '../money/ClaimSheet'

/** A source that does not say: a wallet account. */
const walletAccount = () => false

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

  // Quilltip's withdrawal off, a classic wallet account: the writer's own
  // wallet withdraws (`Tab.claim`). Once chosen, the sheet keeps it, so a
  // claim on its way is never swapped for another view; the press asks
  // again whether Quilltip's withdrawal is still off.
  const usePasskeyAccount = source.usePasskeyAccount ?? walletAccount
  const profile = usePasskeyAccount()
  const wallet = withdrawal?.walletAddress
  const passkey =
    profile === true || wallet?.startsWith('C') === true ? true : profile
  const way = walletCollect({
    latest: withdrawal?.latest,
    walletAddress: wallet,
    passkey,
    earnings,
  })
  // Chosen once: a sheet opened on Quilltip's own withdrawal keeps it, so
  // its reply stays in sight when that withdrawal turns off; one opened on
  // the wallet's keeps that. Until Quilltip's withdrawal is read, or while
  // it is off with no wallet way known yet, nothing is chosen.
  const chosen = useRef<
    { way: 'server' } | { way: 'wallet'; address: string } | null
  >(null)
  // The wallet's way is of one linked wallet, and so of one writer: with
  // another one linked, the choice is made again for whoever that is.
  if (
    chosen.current?.way === 'wallet' &&
    wallet !== undefined &&
    wallet !== chosen.current.address
  )
    chosen.current = null
  const linkedNow = useRef<() => string | null | undefined>(() => wallet)
  linkedNow.current = withdrawal?.walletNow ?? (() => wallet)
  if (chosen.current === null) {
    if (way !== null && wallet)
      chosen.current = { way: 'wallet', address: wallet }
    else if (withdrawal?.latest && withdrawal.latest.state !== 'off')
      chosen.current = { way: 'server' }
  }
  const latestState = useRef(withdrawal?.latest?.state)
  latestState.current = withdrawal?.latest?.state
  if (chosen.current?.way === 'wallet')
    return (
      <ClaimSheet
        key={chosen.current.address}
        address={chosen.current.address}
        linked={() => linkedNow.current()}
        earnings={earnings}
        allowed={() => latestState.current === 'off'}
        close={close}
      />
    )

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
  const readyMoney = withdrawalMoney(earnings, amount)
  // An XLM figure where "Your earnings" states dollars: the amount ready
  // that is not the page's own, or a receipt for another amount than the
  // one pressed. One sentence says why.
  const inTokens =
    (ready && amount !== null && readyMoney === null) ||
    (receipt != null && receipt.spoken === undefined)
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
              money={readyMoney}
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
      {inTokens ? (
        <p className="qt-pocket__plain">{EARNINGS_PAID_IN_XLM}</p>
      ) : null}
      {amount || receipt ? <TestnetNote /> : null}
    </div>
  )
}

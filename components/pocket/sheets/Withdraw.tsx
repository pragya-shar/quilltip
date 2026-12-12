'use client'

import '../pocket.css'
import { useEffect, useRef, useState } from 'react'
import { TestnetNote } from '@/system/components/TestnetNote'
import { TextLink } from '@/system/components/TextLink'
import type { SheetBodyProps } from '@/shell/sheets/types'
import { usePocketSource } from '@/lib/pocket/source'
import type { Money } from '@/lib/pocket/types'
import {
  LONG_CHECK_MS,
  shortenWithdrawalAddress,
  withdrawalMoney,
  withdrawalView,
  type WithdrawalJob,
  type WithdrawalStatus,
} from '@/lib/pocket/withdrawal'
import { MoneyActPanel } from '../MoneyActPanel'
import { WithdrawFigure } from '../WithdrawFigure'

const unavailable: WithdrawalStatus = {
  state: 'off',
  address: null,
  amountBaseUnits: null,
  jobId: null,
  reason: null,
  canRequest: false,
}

type Follow = {
  reply: WithdrawalStatus
  quoted: { baseUnits: string; money: Money } | null
  findNewJobAfter?: WithdrawalJob | null
}

export default function WithdrawBody({ close }: SheetBodyProps<unknown>) {
  const source = usePocketSource()
  const earnings = source.useEarnings()
  const [follow, setFollow] = useState<Follow | null>(null)
  const jobId = follow?.reply.jobId ?? undefined
  const withdrawal = source.useWithdraw({ jobId, legacy: true })
  const latest = withdrawal?.status
  const [sending, setSending] = useState(false)
  const requesting = useRef(false)
  const [longCheck, setLongCheck] = useState(false)

  // Follow an existing job on open, or pick up a new one if its request
  // response was lost.
  if (
    !sending &&
    latest?.jobId &&
    (!follow ||
      (follow.findNewJobAfter !== undefined &&
        latest.jobId !== follow.findNewJobAfter))
  )
    setFollow({ reply: latest, quoted: follow?.quoted ?? null })

  const status = sending
    ? { ...unavailable, state: 'sending' as const }
    : !withdrawal
      ? unavailable
      : follow?.reply.jobId === null
        ? follow.reply
        : (latest ?? follow?.reply)
  const checking = status?.state === 'checking'
  useEffect(() => {
    if (!checking) return
    const timer = window.setTimeout(() => setLongCheck(true), LONG_CHECK_MS)
    return () => window.clearTimeout(timer)
  }, [checking, jobId])

  const view = withdrawalView(status, longCheck)
  const ready = status?.state === 'ready'
  const readyMoney = ready
    ? withdrawalMoney(earnings, status.amountBaseUnits)
    : null
  const token = status?.amountBaseUnits
    ? source.format.token(status.amountBaseUnits)
    : null

  const received = status?.state === 'received'
  const receipt =
    received && follow?.quoted?.baseUnits === status.amountBaseUnits
      ? follow.quoted.money
      : null
  const receivedAmount = receipt?.display ?? token
  const message =
    received && receivedAmount
      ? `Received. ${receivedAmount} is in your wallet.`
      : view.message

  async function request() {
    if (
      requesting.current ||
      !withdrawal ||
      !status?.address ||
      (view.action !== 'Withdraw' && view.action !== 'Try again')
    )
      return
    const money = withdrawalMoney(earnings, status.amountBaseUnits)
    const quoted =
      money && status.amountBaseUnits
        ? { money, baseUnits: status.amountBaseUnits }
        : null
    requesting.current = true
    setLongCheck(false)
    setSending(true)
    try {
      const reply = await withdrawal.request(status.address)
      setFollow({ reply: reply ?? unavailable, quoted })
    } catch {
      setFollow({
        reply: { ...unavailable, state: 'held', reason: 'credit_unverified' },
        quoted,
        findNewJobAfter: status.jobId,
      })
    } finally {
      requesting.current = false
      setSending(false)
    }
  }

  return (
    <div className="qt-pocket__sheet">
      <MoneyActPanel
        action={view.action}
        message={message}
        announcement={
          received && receipt?.spoken
            ? `Received. ${receipt.spoken} is in your wallet.`
            : undefined
        }
        busy={status?.state === 'sending' || checking}
        failed={status?.state === 'failed'}
        onAction={view.action === 'Done' ? close : request}
      >
        {ready ? (
          <>
            <WithdrawFigure money={readyMoney} token={token} size="l" />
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
      {status?.state === 'off' && !jobId && withdrawal?.classicWallet ? (
        <p className="qt-pocket__plain">
          Until then,{' '}
          <TextLink href="/dashboard/stats">
            collect them on the current earnings page
          </TextLink>
          .
        </p>
      ) : null}
      <TestnetNote />
    </div>
  )
}

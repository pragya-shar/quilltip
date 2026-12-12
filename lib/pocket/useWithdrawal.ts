'use client'

import { useEffect, useSyncExternalStore } from 'react'
import type { EarningsView } from './types'
import type { WithdrawalJob, WithdrawalStatus } from './withdrawal'
import {
  withdrawalCurrent,
  withdrawalEntry,
  withdrawalReceipt,
  type WithdrawalStore,
} from './withdrawalStore'

export function useWithdrawal(
  store: WithdrawalStore,
  {
    useStatus,
    request,
    refresh,
    walletAddress,
    earnings,
    formatToken,
  }: {
    // null reads the writer's latest status; undefined skips the read.
    useStatus(
      jobId: WithdrawalJob | null | undefined
    ): WithdrawalStatus | undefined
    request(address: string): Promise<WithdrawalStatus | null>
    refresh(): Promise<WithdrawalStatus | undefined>
    walletAddress: string | null | undefined
    earnings: EarningsView
    formatToken(units: string): string
  }
) {
  const intent = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot
  )
  const latest = useStatus(null)
  const pinned = useStatus(
    intent?.kind === 'pinned' ? (intent.reply.jobId ?? undefined) : undefined
  )
  const phase = intent?.kind
  useEffect(() => {
    store.observe(latest)
  }, [store, latest, phase])
  const read = { latest, pinned }
  const status = withdrawalCurrent(intent, read)
  return {
    status,
    entry: withdrawalEntry(intent, read),
    walletAddress,
    receipt: withdrawalReceipt(status, intent, formatToken),
    open: () => store.open(read),
    start: () => store.start(read, earnings, request, refresh),
  }
}

export type Withdrawal = ReturnType<typeof useWithdrawal>

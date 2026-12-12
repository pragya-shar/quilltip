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
    readStatus,
    request,
    walletAddress,
    earnings,
    formatToken,
  }: {
    // null reads the writer's latest status; undefined skips the read.
    useStatus(
      jobId: WithdrawalJob | null | undefined
    ): WithdrawalStatus | undefined
    readStatus(jobId: WithdrawalJob | null): WithdrawalStatus | undefined
    request(address: string): Promise<WithdrawalStatus | null>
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
    intent.kind === 'pinned' ? (intent.status.jobId ?? undefined) : undefined
  )
  const phase = intent.kind
  useEffect(() => {
    store.followActive(latest)
  }, [store, latest, phase])
  useEffect(() => {
    store.witness(intent, pinned)
  }, [store, intent, pinned])
  const read = { latest, pinned }
  const status = withdrawalCurrent(intent, read)
  return {
    status,
    entry: withdrawalEntry(intent, read),
    latest,
    walletAddress,
    receipt: withdrawalReceipt(status, intent, formatToken),
    open: () => store.open(read),
    start: (isCurrentOpening: () => boolean) =>
      store.start(
        intent,
        status,
        isCurrentOpening,
        readStatus,
        earnings,
        request
      ),
  }
}

export type Withdrawal = ReturnType<typeof useWithdrawal>

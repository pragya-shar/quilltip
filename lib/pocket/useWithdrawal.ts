'use client'

import { useEffect, useMemo, useSyncExternalStore } from 'react'
import type { EarningsView } from './types'
import type { WithdrawalJob, WithdrawalStatus } from './withdrawal'
import {
  availableEarnings,
  withdrawalCurrent,
  withdrawalEntry,
  withdrawalReceipt,
  withdrawalUpdating,
  type WithdrawalStore,
} from './withdrawalStore'

export function useWithdrawal(
  store: WithdrawalStore,
  {
    useStatus,
    readStatus,
    request,
    walletAddress,
    walletNow,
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
    /** The wallet linked now, asked at the call: a change that no render has
     * shown yet counts. */
    walletNow?: () => string | null | undefined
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
  const available = availableEarnings(earnings)
  const read = useMemo(
    () => ({ latest, pinned, walletAddress, available }),
    [latest, pinned, walletAddress, available]
  )
  useEffect(() => {
    store.followActive(read)
  }, [store, read, phase])
  useEffect(() => {
    store.witness(intent, read)
  }, [store, intent, read])
  const status = withdrawalCurrent(intent, read)
  return {
    status,
    entry: withdrawalEntry(intent, read),
    latest,
    walletAddress,
    ...(walletNow && { walletNow }),
    updating: withdrawalUpdating(intent, status, available),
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

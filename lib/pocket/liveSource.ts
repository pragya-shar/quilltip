'use client'

import { useConvex, useConvexAuth, useMutation, useQuery } from 'convex/react'
import type { GatedConvexClient } from '@/components/providers/AuthSessionProvider'
import { useActivity } from '@/hooks/payments/useActivity'
import { useBalance } from '@/hooks/payments/useBalance'
import { useEarnings } from '@/hooks/payments/useEarnings'
import { usePasskeyAccount } from '@/hooks/profile/usePasskeyAccount'
import { formatMoney, formatTokenAmount } from '@/lib/payments/money'
import { api } from '@/lib/convex/api'
import type { PocketSource } from './source'
import type { EarningsView } from './types'
import type { WithdrawalJob } from './withdrawal'
import { readFreshWithdrawal, requestPageWithdrawal } from './withdrawalClient'
import { createWithdrawalStore, type WithdrawalStore } from './withdrawalStore'
import { useWithdrawal } from './useWithdrawal'

const pageWithdrawals = new WeakMap<GatedConvexClient, WithdrawalStore>()

function withdrawalStoreFor(client: GatedConvexClient) {
  let store = pageWithdrawals.get(client)
  if (!store) {
    store = createWithdrawalStore()
    pageWithdrawals.set(client, store)
  }
  return store
}

function useLiveWithdrawal(earnings: EarningsView) {
  const client = useConvex() as GatedConvexClient
  const { isAuthenticated } = useConvexAuth()
  const enabled = isAuthenticated && !client.retired
  const identity = useQuery(api.earnings.mine, enabled ? {} : 'skip')
  const mutate = useMutation(api.tabWithdraw.request)

  function useStatus(jobId: WithdrawalJob | null | undefined) {
    return useQuery(
      api.tabWithdraw.status,
      !enabled || jobId === undefined ? 'skip' : jobId ? { jobId } : {}
    )
  }

  const withdrawal = useWithdrawal(withdrawalStoreFor(client), {
    useStatus,
    request: (address) => requestPageWithdrawal(client, mutate, address),
    refresh: () => readFreshWithdrawal(client),
    walletAddress: identity?.writerAddress,
    earnings,
    formatToken: formatTokenAmount,
  })
  return enabled ? withdrawal : null
}

/**
 * The balance on the money layer (hooks/payments). Only the balance's own
 * components import this, and they load with the sheet or panel when it
 * opens and with /pocket, never in a public first load.
 */
export const liveSource: PocketSource = {
  // A backend client is there in the app; not in a page rendered without it.
  useWired: () => Boolean(useConvex()),
  format: {
    money: (cents) => formatMoney(cents),
    token: (baseUnits) => formatTokenAmount(baseUnits),
  },
  useBalance,
  useEarnings,
  useActivity,
  // Adding money is its own sheet (components/pocket/sheets/AddMoney.tsx),
  // reached through the "Add testnet money" link, which opens it.
  useAddMoney: () => null,
  useWithdraw: useLiveWithdrawal,
  usePasskeyAccount,
}

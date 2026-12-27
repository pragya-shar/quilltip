'use client'

import { useConvex, useMutation } from 'convex/react'
import { useVisibleAuth } from '@/lib/auth/privateView'
import { useVisibleQuery as useQuery } from '@/lib/convex/useQueryState'
import type { GatedConvexClient } from '@/components/providers/AuthSessionProvider'
import { storedAccount } from '@/lib/auth/accountMove'
import { api } from '@/lib/convex/api'
import { useSteadyQuery } from '@/lib/convex/useSteadyQuery'
import { formatTokenAmount } from '@/lib/payments/money'
import { liveSource } from './liveSource'
import type { PocketSource } from './source'
import type { EarningsView } from './types'
import { withdrawalAccount, type WithdrawalJob } from './withdrawal'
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
  const { isAuthenticated } = useVisibleAuth()
  const enabled = isAuthenticated && !client.retired
  const identity = useSteadyQuery(api.earnings.mine, enabled ? {} : 'skip', {
    lasting: 'throw',
  })
  const mutate = useMutation(api.tabWithdraw.request)

  function useStatus(jobId: WithdrawalJob | null | undefined) {
    return useQuery(
      api.tabWithdraw.status,
      !enabled || jobId === undefined ? 'skip' : jobId ? { jobId } : {}
    )
  }

  const withdrawal = useWithdrawal(withdrawalStoreFor(client), {
    useStatus,
    readStatus(jobId) {
      if (!enabled || client.retired) return undefined
      try {
        // Read the subscription cache at dispatch, even before React rerenders.
        return client
          .watchQuery(api.tabWithdraw.status, jobId ? { jobId } : {})
          .localQueryResult()
      } catch {
        return undefined
      }
    },
    request: async (address) => {
      const expectedUserId = withdrawalAccount(client, storedAccount(client))
      return expectedUserId ? mutate({ expectedUserId, address }) : null
    },
    walletAddress: identity?.writerAddress,
    walletNow() {
      if (client.retired) return undefined
      try {
        return client.watchQuery(api.earnings.mine, {}).localQueryResult()
          ?.writerAddress
      } catch {
        return undefined
      }
    },
    earnings,
    formatToken: formatTokenAmount,
  })
  return enabled ? withdrawal : null
}

const noWithdrawal = () => null

export function usePocketWithdrawal(
  source: PocketSource,
  earnings: EarningsView
) {
  const useWithdraw =
    source.useWithdraw ??
    (source === liveSource ? useLiveWithdrawal : noWithdrawal)
  return useWithdraw(earnings)
}

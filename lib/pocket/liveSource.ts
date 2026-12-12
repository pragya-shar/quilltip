'use client'

import { useConvex, useConvexAuth, useMutation, useQuery } from 'convex/react'
import type { GatedConvexClient } from '@/components/providers/AuthSessionProvider'
import { useActivity } from '@/hooks/payments/useActivity'
import { useBalance } from '@/hooks/payments/useBalance'
import { useEarnings } from '@/hooks/payments/useEarnings'
import { usePasskeyAccount } from '@/hooks/profile/usePasskeyAccount'
import { formatMoney, formatTokenAmount } from '@/lib/payments/money'
import { storedAccount } from '@/lib/auth/accountMove'
import { api } from '@/lib/convex/api'
import type { PocketSource } from './source'
import { withdrawalAccount } from './withdrawal'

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
  useWithdraw: ({ enabled = true, jobId, legacy = false }) => {
    const client = useConvex() as GatedConvexClient
    const { isAuthenticated } = useConvexAuth()
    const subscribed = enabled && isAuthenticated && !client.retired
    const status = useQuery(
      api.tabWithdraw.status,
      subscribed ? (jobId ? { jobId } : {}) : 'skip'
    )
    const earnings = useQuery(
      api.earnings.mine,
      subscribed && legacy && !jobId && status?.state === 'off' ? {} : 'skip'
    )
    const request = useMutation(api.tabWithdraw.request)
    if (!subscribed) return null
    return {
      status,
      // With the switch off, status does not include a wallet address.
      classicWallet:
        earnings?.isWriter === true &&
        earnings.writerAddress?.startsWith('G') === true,
      request(address) {
        const expectedUserId = withdrawalAccount(client, storedAccount(client))
        return expectedUserId
          ? request({ expectedUserId, address })
          : Promise.resolve(null)
      },
    }
  },
  usePasskeyAccount,
}

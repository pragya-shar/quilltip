import type { GatedConvexClient } from '@/components/providers/AuthSessionProvider'
import { storedAccount } from '@/lib/auth/accountMove'
import { tokenAccount } from '@/lib/auth/tokenSubject'
import { api } from '@/lib/convex/api'
import type { Id } from '@/convex/_generated/dataModel'
import { withdrawalAccount, type WithdrawalStatus } from './withdrawal'

type Page = Pick<GatedConvexClient, 'bound' | 'retired' | 'url' | 'handed'>

export async function requestPageWithdrawal(
  page: Page,
  mutate: (args: {
    expectedUserId: Id<'users'>
    address: string
  }) => Promise<WithdrawalStatus>,
  address: string
): Promise<WithdrawalStatus | null> {
  const expectedUserId = withdrawalAccount(page, storedAccount(page))
  if (!expectedUserId) return null
  return mutate({ expectedUserId, address })
}

export async function readFreshWithdrawal(page: Page) {
  // A one-shot read on the reactive client can reuse its pre-request cache.
  const { ConvexHttpClient } = await import('convex/browser')
  const account = withdrawalAccount(page, storedAccount(page))
  const auth = page.handed
  if (!account || tokenAccount(auth) !== account) return undefined
  const client = new ConvexHttpClient(page.url, { auth, logger: false })
  const status = await client.query(api.tabWithdraw.status, {})
  return withdrawalAccount(page, storedAccount(page)) === account
    ? status
    : undefined
}

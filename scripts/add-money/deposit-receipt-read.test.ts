// The deposit's receipt, as the live Add money services read it
// (lib/addMoney/live/services.ts): it answers "not yet" until the index
// applies the deposit, so a kept answer must not stand once every ask has
// failed. The sheet then says so (its error state) instead of "still
// checking" with nothing asked again.
import { getFunctionName } from 'convex/server'
import type { ConvexReactClient } from 'convex/react'
import { describe, expect, it, vi } from 'vitest'

const reads = vi.hoisted(
  () => [] as { name: string; args: unknown; lasting?: string }[]
)
vi.mock('@/lib/convex/useSteadyQuery', () => ({
  useSteadyQuery: (
    query: never,
    args: unknown,
    options?: { lasting?: string }
  ) => {
    reads.push({
      name: getFunctionName(query),
      args,
      lasting: options?.lasting,
    })
    return null
  },
}))
// The wallet kit reaches the browser's wallets; nothing here asks one.
vi.mock('@/lib/stellar/v2/wallet-kit', () => ({ wallet: {} }))

const { createLiveServices } = await import('@/lib/addMoney/live/services')

describe("the deposit's receipt", () => {
  it('is read for this deposit only, and thrown to the sheet once every ask has failed', () => {
    const services = createLiveServices(
      {} as ConvexReactClient,
      {
        wallet: {},
      } as never
    )
    services.useDepositReceipt(null)
    services.useDepositReceipt('aa'.repeat(32))
    expect(reads).toEqual([
      { name: 'balance:depositReceipt', args: 'skip', lasting: 'throw' },
      {
        name: 'balance:depositReceipt',
        args: { txHash: 'aa'.repeat(32) },
        lasting: 'throw',
      },
    ])
  })
})

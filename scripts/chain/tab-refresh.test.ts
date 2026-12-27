import { convexTest } from 'convex-test'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getFunctionName } from 'convex/server'
import { api, internal } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import { insertTabAccount } from '../../convex/lib/chain/tabLedger'
import schema from '../../convex/schema'
import { SNAPSHOT_CORE } from './coreEvents'
import { seedAddress } from './fixtures'
import {
  EPOCH,
  PASSPHRASE,
  TAB,
  T0,
  modules,
  seed,
  withTabEnv,
} from './tab-kit'

withTabEnv()
beforeEach(() => {
  vi.stubEnv('CORE_CONTRACT_ID', SNAPSHOT_CORE)
  vi.stubEnv('INDEXER_START_LEDGER', '1')
})

const instance = () => convexTest(schema, modules)
type T = ReturnType<typeof instance>

const wake = api.tabs.refreshAfterWalletConfirmation
const polls = (t: T) =>
  t.run(async ({ db }) =>
    (await db.system.query('_scheduled_functions').collect()).map(
      ({ name, args, scheduledTime }) => ({ name, args, scheduledTime })
    )
  )

async function signIn(t: T, userId: Id<'users'>, expires = T0 + 600_000) {
  const id = await t.run(({ db }) =>
    db.insert('authSessions', {
      userId,
      expirationTime: expires,
    })
  )
  return { id, page: t.withIdentity({ subject: userId + '|' + id }) }
}

async function reader(t: T, n: number) {
  return t.run(async (ctx) => {
    const readerAddress = seedAddress(100 + n)
    const userId = await ctx.db.insert('users', {
      username: 'reader' + n,
      stellarAddress: readerAddress,
      stellarAddressVerifiedAt: T0,
      stellarAddressVerifiedNetwork: PASSPHRASE,
      createdAt: T0,
      updatedAt: T0,
    })
    const account = await insertTabAccount(ctx, {
      userId,
      readerAddress,
      network: 'TESTNET',
      tabContractId: TAB,
      chainEpoch: EPOCH,
      now: T0,
    })
    return { userId, account }
  })
}

describe('a reader asks for a normal index poll after wallet confirmation', () => {
  it('schedules only the existing poll with no arguments and changes no money or cursor', async () => {
    const t = instance()
    const { readerId } = await seed(t, { open: false })
    const { page } = await signIn(t, readerId)
    await page.mutation(api.tabs.prepareDeposit, { amount: '10000000' })
    const snapshot = () =>
      t.run(async ({ db }) => ({
        tab: await db.query('tabAccounts').collect(),
        events: await db.query('chainEvents').collect(),
        cursor: await db.query('chainCursor').collect(),
        withdrawals: await db.query('tabWithdrawals').collect(),
      }))
    const before = await snapshot()
    expect(before.tab[0]?.confirmedBalance).toBe('0')
    expect(await polls(t)).toEqual([])
    await expect(
      page.mutation(wake, { balance: '10000000' } as never)
    ).rejects.toThrow()
    expect(await polls(t)).toEqual([])
    vi.setSystemTime(T0 + 1000)
    expect(await page.mutation(wake, {})).toBeNull()
    expect(await polls(t)).toEqual([
      {
        name: getFunctionName(internal.chain.indexer.pollEvents),
        args: [{}],
        scheduledTime: Date.now(),
      },
    ])
    expect(await snapshot()).toEqual(before)
  })

  it('ignores signed-out, expired, ended, unrelated and malformed sessions', async () => {
    const t = instance()
    const { userId } = await reader(t, 0)
    const other = await reader(t, 1)
    const { id, page } = await signIn(t, userId)
    const expired = await signIn(t, userId, T0)
    const ended = await signIn(t, userId)
    await t.run(({ db }) => db.delete(ended.id))
    expect(await t.mutation(wake, {})).toBeNull()
    const rejected = [
      [expired.page, 'SESSION_EXPIRED'],
      [ended.page, 'SESSION_RETIRED'],
      [t.withIdentity({ subject: other.userId + '|' + id }), 'NOT_SIGNED_IN'],
      [t.withIdentity({ subject: userId + '|invalid' }), 'SIGN_IN_AGAIN'],
    ] as const
    for (const [client, reason] of rejected)
      await expect(client.mutation(wake, {})).rejects.toThrow(reason)
    expect(await polls(t)).toEqual([])
    expect(await page.mutation(wake, {})).toBeNull()
    expect(await polls(t)).toHaveLength(1)
  })

  it.each([
    'unverified',
    'other chain',
    'other user',
    'other contract',
    'other epoch',
    'other network',
    'no tab',
  ] as const)(
    'coalesces silently with no work or counters for %s',
    async (why) => {
      const t = instance()
      const { userId, account } = await reader(t, 0)
      const other = await reader(t, 1)
      const { page } = await signIn(t, userId)
      await t.run(async ({ db }) => {
        switch (why) {
          case 'unverified':
            return db.patch(userId, { stellarAddressVerifiedAt: undefined })
          case 'other chain':
            return db.patch(userId, {
              stellarAddressVerifiedNetwork: 'another network',
            })
          case 'other user':
            return db.patch(account._id, { userId: other.userId })
          case 'other contract':
            return db.patch(account._id, { tabContractId: SNAPSHOT_CORE })
          case 'other epoch':
            return db.patch(account._id, { chainEpoch: EPOCH + '-old' })
          case 'other network':
            return db.patch(account._id, { network: 'MAINNET' })
          case 'no tab':
            return db.delete(account._id)
        }
      })
      expect(await page.mutation(wake, {})).toBeNull()
      expect(await polls(t)).toEqual([])
      expect(await t.run(({ db }) => db.query('rateLimits').collect())).toEqual(
        []
      )
    }
  )
  it('leaves indexing to the current holder when a poll is already running', async () => {
    const t = instance()
    const { userId } = await reader(t, 0)
    const { page } = await signIn(t, userId)
    const poller = internal.chain.indexer
    expect(await t.mutation(poller.beginRun, { holder: 'cron' })).toMatchObject(
      { leased: true }
    )
    const fetch = vi.fn(async () => {
      throw new Error('unexpected RPC')
    })
    vi.stubGlobal('fetch', fetch)
    try {
      await page.mutation(wake, {})
      await t.finishAllScheduledFunctions(() => vi.runAllTimers())
      expect(fetch).not.toHaveBeenCalled()
      expect(await polls(t)).toHaveLength(1)
      expect(
        await t.mutation(poller.beginRun, { holder: 'another' })
      ).toMatchObject({ leased: false })
      await t.mutation(poller.releaseIndexerLease, { holder: 'cron' })
      expect(
        await t.mutation(poller.beginRun, { holder: 'another' })
      ).toMatchObject({ leased: true })
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('shares a thirty-second limit across devices and retries by the same reader', async () => {
    const t = instance()
    const { userId } = await reader(t, 0)
    const one = await signIn(t, userId)
    const two = await signIn(t, userId)
    // Start after the fixture writes so their commit times cannot move the boundary.
    const start = T0 + 1000
    vi.setSystemTime(start)
    const calls = await Promise.all(
      [one, two, one, two].map(({ page }) => page.mutation(wake, {}))
    )
    expect(calls).toEqual([null, null, null, null])
    expect(await polls(t)).toHaveLength(1)
    vi.setSystemTime(start + 29_999)
    expect(await two.page.mutation(wake, {})).toBeNull()
    expect(await polls(t)).toHaveLength(1)
    vi.setSystemTime(start + 30_000)
    expect(await two.page.mutation(wake, {})).toBeNull()
    expect(await polls(t)).toHaveLength(2)
  })
  it('refuses a second device after the global window opens for another reader', async () => {
    const t = instance()
    const { userId } = await reader(t, 0)
    const phone = await signIn(t, userId)
    const laptop = await signIn(t, userId)
    const other = await signIn(t, (await reader(t, 1)).userId)
    const start = T0 + 1000
    vi.setSystemTime(start)
    await phone.page.mutation(wake, {})
    expect(await polls(t)).toHaveLength(1)
    vi.setSystemTime(start + 10_000)
    await laptop.page.mutation(wake, {})
    expect(await polls(t)).toHaveLength(1)
    await other.page.mutation(wake, {})
    expect(await polls(t)).toHaveLength(2)
  })

  it('bounds bursts from different readers to six in a minute with the same answer for everyone', async () => {
    const t = instance()
    const pages = []
    for (let i = 0; i < 30; i++)
      pages.push((await signIn(t, (await reader(t, i)).userId)).page)
    const start = T0 + 1000
    for (let i = 0; i < 6; i++) {
      vi.setSystemTime(start + 10_000 * i)
      const calls = await Promise.all(
        pages.slice(5 * i, 5 * i + 4).map((p) => p.mutation(wake, {}))
      )
      expect(calls).toEqual([null, null, null, null])
      vi.setSystemTime(start + 10_000 * i + 9999)
      expect(await pages[5 * i + 4]!.mutation(wake, {})).toBeNull()
      expect(await polls(t)).toHaveLength(i + 1)
    }
  })
})

/// <reference types="vite/client" />
/**
 * `windowCounts:otherContracts`: the six numbers an operator reads between a
 * deploy and the first settler run after it. Each counts the rows it names and
 * no others, all of them or none: a range with too many rows fails the call.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { internal } from '../../convex/_generated/api'
import type { Doc } from '../../convex/_generated/dataModel'
import { PARK_RETURNS_PER_RUN } from '../../convex/lib/chain/settler'
import {
  OTHER_CONTRACTS_READ,
  countOtherContracts,
} from '../../convex/windowCounts'
import { EPOCH, T0, TAB, type T } from './tab-kit'
import {
  UNLISTED,
  USDC_TAB,
  addPair,
  copies,
  deployment,
  run,
  withTwoContracts,
  type Pair,
} from './two-contract-kit'

withTwoContracts()
// A deployment with no list, as at the deploy.
beforeEach(() => {
  vi.stubEnv('BALANCE_CONTRACTS', '')
})

const OLD = 'an-older-epoch'
const none = {
  openSettlements: 0,
  readersInSeveralContracts: 0,
  fencedAccounts: 0,
  closingAccounts: 0,
  openPairs: 0,
  parkedRetries: 0,
}
const fence = { since: T0, reason: 'backfill' }
/** A pair with nothing left to settle: its account alone is of interest. */
const paid: Partial<Doc<'tabVouchers'>> = {
  unsettled: false,
  settleQueue: 'done',
  oldestUnsettledAt: undefined,
}
/** Every contract and epoch beside `TAB_CONTRACT_ID` in this epoch, then that. */
const places = [TAB, USDC_TAB, UNLISTED]
  .flatMap((contract) =>
    [EPOCH, OLD, 'z-epoch'].map((chainEpoch) => ({ contract, chainEpoch }))
  )
  .reverse()
const retryAt = (at: number | null): Partial<Doc<'tabVouchers'>> => ({
  parked: { since: T0 - 1_000, returns: 0, retryAt: at, reason: 'UNKNOWN' },
})

const read = (t: T) => t.query(internal.windowCounts.otherContracts, {})
const within = (t: T, limit: number) =>
  run(t, (ctx) => countOtherContracts(ctx, limit))

const settlement = (
  t: T,
  pair: Pair,
  over: Partial<Doc<'tabSettlements'>> = {}
) =>
  run(t, ({ db }) =>
    db.insert('tabSettlements', {
      network: 'TESTNET',
      chainEpoch: EPOCH,
      voucherIds: [pair.voucherId],
      gross: '0',
      fee: '0',
      status: 'SUBMITTED',
      createdAt: T0,
      updatedAt: T0,
      ...over,
    })
  )

/** A reader with work of every kind in `TAB_CONTRACT_ID`, in this epoch. */
async function cleanWorld() {
  const t = await deployment({ usdcLedger: null })
  const pair = await addPair(t, TAB, {
    account: { orderFence: fence, status: 'CLOSING' },
  })
  await copies(t, pair, 1, { settleQueue: 'blocked', ...retryAt(T0 - 1) })
  await settlement(t, pair, { tabContractId: TAB })
  await settlement(t, pair)
  return { t, pair }
}

describe('windowCounts:otherContracts', () => {
  it('gives six zeros where every row is of TAB_CONTRACT_ID and this epoch', async () => {
    const { t } = await cleanWorld()
    expect(await read(t)).toEqual(none)
  })

  it('counts a signed settlement of another contract, by its own name or by its pair', async () => {
    const { t } = await cleanWorld()
    const pair = await addPair(t, USDC_TAB, { voucher: paid })
    for (const status of ['PREPARED', 'CONFIRMED', 'EXPIRED'] as const)
      await settlement(t, pair, { tabContractId: USDC_TAB, status })
    expect(await read(t)).toEqual(none)
    await settlement(t, pair, { tabContractId: USDC_TAB })
    expect(await read(t)).toEqual({ ...none, openSettlements: 1 })
    await settlement(t, pair)
    expect(await read(t)).toEqual({ ...none, openSettlements: 2 })
  })

  it('counts a reader with accounts in two contracts of one epoch, once', async () => {
    const { t, pair } = await cleanWorld()
    const also = (contract: string, chainEpoch: string, reader = pair.reader) =>
      addPair(t, contract, { reader, voucher: paid, account: { chainEpoch } })
    // Another reader's account, and this reader's of another epoch or of the
    // same contract again.
    await addPair(t, USDC_TAB, { voucher: paid })
    await also(USDC_TAB, OLD)
    await also(TAB, EPOCH)
    expect(await read(t)).toEqual(none)
    await also(USDC_TAB, EPOCH)
    expect(await read(t)).toEqual({ ...none, readersInSeveralContracts: 1 })
    await also(TAB, OLD)
    expect(await read(t)).toEqual({ ...none, readersInSeveralContracts: 1 })
  })

  it('counts a fenced account of another contract, of any epoch', async () => {
    const { t } = await cleanWorld()
    const account = (over: Partial<Doc<'tabAccounts'>>) =>
      addPair(t, USDC_TAB, { voucher: paid, account: over })
    // One that waits for an operator has no fence.
    await account({
      reconcileRequired: { eventId: 'an-event', ledger: 1, since: T0 },
    })
    expect(await read(t)).toEqual(none)
    await account({ orderFence: fence })
    await account({ orderFence: fence, chainEpoch: OLD })
    expect(await read(t)).toEqual({ ...none, fencedAccounts: 2 })
  })

  it.each(['ready', 'blocked', 'inflight'] as const)(
    'counts a pair that is %s, of another epoch or another contract',
    async (settleQueue) => {
      const { t } = await cleanWorld()
      const closed = { ...paid, state: 'UNPAID' as const }
      await addPair(t, USDC_TAB, { voucher: closed })
      await addPair(t, TAB, { voucher: { ...closed, chainEpoch: OLD } })
      await addPair(t, USDC_TAB, { voucher: paid })
      expect(await read(t)).toEqual(none)
      await addPair(t, USDC_TAB, { voucher: { settleQueue } })
      expect(await read(t)).toEqual({ ...none, openPairs: 1 })
      await addPair(t, TAB, { voucher: { settleQueue, chainEpoch: OLD } })
      expect(await read(t)).toEqual({ ...none, openPairs: 2 })
    }
  )

  it('counts a closing account of another epoch or another contract, with or without an open pair', async () => {
    const { t } = await cleanWorld()
    const expected = { ...none }
    for (const { contract, chainEpoch } of places) {
      for (const status of ['OPEN', 'CLOSED', 'CLOSING'] as const)
        await addPair(t, contract, {
          voucher: paid,
          account: { status, chainEpoch },
        })
      if (contract !== TAB || chainEpoch !== EPOCH) expected.closingAccounts++
      expect(await read(t)).toEqual(expected)
    }
    expect(expected.closingAccounts).toBe(8)
    await addPair(t, USDC_TAB, { account: { status: 'CLOSING' } })
    expect(await read(t)).toEqual({
      ...expected,
      closingAccounts: 9,
      openPairs: 1,
    })
  })

  it('counts a pair with a time to go back, due or not, of another epoch or another contract', async () => {
    const { t } = await cleanWorld()
    const expected = { ...none }
    for (const { contract, chainEpoch } of places) {
      for (const at of [T0 - 1, T0 + 86_400_000, null])
        await addPair(t, contract, {
          voucher: { ...paid, ...retryAt(at), chainEpoch },
        })
      if (contract !== TAB || chainEpoch !== EPOCH) expected.parkedRetries += 2
      expect(await read(t)).toEqual(expected)
    }
    expect(expected.parkedRetries).toBe(16)
  })

  it('shows the rows with nothing to pay that took every place of a run', async () => {
    const t = await deployment({ usdcLedger: null })
    const account = await addPair(t, TAB, {
      voucher: { ...paid, chainEpoch: OLD },
      account: { status: 'CLOSING', chainEpoch: OLD },
    })
    await run(t, async ({ db }) => {
      const { _id, _creationTime, ...row } = (await db.get(account.accountId))!
      for (let i = 1; i < 100; i++)
        await db.insert('tabAccounts', { ...row, readerAddress: `reader-${i}` })
    })
    expect(await read(t)).toEqual({ ...none, closingAccounts: 100 })

    const closed = await deployment({ usdcLedger: null })
    const pair = await addPair(closed, TAB, {
      voucher: {
        ...paid,
        ...retryAt(T0 - 1),
        state: 'VOID_RESET',
        chainEpoch: OLD,
      },
      account: { chainEpoch: OLD },
    })
    await copies(closed, pair, PARK_RETURNS_PER_RUN - 1)
    expect(await read(closed)).toEqual({ ...none, parkedRetries: 8 })
  })

  // The clean world has two signed settlements, one account, two open pairs and
  // one time to go back.
  it.each([
    ['tabSettlements', 3, (t: T, pair: Pair) => settlement(t, pair)],
    ['tabAccounts', 2, (t: T) => addPair(t, TAB, { voucher: paid })],
    ['tabVouchers, unsettled', 3, (t: T, pair: Pair) => copies(t, pair, 1)],
    [
      'tabVouchers, with a time to go back',
      2,
      (t: T, pair: Pair) => copies(t, pair, 1, { ...paid, ...retryAt(T0 + 1) }),
    ],
  ])(
    'fails when %s has more rows than it may read, and gives no number',
    async (range, limit, add) => {
      const { t, pair } = await cleanWorld()
      await add(t, pair)
      expect(await within(t, limit)).toEqual(none)
      await add(t, pair)
      await expect(within(t, limit)).rejects.toMatchObject({
        data: { code: 'COUNT_LIMIT', message: expect.stringContaining(range) },
      })
    }
  )

  it('fails by itself past the rows that it may read', async () => {
    const { t, pair } = await cleanWorld()
    await run(t, async ({ db }) => {
      const { _id, _creationTime, ...row } = (await db.get(pair.accountId))!
      // One account is there.
      for (let i = 1; i < OTHER_CONTRACTS_READ; i++)
        await db.insert('tabAccounts', { ...row, readerAddress: `reader-${i}` })
    })
    expect(await read(t)).toEqual(none)
    await addPair(t, TAB, { voucher: paid })
    await expect(read(t)).rejects.toThrow('COUNT_LIMIT')
  })

  it('has room for its rows below the document-read limit of a function', () => {
    // Four ranges, and a pair for each settlement that names no contract.
    const most = 4 * (OTHER_CONTRACTS_READ + 1) + OTHER_CONTRACTS_READ
    expect(most).toBe(15_004)
    expect(most).toBeLessThan(16_384)
  })
})

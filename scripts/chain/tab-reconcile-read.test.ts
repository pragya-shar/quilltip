/**
 * The reconciliation's chain read (#573): the granted marks of the unmarked
 * keys, the Tab contract's `account(reader)` and `gift(reader)` at a ledger
 * L0, `paid(reader, key_id, writer)` for each pair, and the account and gift
 * again at L1, in steps of a bounded number of view calls.
 */
import { describe, expect, it } from 'vitest'
import {
  CALLS_PER_RUN,
  NEW_READ,
  READ_ATTEMPTS,
  advanceRead,
  endOfLedgerEventId,
  type ChainRead,
  type ReadProgress,
} from '../../convex/chain/tabReconcile'
import type { RpcClient } from '../../convex/lib/chain/rpc'
import shared from '../../contracts/shared/test-vectors.json'
import { rpcEventId } from './coreEvents'
import { seedAddress } from './fixtures'
import { fakeTabRpc, type FakeTab } from './tab-views'

const PASSPHRASE = shared.network.passphrase
const TAB = shared.tab_contract
const READER = shared.vouchers[0]!.reader
const WRITER = shared.vouchers[0]!.writer
const OTHER = seedAddress(41)
const chain = { passphrase: PASSPHRASE }

const still = (o: Partial<FakeTab> = {}): FakeTab => ({
  ledger: () => 900,
  balance: () => BigInt(5_000_000),
  gift: () => BigInt(300_000),
  paid: (keyId) => BigInt(keyId * 1000),
  granted: () => false,
  ...o,
})

/** Runs `advanceRead` until it finishes; returns the calls of each step. */
async function readAll(
  rpc: RpcClient,
  log: string[],
  pairs: Array<{ keyId: number; writer: string }>,
  unmarked: number[],
  budget = CALLS_PER_RUN
): Promise<{ read: ChainRead; steps: number[]; progress: ReadProgress[] }> {
  let progress = NEW_READ
  const steps: number[] = []
  const seen: ReadProgress[] = []
  for (let i = 0; i < 100; i++) {
    const before = log.length
    const step = await advanceRead(
      rpc,
      chain,
      TAB,
      READER,
      pairs,
      unmarked,
      progress,
      budget
    )
    steps.push(log.length - before)
    if ('read' in step) return { read: step.read, steps, progress: seen }
    progress = step.progress
    seen.push(progress)
  }
  throw new Error('the read did not finish')
}

const pairs = [
  { keyId: 0, writer: WRITER },
  { keyId: 2, writer: OTHER },
]

describe('reconciliation chain read (#573)', () => {
  it('reads the marks, the account, every pair and the account again', async () => {
    const { rpc, log } = fakeTabRpc(still({ granted: (k) => k === 3 }))
    const { read, steps } = await readAll(rpc, log, pairs, [1, 3])
    expect(log).toEqual([
      'is_granted_key',
      'is_granted_key',
      'account',
      'gift',
      'paid',
      'paid',
      'account',
      'gift',
    ])
    expect(steps).toEqual([8])
    // One ledger throughout: no window to check.
    expect(read).toEqual({
      ledger: 900,
      balance: '5000000',
      gift: '300000',
      granted: [3],
      paid: [
        { keyId: 0, writer: WRITER, paid: '0' },
        { keyId: 2, writer: OTHER, paid: '2000' },
      ],
    })
  })

  it('reads 200 marks and 200 pairs in steps of at most CALLS_PER_RUN calls while the ledger moves every 25 calls', async () => {
    const keys = Array.from({ length: 200 }, (_, i) => i)
    const many = keys.map((keyId) => ({ keyId, writer: WRITER }))
    const { rpc, log } = fakeTabRpc(
      still({
        ledger: (n) => 900 + Math.floor(n / 25),
        granted: (k) => k === 5 || k === 7,
      })
    )
    const { read, steps } = await readAll(rpc, log, many, keys)
    expect(log).toHaveLength(200 + 2 + 200 + 2)
    expect(Math.max(...steps)).toBeLessThanOrEqual(CALLS_PER_RUN)
    expect(steps.length).toBeGreaterThanOrEqual(Math.ceil(404 / CALLS_PER_RUN))
    expect(read.granted).toEqual([5, 7])
    expect(read.paid).toHaveLength(200)
    expect(read.paid[199]).toEqual({
      keyId: 199,
      writer: WRITER,
      paid: '199000',
    })
    // The opening read was at call 200, the closing one at call 402.
    expect(read.fromLedger).toBe(900 + Math.floor(200 / 25))
    expect(read.ledger).toBe(900 + Math.floor(402 / 25))
  })

  it('never starts the account read with fewer than two calls left in a step', async () => {
    const { rpc, log } = fakeTabRpc(still())
    const { steps } = await readAll(rpc, log, pairs, [1, 2, 3], 4)
    // Marks 3 then the opening pair waits; pairs 2, closing pair 2.
    expect(steps).toEqual([3, 4, 2])
  })

  it('starts the account and pair reads again when a pair is read at a ledger before the opening read, and keeps the marks', async () => {
    // Call 3 (the first pair) is answered by a node one ledger behind.
    const { rpc, log } = fakeTabRpc(
      still({ ledger: (n) => (n === 3 ? 899 : 900), granted: (k) => k === 1 })
    )
    const { read } = await readAll(rpc, log, pairs, [1])
    expect(log).toEqual([
      'is_granted_key',
      'account',
      'gift',
      'paid',
      'account',
      'gift',
      'paid',
      'paid',
      'account',
      'gift',
    ])
    expect(read.granted).toEqual([1])
    expect(read.ledger).toBe(900)
  })

  it('starts again when the balance or the gift changed between the opening and closing reads', async () => {
    // A settlement lands after the opening read of the first try.
    const { rpc, log } = fakeTabRpc(
      still({
        ledger: (n) => (n < 4 ? 900 : 901),
        balance: (n) => BigInt(n < 4 ? 5_000_000 : 4_000_000),
        paid: (keyId, _w, n) => BigInt(n < 4 ? 0 : keyId === 0 ? 1_000_000 : 0),
      })
    )
    const { read, progress } = await readAll(rpc, log, pairs, [])
    expect(progress.at(-1)!.restarts).toBe(1)
    expect(read).toMatchObject({
      ledger: 901,
      balance: '4000000',
      paid: [
        { keyId: 0, paid: '1000000' },
        { keyId: 2, paid: '0' },
      ],
    })
    // The second try ran at one ledger.
    expect(read.fromLedger).toBeUndefined()
    expect(log).toHaveLength(6 + 6)
  })

  it('starts again when the account and gift were read at different ledgers', async () => {
    const { rpc, log } = fakeTabRpc(
      still({ ledger: (n) => (n === 1 ? 901 : 902) })
    )
    const { read } = await readAll(rpc, log, [], [])
    expect(log).toEqual([
      'account',
      'gift',
      'account',
      'gift',
      'account',
      'gift',
    ])
    expect(read.ledger).toBe(902)
  })

  it(`gives up after ${READ_ATTEMPTS} reads that each moved`, async () => {
    const { rpc, log } = fakeTabRpc(
      still({ balance: (n) => BigInt(5_000_000 - n) })
    )
    await expect(readAll(rpc, log, pairs, [])).rejects.toThrow(/chain moved/)
    expect(log).toHaveLength(READ_ATTEMPTS * 6)
  })

  it('a reader without an account on chain has balance 0', async () => {
    const { rpc, log } = fakeTabRpc(still({ balance: () => null }))
    const { read } = await readAll(rpc, log, [pairs[0]!], [])
    expect(read).toMatchObject({ balance: '0', ledger: 900 })
  })

  it('the reconciliation balance sorts after every event of its ledger and before the next', () => {
    const id = endOfLedgerEventId(7_000_000)
    expect(id).toHaveLength(rpcEventId(7_000_000, 1, 1, 0).length)
    expect(id > rpcEventId(7_000_000, 1, 1, 0)).toBe(true)
    expect(id > rpcEventId(7_000_000, 1_048_575, 4095, 9)).toBe(true)
    expect(id < rpcEventId(7_000_001, 1, 1, 0)).toBe(true)
  })
})

/**
 * The reconciliation's chain read (#573): the granted marks of the unmarked
 * keys, the Tab contract's `account(reader)` and `gift(reader)` at a ledger
 * L0, `paid(reader, key_id, writer)` for each pair, and the account and gift
 * again at L1, in steps of a bounded number of view calls.
 */
import { describe, expect, it } from 'vitest'
import {
  CALLS_PER_RUN,
  INDEXER_POLL_MS,
  INDEXER_WAIT_MS,
  NEW_READ,
  READ_ATTEMPTS,
  RECONCILE_ATTEMPTS,
  advanceRead,
  coveredLedgerOf,
  endOfLedgerEventId,
  reconcileWhenIndexed,
  type ChainRead,
  type ReadProgress,
  type ReconcileResult,
  type ReconcileSteps,
} from '../../convex/chain/tabReconcile'
import type { Id } from '../../convex/_generated/dataModel'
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
      marksRead: [1, 3],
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

describe('waiting for the indexer before the check (#648)', () => {
  const SNAP = {
    tabAccountId: 'account' as Id<'tabAccounts'>,
    readerAddress: READER,
    tabContractId: TAB,
    digest: 'digest',
    pairs: [{ keyId: 0, writer: WRITER }],
    unmarkedKeyIds: [],
  }
  const read = (ledger: number): ChainRead => ({
    ledger,
    balance: '5',
    paid: [{ keyId: 0, writer: WRITER, paid: '10' }],
  })
  const refused = (
    reason: Extract<ReconcileResult, { status: 'refused' }>['reason']
  ): ReconcileResult => ({ status: 'refused', reason, detail: reason })
  const dryRun = (
    ledger: number
  ): Extract<ReconcileResult, { ledger: number }> => ({
    status: 'dry_run',
    ledger,
    before: {
      confirmedBalance: '15',
      outstanding: '0',
      settledUnindexed: '10',
      spendable: '5',
    },
    after: {
      confirmedBalance: '5',
      outstanding: '0',
      settledUnindexed: '0',
      spendable: '5',
    },
    pairs: [],
  })

  /**
   * Steps with a clock that moves only in `sleep`. `covered(now)` is the
   * indexer's covered ledger; `results` answer the checks in order; reads
   * are at 1000, 1001, 1002 ...
   */
  function fake(o: {
    covered: (now: number) => number | null
    results: ReconcileResult[]
    snapshot?: typeof SNAP | null
  }) {
    let now = 0
    const log = {
      snapshots: 0,
      reads: [] as number[],
      checked: [] as Array<{ ledger: number; covered: number | null }>,
      sleeps: [] as number[],
    }
    const steps: ReconcileSteps = {
      snapshot: async () => {
        log.snapshots++
        return o.snapshot === undefined ? SNAP : o.snapshot
      },
      readChain: async () => {
        const r = read(1000 + log.reads.length)
        log.reads.push(r.ledger)
        return r
      },
      coveredLedger: async () => o.covered(now),
      reconcile: async (_snap, r) => {
        log.checked.push({ ledger: r.ledger, covered: o.covered(now) })
        const next = o.results.shift()
        if (!next) throw new Error('no result left')
        return next
      },
      now: () => now,
      sleep: async (ms) => {
        if (log.sleeps.length > 1000) throw new Error('waited without a limit')
        log.sleeps.push(ms)
        now += ms
      },
    }
    return { steps, log }
  }

  it('returns a read that goes on in another invocation as is: no wait, no check', async () => {
    const { steps, log } = fake({ covered: () => 0, results: [] })
    const continuing = {
      status: 'continuing',
      invocation: 1,
      marksRead: 50,
      pairsRead: 0,
      resume: {},
    } as unknown as Extract<ReconcileResult, { status: 'continuing' }>
    steps.readChain = async () => continuing
    expect(await reconcileWhenIndexed(steps)).toEqual(continuing)
    expect(log).toMatchObject({ snapshots: 1, checked: [], sleeps: [] })
  })

  it('checks at once when the indexer has applied the ledger read', async () => {
    const { steps, log } = fake({
      covered: () => 1000,
      results: [dryRun(1000)],
    })
    expect(await reconcileWhenIndexed(steps)).toEqual(dryRun(1000))
    expect(log).toMatchObject({ snapshots: 1, reads: [1000], sleeps: [] })
  })

  it('starts the wait for the indexer when a slow read is in, not before it', async () => {
    // The read takes 200 s; the indexer covers it 40 s after that.
    const { steps, log } = fake({
      covered: (now) => (now >= 240_000 ? 1008 : 992),
      results: [dryRun(1000)],
    })
    const readChain = steps.readChain
    steps.readChain = async (snap) => {
      await steps.sleep(200_000)
      return readChain(snap)
    }
    expect(await reconcileWhenIndexed(steps)).toEqual(dryRun(1000))
    expect(log.checked).toEqual([{ ledger: 1000, covered: 1008 }])
  })

  it('polls every 5 s until the indexer covers the read, then checks', async () => {
    // The indexer's next run, 40 s later, covers ledger 1008.
    const { steps, log } = fake({
      covered: (now) => (now >= 40_000 ? 1008 : 992),
      results: [dryRun(1000)],
    })
    expect(await reconcileWhenIndexed(steps)).toEqual(dryRun(1000))
    expect(log.sleeps).toEqual(Array(8).fill(INDEXER_POLL_MS))
    expect(log.checked).toEqual([{ ledger: 1000, covered: 1008 }])
  })

  it('stops waiting at the limit and leaves the refusal to the check', async () => {
    const { steps, log } = fake({
      covered: () => 990,
      results: [refused('INDEXER_BEHIND')],
    })
    expect(await reconcileWhenIndexed(steps)).toEqual(refused('INDEXER_BEHIND'))
    expect(log.sleeps.reduce((a, b) => a + b, 0)).toBe(INDEXER_WAIT_MS)
    expect(log.checked).toEqual([{ ledger: 1000, covered: 990 }])
    expect(log.reads).toEqual([1000])
  })

  it('does not wait when the indexer cannot catch up', async () => {
    const { steps, log } = fake({
      covered: () => null,
      results: [refused('INDEXER_BEHIND')],
    })
    expect(await reconcileWhenIndexed(steps)).toEqual(refused('INDEXER_BEHIND'))
    expect(log.sleeps).toEqual([])
  })

  it('after CHANGED or STALE_READ: a new snapshot and a new read, at most three times', async () => {
    for (const reason of ['CHANGED', 'STALE_READ'] as const) {
      const ok = fake({
        covered: () => 2000,
        results: [refused(reason), dryRun(1001)],
      })
      expect(await reconcileWhenIndexed(ok.steps)).toEqual(dryRun(1001))
      expect(ok.log).toMatchObject({ snapshots: 2, reads: [1000, 1001] })

      const busy = fake({
        covered: () => 2000,
        results: Array.from({ length: 5 }, () => refused(reason)),
      })
      expect(await reconcileWhenIndexed(busy.steps)).toEqual(refused(reason))
      expect(busy.log.reads).toHaveLength(RECONCILE_ATTEMPTS)
      expect(busy.log.snapshots).toBe(RECONCILE_ATTEMPTS)
    }
  })

  it('returns every other answer at once', async () => {
    for (const answer of [
      refused('INDEXER_BEHIND'),
      refused('EVENTS_UNHANDLED'),
      refused('MISSING_READ'),
      refused('MISMATCH_PAID'),
      refused('BALANCE_MISMATCH'),
      refused('NOT_FOUND'),
      dryRun(1000),
      { ...dryRun(1000), status: 'applied' as const },
      { ...dryRun(1000), status: 'nothing_to_do' as const },
    ]) {
      const { steps, log } = fake({ covered: () => 2000, results: [answer] })
      expect(await reconcileWhenIndexed(steps)).toEqual(answer)
      expect(log.reads).toEqual([1000])
    }
  })

  it('the wait limit holds for all attempts together', async () => {
    // Behind on every read; the account changes every time.
    const { steps, log } = fake({
      covered: () => 990,
      results: [refused('CHANGED'), refused('CHANGED'), refused('CHANGED')],
    })
    expect(await reconcileWhenIndexed(steps)).toEqual(refused('CHANGED'))
    expect(log.reads).toHaveLength(RECONCILE_ATTEMPTS)
    expect(log.sleeps.reduce((a, b) => a + b, 0)).toBe(INDEXER_WAIT_MS)
  })

  it('NOT_FOUND when the reader has no tab account', async () => {
    const { steps, log } = fake({
      covered: () => 2000,
      results: [],
      snapshot: null,
    })
    expect(await reconcileWhenIndexed(steps)).toMatchObject({
      status: 'refused',
      reason: 'NOT_FOUND',
    })
    expect(log.reads).toEqual([])
  })

  it('the covered ledger is used only while the indexer runs in this epoch', () => {
    const cursor = (
      status: 'OK' | 'LAGGING' | 'BEHIND_RETENTION' | 'RESET_DETECTED',
      chainEpoch = 'e1'
    ) => ({ status, chainEpoch, lastLedger: 1000 })
    expect(coveredLedgerOf(cursor('OK'), 'e1')).toBe(1000)
    expect(coveredLedgerOf(cursor('LAGGING'), 'e1')).toBe(1000)
    expect(coveredLedgerOf(cursor('BEHIND_RETENTION'), 'e1')).toBeNull()
    expect(coveredLedgerOf(cursor('RESET_DETECTED'), 'e1')).toBeNull()
    expect(coveredLedgerOf(cursor('OK', 'e0'), 'e1')).toBeNull()
    expect(coveredLedgerOf(null, 'e1')).toBeNull()
  })
})

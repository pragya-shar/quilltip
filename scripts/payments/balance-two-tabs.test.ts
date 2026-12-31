/**
 * Two tabs never run one queued tip: the send queue's rule 5, over the
 * lock across tabs (`lib/browser/crossTabLock.ts`, tested on its own in
 * scripts/browser/cross-tab-lock.test.ts). Two queues
 * stand for two tabs of one browser: one stored outbox, one lock manager.
 */
import { describe, expect, it, vi } from 'vitest'
import {
  withCrossTabLock,
  type LockManagerLike,
} from '../../lib/browser/crossTabLock'
import { createOutbox, type OutboxEntry } from '../../lib/payments/outbox'
import {
  createSendQueue,
  tipLockName,
  type QueueBinding,
  type QueueSigner,
} from '../../lib/payments/send-queue'
import type { JobStatus } from '../../lib/payments/tip-machine'
import type { TabTipOutcome } from '../../lib/tab-ui/tip-flow'
import { sendBalanceTip } from '../../lib/payments/tip'
import type {
  PreparedTabTip,
  SignTabTipResult,
  SubmittedTabTip,
} from '../../lib/stellar/v2/tab'
import { createWebLocks } from '../browser/webLocks'

const A: QueueBinding = { userId: 'user-a', readerAddress: 'GREADERA' }

function memoryStore() {
  const data = new Map<string, string>()
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
  }
}

/** When every tip here was made, unless a case says otherwise. One time for
 * the file: the queue knows a press by its id and its time, so a tip that is
 * stored and one that is queued must carry the same. */
const MADE_AT = Date.now()

const entry = (o: Partial<OutboxEntry> = {}): OutboxEntry => ({
  requestId: 'req-1',
  userId: A.userId,
  articleId: 'article-1',
  passage: null,
  amountCents: 100,
  estimate: '10000000',
  createdAt: MADE_AT,
  meta: { articleTitle: 'Article', writerName: 'Ada', href: null },
  ...o,
})

/** A tab: its own outbox over the shared store, its own queue and signer. */
function tab(
  name: string,
  store: ReturnType<typeof memoryStore>,
  locks: LockManagerLike | null | 'none',
  send: QueueSigner['send']
) {
  const outbox = createOutbox(store)
  const reports: Array<[string, JobStatus]> = []
  const signer: QueueSigner = {
    scope: { readerAddress: A.readerAddress },
    send,
  }
  const queue = createSendQueue(A, {
    context: () => ({ binding: A, signer, keyId: 0 }),
    outbox,
    // Pass through: each test's signer stands in for the server.
    convex: {
      prepareTip: async () => undefined as never,
      submitTip: async () => undefined as never,
    },
    newRequestId: () => `${name}-fresh`,
    report: (id, job) => reports.push([id, job]),
    lock:
      locks === 'none'
        ? // The queue as it was before the lock: every tab runs the job.
          async (_lockName, fn) => ({ ran: true, value: await fn() })
        : (lockName, fn) =>
            withCrossTabLock(lockName, fn, { ifAvailable: true, locks }),
    // This browser has locks exactly when the stand-in is given.
    locksSupported: () => locks !== null,
  })
  return { outbox, queue, reports }
}

const accepted: TabTipOutcome = {
  kind: 'accepted',
  receiptId: 'r',
  amount: '1',
  writer: 'GW',
  alreadyAccepted: false,
}

describe('two tabs and one queued tip', () => {
  it('runs the tip in one tab only while the other tab holds it', async () => {
    const store = memoryStore()
    const locks = createWebLocks()
    let finish!: () => void
    let started!: () => void
    const running = new Promise<void>((r) => (started = r))
    const calls: string[] = []
    const one = tab('one', store, locks, async () => {
      calls.push('one')
      started()
      await new Promise<void>((r) => (finish = r))
      return accepted
    })
    const two = tab('two', store, locks, async () => {
      calls.push('two')
      return accepted
    })
    one.outbox.put(entry(), true)
    one.queue.enqueue(entry())
    // Tab one holds the lock and runs the tip.
    await running
    // The other tab resumes the same stored entry (a storage event).
    two.queue.enqueue(two.outbox.list(A.userId)[0]!)
    await two.queue.idle()
    expect(calls).toEqual(['one'])
    finish()
    await one.queue.idle()
    expect(calls).toEqual(['one'])
  })

  it('keeps one lock for the tip after a fresh prepare renames its request', async () => {
    const store = memoryStore()
    const locks = createWebLocks()
    let finish!: () => void
    let renamed!: () => void
    const hasRenamed = new Promise<void>((r) => (renamed = r))
    const calls: string[] = []
    const one = tab('one', store, locks, async (_e, _k, deps) => {
      calls.push('one')
      // A fresh prepare: the entry now has a new request id.
      deps.renameRequest('req-1', 'one-fresh')
      renamed()
      await new Promise<void>((r) => (finish = r))
      return accepted
    })
    const two = tab('two', store, locks, async () => {
      calls.push('two')
      return accepted
    })
    one.outbox.put(entry(), true)
    one.queue.enqueue(entry())
    await hasRenamed
    const stored = two.outbox.list(A.userId)[0]!
    expect(stored).toMatchObject({ requestId: 'one-fresh', originId: 'req-1' })
    expect(tipLockName(stored)).toBe(tipLockName(entry()))
    two.queue.enqueue(stored)
    await two.queue.idle()
    expect(calls).toEqual(['one'])
    finish()
    await one.queue.idle()
  })

  it('reads the entry again under the lock: a tip the other tab ended is not run', async () => {
    const store = memoryStore()
    const locks = createWebLocks()
    const calls: string[] = []
    const one = tab('one', store, locks, async () => {
      calls.push('one')
      return accepted
    })
    const two = tab('two', store, locks, async () => {
      calls.push('two')
      return accepted
    })
    one.outbox.put(entry(), true)
    const seenByTwo = two.outbox.list(A.userId)[0]!
    one.queue.enqueue(entry())
    await one.queue.idle()
    // The server's answer in the first tab ended it and removed it.
    one.outbox.remove('req-1')
    two.queue.enqueue(seenByTwo)
    await two.queue.idle()
    expect(calls).toEqual(['one'])
  })

  it('sends nothing in a browser without locks across tabs', async () => {
    const store = memoryStore()
    const calls: string[] = []
    const lone = tab('lone', store, null, async () => {
      calls.push('lone')
      return accepted
    })
    lone.outbox.put(entry(), true)
    lone.queue.enqueue(entry())
    await lone.queue.idle()
    expect(calls).toEqual([])
    // Unsigned: nothing left the device, and it says so.
    expect(lone.reports.at(-1)).toEqual([
      'req-1',
      { status: 'failed', code: 'NOT_SENT' },
    ])
    expect(lone.outbox.list(A.userId)).toHaveLength(0)
    // Signed by an earlier page: kept, not known, for the server's answer.
    const signedEntry = entry({
      requestId: 'req-2',
      submit: { signature: 's' } as never,
    })
    lone.outbox.put(signedEntry, true)
    lone.queue.enqueue(signedEntry)
    await lone.queue.idle()
    expect(lone.reports.at(-1)).toEqual(['req-2', { status: 'checking' }])
    expect(lone.outbox.list(A.userId)).toHaveLength(1)
  })
})

/**
 * The order: tab 2 reads the local ledger, tab 1
 * submits and commits, tab 2's compare-and-set fails, it gets
 * `retry_prepare`, renames the shared entry and prepares a new request id,
 * which the server accepts as a second tip for one press.
 */
function twoTabRace(locks: LockManagerLike | 'none') {
  const store = memoryStore()
  // The server: one prepared row per request id, one acceptance per row.
  const accepted = new Set<string>()
  const prepareTip = async (args: { requestId: string }) =>
    ({
      prepareId: `p-${args.requestId}`,
      receipt: {
        amount: '1',
        articleId: 'A',
        clientRef: `ref-${args.requestId}`,
        contentHash: 'H',
        cumulativeAfter: '1',
        highlightId: null,
        seq: 1,
      },
    }) as unknown as PreparedTabTip
  const submitTip = async (args: { prepareId: string }) => {
    accepted.add(args.prepareId)
    return {
      receiptId: `r-${args.prepareId}`,
      receipt: { amount: '1' },
      voucher: { writer: 'GW' },
      alreadyAccepted: false,
    } as unknown as SubmittedTabTip
  }
  const signed = (p: PreparedTabTip): SignTabTipResult =>
    ({
      kind: 'signed',
      submit: { prepareId: p.prepareId, receipt: p.receipt, signature: 's' },
    }) as unknown as SignTabTipResult
  let tabOneDone!: () => void
  const oneCommitted = new Promise<void>((r) => (tabOneDone = r))
  // Tab 2 is frozen in its first sign.
  let twoEntered!: () => void
  const twoFrozen = new Promise<void>((r) => (twoEntered = r))
  // Tab 1's job has ended, whether it ran the tip or found it held.
  let oneEnded!: () => void
  const oneIdle = new Promise<void>((r) => (oneEnded = r))
  let twoSigns = 0
  const sendWith =
    (
      sign: (p: PreparedTabTip) => Promise<SignTabTipResult>,
      after?: () => void
    ) =>
    async (
      e: OutboxEntry,
      keyId: number,
      deps: Parameters<QueueSigner['send']>[2]
    ) => {
      const out = await sendBalanceTip(e, keyId, {
        ...deps,
        prepareTip: (a) => deps.prepareTip(a).then(() => prepareTip(a)),
        submitTip: (a) => deps.submitTip(a).then(() => submitTip(a)),
        sign,
        commit: async () => after?.(),
      })
      return out
    }
  const one = tab(
    'one',
    store,
    locks,
    sendWith(
      async (p) => signed(p),
      () => tabOneDone()
    )
  )
  const two = tab(
    'two',
    store,
    locks,
    sendWith(async (p) => {
      twoSigns++
      if (twoSigns === 1) {
        // Frozen between its ledger read and its write, until tab 1 has
        // either committed (the compare-and-set then fails) or ended
        // without running the tip.
        twoEntered()
        const lost = await Promise.race([
          oneCommitted.then(() => true),
          oneIdle.then(() => false),
        ])
        if (lost) return { kind: 'retry_prepare' } as SignTabTipResult
      }
      return signed(p)
    })
  )
  return { one, two, accepted, twoFrozen, oneEnded }
}

describe('a second acceptance from two tabs', () => {
  const runRace = async (locks: LockManagerLike | 'none') => {
    const race = twoTabRace(locks)
    race.one.outbox.put(entry(), true)
    const shared = race.two.outbox.list(A.userId)[0]!
    // Tab 2 starts first and freezes in its sign; tab 1 then runs.
    race.two.queue.enqueue(shared)
    await race.twoFrozen
    // The clock moves on, and it is still the same tip: the stored one.
    const frozenAt = Date.now()
    await vi.waitUntil(() => Date.now() > frozenAt, { interval: 1 })
    race.one.queue.enqueue(shared)
    await race.one.queue.idle()
    race.oneEnded()
    await race.two.queue.idle()
    return race.accepted
  }

  it('is reached without the lock: two tips accepted for one press', async () => {
    const accepted = await runRace('none')
    expect([...accepted].sort()).toEqual(['p-req-1', 'p-two-fresh'])
  })

  it('cannot happen with the lock: one tip accepted', async () => {
    const accepted = await runRace(createWebLocks())
    expect(accepted.size).toBe(1)
  })
})

describe('a lock request that fails in a browser that has locks', () => {
  it('is treated as held: nothing is sent and the shared entry stays', async () => {
    const store = memoryStore()
    const outbox = createOutbox(store)
    const reports: Array<[string, JobStatus]> = []
    let sends = 0
    const signer: QueueSigner = {
      scope: { readerAddress: A.readerAddress },
      send: async () => {
        sends++
        return accepted
      },
    }
    const queue = createSendQueue(A, {
      context: () => ({ binding: A, signer, keyId: 0 }),
      outbox,
      convex: {
        prepareTip: async () => undefined as never,
        submitTip: async () => undefined as never,
      },
      newRequestId: () => 'fresh',
      report: (id, job) => reports.push([id, job]),
      lock: async () => ({ ran: false, reason: 'unsupported' }),
      locksSupported: () => true,
    })
    outbox.put(entry(), true)
    queue.enqueue(entry())
    await queue.idle()
    expect(sends).toBe(0)
    expect(outbox.list(A.userId)).toHaveLength(1)
    expect(reports.at(-1)).toEqual(['req-1', { status: 'checking' }])
  })
})

describe('a lock taken away while the tip ran', () => {
  it('reports the tip as not known, and leaves the entry', async () => {
    const outbox = createOutbox(memoryStore())
    const reports: Array<[string, JobStatus]> = []
    const queue = createSendQueue(A, {
      context: () => ({
        binding: A,
        signer: {
          scope: { readerAddress: A.readerAddress },
          send: async () => accepted,
        },
        keyId: 0,
      }),
      outbox,
      convex: {
        prepareTip: async () => undefined as never,
        submitTip: async () => undefined as never,
      },
      newRequestId: () => 'fresh',
      report: (id, job) => reports.push([id, job]),
      lock: async () => ({ ran: false, reason: 'lost' }),
      locksSupported: () => true,
    })
    outbox.put(entry(), true)
    queue.enqueue(entry())
    await queue.idle()
    expect(reports.at(-1)).toEqual(['req-1', { status: 'checking' }])
    expect(outbox.list(A.userId)).toHaveLength(1)
  })
})

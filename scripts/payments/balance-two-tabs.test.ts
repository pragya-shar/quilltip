/**
 * Two tabs never run one queued tip: the lock across tabs
 * (`lib/browser/crossTabLock.ts`) and the send queue's rule 5. Two queues
 * stand for two tabs of one browser: one stored outbox, one lock manager.
 */
import { describe, expect, it } from 'vitest'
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
import { createWebLocks } from './webLocks'

const A: QueueBinding = { userId: 'user-a', readerAddress: 'GREADERA' }

function memoryStore() {
  const data = new Map<string, string>()
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
  }
}

const entry = (o: Partial<OutboxEntry> = {}): OutboxEntry => ({
  requestId: 'req-1',
  userId: A.userId,
  articleId: 'article-1',
  passage: null,
  amountCents: 100,
  estimate: '10000000',
  createdAt: Date.now(),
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

describe('withCrossTabLock', () => {
  it('runs one holder at a time, and a waiter after it', async () => {
    const locks = createWebLocks()
    const order: string[] = []
    let open!: () => void
    const first = withCrossTabLock(
      'n',
      () =>
        new Promise<void>((resolve) => {
          order.push('first in')
          open = () => {
            order.push('first out')
            resolve()
          }
        }),
      { locks }
    )
    const second = withCrossTabLock(
      'n',
      async () => void order.push('second in'),
      { locks }
    )
    await Promise.resolve()
    open()
    await Promise.all([first, second])
    expect(order).toEqual(['first in', 'first out', 'second in'])
  })

  it('reports "held" with ifAvailable and does not run', async () => {
    const locks = createWebLocks()
    let release!: () => void
    const holder = withCrossTabLock(
      'n',
      () => new Promise<void>((r) => (release = r)),
      { locks }
    )
    let ran = false
    const tried = await withCrossTabLock('n', async () => void (ran = true), {
      ifAvailable: true,
      locks,
    })
    expect(tried).toEqual({ ran: false, reason: 'held' })
    expect(ran).toBe(false)
    release()
    expect(await holder).toEqual({ ran: true, value: undefined })
  })

  it('releases the lock when the holder throws, and rejects', async () => {
    const locks = createWebLocks()
    await expect(
      withCrossTabLock(
        'n',
        async () => {
          throw new Error('boom')
        },
        { locks }
      )
    ).rejects.toThrow('boom')
    expect(locks.held.has('n')).toBe(false)
    expect(
      await withCrossTabLock('n', async () => 7, { ifAvailable: true, locks })
    ).toEqual({ ran: true, value: 7 })
  })

  it('is "unsupported" with no lock manager, or when the request throws', async () => {
    let ran = false
    const fn = async () => void (ran = true)
    expect(await withCrossTabLock('n', fn, { locks: null })).toEqual({
      ran: false,
      reason: 'unsupported',
    })
    const throwing: LockManagerLike = {
      request: async () => {
        throw new Error('SecurityError')
      },
    }
    expect(await withCrossTabLock('n', fn, { locks: throwing })).toEqual({
      ran: false,
      reason: 'unsupported',
    })
    expect(ran).toBe(false)
  })
})

describe('two tabs and one queued tip', () => {
  it('runs the tip in one tab only while the other tab holds it', async () => {
    const store = memoryStore()
    const locks = createWebLocks()
    let finish!: () => void
    const calls: string[] = []
    const one = tab('one', store, locks, async () => {
      calls.push('one')
      await new Promise<void>((r) => (finish = r))
      return accepted
    })
    const two = tab('two', store, locks, async () => {
      calls.push('two')
      return accepted
    })
    one.outbox.put(entry(), true)
    one.queue.enqueue(entry())
    await new Promise((r) => setTimeout(r, 0))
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
    const calls: string[] = []
    const one = tab('one', store, locks, async (_e, _k, deps) => {
      calls.push('one')
      // A fresh prepare: the entry now has a new request id.
      deps.renameRequest('req-1', 'one-fresh')
      await new Promise<void>((r) => (finish = r))
      return accepted
    })
    const two = tab('two', store, locks, async () => {
      calls.push('two')
      return accepted
    })
    one.outbox.put(entry(), true)
    one.queue.enqueue(entry())
    await new Promise((r) => setTimeout(r, 0))
    const renamed = two.outbox.list(A.userId)[0]!
    expect(renamed).toMatchObject({ requestId: 'one-fresh', originId: 'req-1' })
    expect(tipLockName(renamed)).toBe(tipLockName(entry()))
    two.queue.enqueue(renamed)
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
    // The first tab's server read ended it and removed it.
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
    // Signed by an earlier page: kept, not known, for the server's read.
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
 * The order from the read of 780: tab 2 reads the local ledger, tab 1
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
        // Frozen between its ledger read and its write. If tab 1 submits
        // and commits meanwhile, the compare-and-set fails.
        const lost = await Promise.race([
          oneCommitted.then(() => true),
          new Promise<boolean>((r) => setTimeout(() => r(false), 30)),
        ])
        if (lost) return { kind: 'retry_prepare' } as SignTabTipResult
      }
      return signed(p)
    })
  )
  return { one, two, accepted }
}

describe('the second acceptance from two tabs (read of 780, High 2)', () => {
  const runRace = async (locks: LockManagerLike | 'none') => {
    const race = twoTabRace(locks)
    race.one.outbox.put(entry(), true)
    const shared = race.two.outbox.list(A.userId)[0]!
    // Tab 2 starts first and freezes in its sign; tab 1 then runs.
    race.two.queue.enqueue(shared)
    await new Promise((r) => setTimeout(r, 0))
    race.one.queue.enqueue(entry())
    await Promise.all([race.one.queue.idle(), race.two.queue.idle()])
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

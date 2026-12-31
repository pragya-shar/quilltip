// @vitest-environment happy-dom
/**
 * Rules of the send queue and the store that the earlier tests did not pin:
 * a voucher that may have left the device is never marked waiting; the
 * queue never waits for another tab's lock; a waiting tip's Send counts only
 * under the pair it was pressed in, and goes with everything of a reader.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { withCrossTabLock } from '../../lib/browser/crossTabLock'
import { createOutbox, type OutboxEntry } from '../../lib/payments/outbox'
import {
  createSendQueue,
  tipLockName,
  type QueueBinding,
  type QueueSigner,
} from '../../lib/payments/send-queue'
import { paymentsStore } from '../../lib/payments/store'
import { paymentsActions } from '../../lib/payments/storeActions'
import { readerItemsOf, sendingItemOf } from '../../lib/payments/views'
import { rowWords } from '../../components/pocket/copy'
import { NO_ANSWER_MS, OUTBOX_MAX_AGE_MS } from '../../lib/payments/outbox'
import type { JobStatus } from '../../lib/payments/tip-machine'
import { sendBalanceTip } from '../../lib/payments/tip'
import type { SignTabTipResult } from '../../lib/stellar/v2/tab'
import { installWebLocks } from '../browser/webLocks'
import { freshWebLocks } from './freshLocks'
import { A, A_AGAIN, tokenNames } from './sessionToken'

installWebLocks()

const READER: QueueBinding = { userId: 'user-a', readerAddress: 'GREADERA' }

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

const tip = (o: Partial<OutboxEntry> = {}): OutboxEntry => ({
  requestId: 'pressed-1',
  userId: READER.userId,
  pressedFor: A,
  articleId: 'article-1',
  passage: null,
  amountCents: 100,
  estimate: '1',
  createdAt: MADE_AT,
  meta: { articleTitle: 'T', writerName: 'W', href: null },
  ...o,
})

const signed = (prepareId: string) =>
  ({
    kind: 'signed',
    submit: {
      prepareId,
      receipt: {
        amount: '1',
        articleId: 'aa',
        clientRef: prepareId,
        contentHash: 'cc',
        cumulativeAfter: '1',
        highlightId: null,
        seq: 1,
      },
      signature: `sig-${prepareId}`,
    },
  }) as unknown as SignTabTipResult

/**
 * A queue over the real tip flow. `allowed` is the session check; the
 * submit call runs `onSubmit` first (where a test changes the session).
 */
function queueWith(o: {
  outbox: ReturnType<typeof createOutbox>
  allowed: { value: boolean }
  onSubmit: () => Promise<never> | Promise<unknown>
  lock?: boolean
}) {
  const reports: Array<[string, JobStatus]> = []
  const signer: QueueSigner = {
    scope: { readerAddress: READER.readerAddress },
    send: (e, keyId, deps) =>
      sendBalanceTip(e, keyId, {
        ...deps,
        sign: async (p) =>
          signed((p as unknown as { prepareId: string }).prepareId),
        commit: async () => {},
        sleep: async () => {},
      }),
  }
  const queue = createSendQueue(READER, {
    context: () => ({ binding: READER, signer, keyId: 0 }),
    mayStart: () => o.allowed.value,
    outbox: o.outbox,
    convex: {
      prepareTip: async (args) =>
        ({ prepareId: `p-${args.requestId}` }) as never,
      submitTip: () => o.onSubmit() as never,
    },
    newRequestId: () => 'fresh',
    report: (id, job) => reports.push([id, job]),
    ...(o.lock === false
      ? { lock: async (_n, fn) => ({ ran: true, value: await fn() }) }
      : {}),
  })
  return { queue, reports }
}

afterEach(() => {
  freshWebLocks()
  paymentsStore.setAuth('loading')
  window.localStorage.clear()
})

describe('a voucher that may have left is never marked waiting', () => {
  it('when the session changes after the submit call left', async () => {
    const outbox = createOutbox(memoryStore())
    outbox.put(tip(), true)
    const allowed = { value: true }
    const { queue } = queueWith({
      outbox,
      allowed,
      lock: false,
      // The call leaves; the answer is lost and the session changes.
      onSubmit: async () => {
        allowed.value = false
        throw new Error('network')
      },
    })
    queue.enqueue(tip())
    await queue.idle()
    const [kept] = outbox.list(READER.userId)
    expect(kept?.submit).toBeDefined()
    expect(kept?.waiting).toBeUndefined()
  })

  it('when an earlier page saved it, and the guard stops its resend', async () => {
    const outbox = createOutbox(memoryStore())
    const earlier = tip({
      submit: (signed('p-pressed-1') as unknown as { submit: never }).submit,
    })
    outbox.put(earlier, true)
    const allowed = { value: true }
    let calls = 0
    // The job starts (two checks pass), then the guard refuses the submit.
    const { queue } = queueWith({
      outbox,
      allowed: {
        get value() {
          return ++calls <= 2 && allowed.value
        },
      },
      lock: false,
      onSubmit: async () => {
        throw new Error('never called')
      },
    })
    queue.enqueue(earlier)
    await queue.idle()
    expect(outbox.list(READER.userId)[0]?.waiting).toBeUndefined()
  })
})

describe('the queue never waits for a lock another tab holds', () => {
  it('reports "checking" at once and runs nothing while the lock is held', async () => {
    const outbox = createOutbox(memoryStore())
    outbox.put(tip(), true)
    let submits = 0
    const { queue, reports } = queueWith({
      outbox,
      allowed: { value: true },
      onSubmit: async () => {
        submits++
        return {}
      },
    })
    let release!: () => void
    // Another tab holds this tip's lock.
    const holder = withCrossTabLock(
      tipLockName(tip()),
      () => new Promise<void>((r) => (release = r))
    )
    await new Promise((r) => setTimeout(r, 10))
    queue.enqueue(tip())
    const done = await Promise.race([
      queue.idle().then(() => 'idle'),
      new Promise((r) => setTimeout(() => r('waited'), 500)),
    ])
    expect(done).toBe('idle')
    expect(submits).toBe(0)
    expect(reports.at(-1)).toEqual(['pressed-1', { status: 'checking' }])
    release()
    await holder
  })
})

describe('a waiting tip’s Send', () => {
  it('records the pair the token names at the press, and when it was', () => {
    tokenNames(A)
    const from = performance.now()
    paymentsActions.sendWaiting('w-1')
    const sends = paymentsStore.get().waitingSends
    expect(sends).toEqual([
      {
        ...{ requestId: 'w-1', pair: A },
        down: { steady: expect.any(Number), wall: expect.any(Number) },
      },
    ])
    expect(sends[0]!.down.steady).toBeGreaterThanOrEqual(from)
    // A second press of the same tip is one Send, from the first one on.
    paymentsActions.sendWaiting('w-1')
    expect(paymentsStore.get().waitingSends).toEqual(sends)
  })

  it('goes with everything of a reader: sign-out, and another pair', () => {
    tokenNames(A)
    paymentsActions.sendWaiting('w-1')
    paymentsStore.setAuth('signed-out')
    expect(paymentsStore.get().waitingSends).toEqual([])
    tokenNames(A)
    paymentsActions.claim(A)
    paymentsActions.sendWaiting('w-2')
    tokenNames(A_AGAIN)
    expect(paymentsStore.get().waitingSends).toEqual([])
  })
})

describe('a signed tip with no answer, in Balance', () => {
  const at = 1_800_000_000_000
  const voucher = { signature: 's' } as never
  it('reads "Checking your tip" only once signed and past the first moments', () => {
    const signed = tip({ createdAt: at, submit: voucher })
    expect(
      sendingItemOf(signed, at + NO_ANSWER_MS - 1).checking
    ).toBeUndefined()
    expect(sendingItemOf(signed, at + NO_ANSWER_MS + 1).checking).toBe(true)
    // Unsigned: nothing left the device, so it is still sending.
    expect(
      sendingItemOf(tip({ createdAt: at }), at + 60_000).checking
    ).toBeUndefined()
    // Waiting for its reader's press: not being checked.
    expect(
      sendingItemOf(
        tip({ createdAt: at, submit: voucher, waiting: true }),
        at + 60_000
      ).checking
    ).toBeUndefined()
  })

  it('says so on the row, and the list builds it with the time', () => {
    const signed = tip({ createdAt: at, submit: voucher })
    const [row] = readerItemsOf({
      entries: [],
      outbox: [signed],
      session: undefined,
      now: at + 60_000,
    })
    expect(row?.checking).toBe(true)
    expect(rowWords(row!)).toMatchObject({
      status: 'sending',
      short: 'Checking your tip',
    })
    expect(rowWords({ ...row!, checking: undefined }).short).toBe('Sending')
  })
})

describe('the stored outbox when a page opens', () => {
  it('removes entries older than a day from storage, not only from what is read', () => {
    const now = 1_800_000_000_000
    const data = new Map<string, string>()
    const store = {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
    }
    data.set(
      'quilltip-balance-tips',
      JSON.stringify([
        tip({ requestId: 'old', createdAt: now - OUTBOX_MAX_AGE_MS - 1 }),
        tip({ requestId: 'new', createdAt: now }),
      ])
    )
    createOutbox(store, () => now)
    const raw = data.get('quilltip-balance-tips')!
    expect(raw).not.toContain('"old"')
    expect(raw).toContain('"new"')
  })
})

describe('a signed tip kept through a sign-out', () => {
  it('shows a plain title, no writer and no line, and is checked', () => {
    const outbox = createOutbox({
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => void store.set(k, v),
    })
    const store = new Map<string, string>()
    outbox.put(
      tip({
        createdAt: Date.now() - 60_000,
        passage: { text: 'A private line', startOffset: 1, endOffset: 15 },
        submit: { prepareId: 'p', signature: 's' } as never,
      }),
      true
    )
    outbox.leaveAtSignOut()
    const [kept] = outbox.list(READER.userId)
    const row = sendingItemOf(kept!, Date.now())
    expect(row).toMatchObject({
      kept: true,
      checking: true,
      counterparty: { name: '' },
      passage: '',
    })
    expect(rowWords(row).short).toBe('Checking your tip')
  })
})

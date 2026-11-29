/**
 * The real queue, the real sendBalanceTip and runTabTip, a stand-in server.
 * The session changes after the signature, before the submit call: the
 * entry keeps the request id the reader pressed with, and its voucher,
 * which never left, waits for the reader's press.
 */
import { describe, expect, it } from 'vitest'
import {
  createOutbox,
  waitsForReader,
  type OutboxEntry,
} from '../../lib/payments/outbox'
import {
  createSendQueue,
  type QueueBinding,
  type QueueSigner,
} from '../../lib/payments/send-queue'
import { sendBalanceTip } from '../../lib/payments/tip'
import type { JobStatus } from '../../lib/payments/tip-machine'

const A: QueueBinding = { userId: 'user-a', readerAddress: 'GREADERA' }

function memoryStore() {
  const data = new Map<string, string>()
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
  }
}

function server() {
  const prepares: string[] = []
  const submits: string[] = []
  // Accepted vouchers by prepare id; the request id the server lists.
  const accepted = new Map<string, string>()
  return { prepares, submits, accepted }
}

function page(
  srv: ReturnType<typeof server>,
  store: ReturnType<typeof memoryStore>,
  session: { allowed: boolean; flipAfterSign: boolean },
  seq: { n: number }
) {
  const outbox = createOutbox(store)
  const reports: Array<[string, JobStatus]> = []
  const signer: QueueSigner = {
    scope: { readerAddress: A.readerAddress },
    send: (e, keyId, deps) =>
      sendBalanceTip(e, keyId, {
        ...deps,
        sign: async (prepared) => {
          const p = prepared as unknown as { prepareId: string }
          // Another tab signs in as someone else while this tab signs.
          if (session.flipAfterSign) session.allowed = false
          return {
            kind: 'signed',
            submit: {
              prepareId: p.prepareId,
              receipt: {
                amount: '1',
                articleId: 'aa',
                clientRef: p.prepareId,
                contentHash: 'cc',
                cumulativeAfter: '1',
                highlightId: null,
                seq: 1,
              },
              signature: `sig-${p.prepareId}`,
            },
          } as never
        },
        commit: async () => {},
        sleep: async () => {},
      }),
  }
  const queue = createSendQueue(A, {
    context: () => ({ binding: A, signer, keyId: 0 }),
    mayStart: () => session.allowed,
    outbox,
    convex: {
      prepareTip: async (args) => {
        srv.prepares.push(args.requestId)
        return { prepareId: `p-${args.requestId}` } as never
      },
      submitTip: async (args) => {
        const a = args as unknown as { prepareId: string }
        srv.submits.push(a.prepareId)
        const already = srv.accepted.has(a.prepareId)
        // The server lists the request id the prepare was made with.
        srv.accepted.set(a.prepareId, a.prepareId.slice(2))
        return {
          receiptId: `r-${a.prepareId}`,
          receipt: { amount: '1' },
          voucher: { writer: 'GWRITER' },
          alreadyAccepted: already,
        } as never
      },
    },
    newRequestId: () => `fresh-${++seq.n}`,
    report: (id, job) => reports.push([id, job]),
    lock: async (_name, fn) => ({ ran: true, value: await fn() }),
  })
  return { outbox, queue, reports }
}

const tip = (): OutboxEntry => ({
  requestId: 'pressed-1',
  userId: A.userId,
  pressedFor: 'user-a|session-1',
  articleId: 'article-1',
  passage: null,
  amountCents: 100,
  estimate: '10000000',
  createdAt: Date.now(),
  meta: { articleTitle: 'Article', writerName: 'Ada', href: null },
})

describe('a call the guard refuses inside the real tip flow', () => {
  it('keeps the request id the reader pressed with, and its voucher waits for a press', async () => {
    const srv = server()
    const store = memoryStore()
    const seq = { n: 0 }
    const session = { allowed: true, flipAfterSign: true }
    const first = page(srv, store, session, seq)
    const pressed = tip()
    first.outbox.put(pressed, true)
    first.queue.enqueue(pressed)
    await first.queue.idle()
    const kept = first.outbox.list(A.userId)
    expect(srv.submits).toEqual([])
    // The entry keeps the id the server prepared, marked waiting.
    expect(kept.map((e) => e.requestId)).toEqual(['pressed-1'])
    expect(kept[0]?.waiting).toBe(true)
  })

  it('never sends that unsent voucher by itself in the reader’s next session', async () => {
    const srv = server()
    const store = memoryStore()
    const seq = { n: 0 }
    const session = { allowed: true, flipAfterSign: true }
    const first = page(srv, store, session, seq)
    const pressed = tip()
    first.outbox.put(pressed, true)
    first.queue.enqueue(pressed)
    await first.queue.idle()
    first.queue.dispose()
    // A signs in again (a new session); the engine resumes what is not
    // waiting for a press.
    const again = 'user-a|session-3'
    session.allowed = true
    session.flipAfterSign = false
    const second = page(srv, store, session, seq)
    const resumable = second.outbox
      .list(A.userId)
      .filter((e) => !waitsForReader(e, again))
    for (const e of resumable) second.queue.enqueue(e)
    await second.queue.idle()
    expect(srv.submits).toEqual([])
    // Still kept, waiting for the reader's press.
    expect(second.outbox.list(A.userId)[0]?.waiting).toBe(true)
  })
})

describe('which kept entries wait for a press (M07)', () => {
  const pair = 'user-a|session-3'
  const signed = { signature: 's' } as never
  it.each([
    [
      'a signed voucher that may have left, from another session',
      { submit: signed, pressedFor: 'user-a|session-1' },
      false,
    ],
    [
      'a signed voucher marked waiting (it never left)',
      { submit: signed, waiting: true as const },
      true,
    ],
    [
      'an unsigned tip pressed in another session',
      { pressedFor: 'user-a|session-1' },
      true,
    ],
    ['an unsigned tip with no pair', {}, true],
    ['an unsigned tip pressed in this session', { pressedFor: pair }, false],
  ])('%s', (_name, fields, waits) => {
    expect(
      waitsForReader({ ...tip(), pressedFor: undefined, ...fields }, pair)
    ).toBe(waits)
  })
})

describe('the guard before a prepare (M01)', () => {
  it('makes no prepare once the session names someone else, and keeps the entry as pressed', async () => {
    const srv = server()
    const store = memoryStore()
    const session = { allowed: true, flipAfterSign: false }
    const first = page(srv, store, session, { n: 0 })
    const pressed = tip()
    first.outbox.put(pressed, true)
    // The session changes after the job started, before its prepare.
    let calls = 0
    session.allowed = true
    // The job starts (two checks pass), then the guard on the prepare refuses.
    const mayStart = () => ++calls <= 2
    const q = createSendQueue(A, {
      context: () => ({
        binding: A,
        signer: {
          scope: { readerAddress: A.readerAddress },
          send: (e, k, d) =>
            sendBalanceTip(e, k, {
              ...d,
              sign: async () => {
                throw new Error('unused')
              },
              commit: async () => {},
              sleep: async () => {},
            }),
        },
        keyId: 0,
      }),
      mayStart,
      outbox: first.outbox,
      convex: {
        prepareTip: async (args) => {
          srv.prepares.push(args.requestId)
          return { prepareId: `p-${args.requestId}` } as never
        },
        submitTip: async () => undefined as never,
      },
      newRequestId: () => 'fresh',
      report: () => {},
      lock: async (_name, fn) => ({ ran: true, value: await fn() }),
    })
    q.enqueue(pressed)
    await q.idle()
    expect(srv.prepares).toEqual([])
    expect(first.outbox.list(A.userId).map((e) => e.requestId)).toEqual([
      'pressed-1',
    ])
  })
})

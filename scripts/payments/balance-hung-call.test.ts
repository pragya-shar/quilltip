/**
 * A call to the server that never answers (a connection that stalls, not
 * one that errors), through the page's send queue and the live tip flow:
 * the tip reads as being checked at the limit, nothing new is sent, the
 * queue is free for the next tip, and the server's answer for the request
 * id ends it later. The end goes only to the reader the session names.
 */
import { describe, expect, it } from 'vitest'
import {
  NO_ANSWER_MS,
  createOutbox,
  type OutboxEntry,
  type SignedSubmit,
} from '../../lib/payments/outbox'
import {
  createSendQueue,
  type QueueBinding,
  type QueueContext,
  type QueueSigner,
} from '../../lib/payments/send-queue'
import { sendBalanceTip } from '../../lib/payments/tip'
import { conclude, type RequestAnswer } from '../../lib/payments/reconcile'
import type { JobStatus } from '../../lib/payments/tip-machine'
import { sendingItemOf } from '../../lib/payments/views'

const A: QueueBinding = { userId: 'user-a', readerAddress: 'GREADERA' }
const B: QueueBinding = { userId: 'user-b', readerAddress: 'GREADERB' }
const LIMIT = 40

function memoryStore() {
  const data = new Map<string, string>()
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
  }
}

let seq = 0
function entry(o: Partial<OutboxEntry> = {}): OutboxEntry {
  seq += 1
  return {
    requestId: `req-${seq}`,
    userId: A.userId,
    articleId: 'article-1',
    passage: null,
    amountCents: 100,
    estimate: '10000000',
    createdAt: Date.now(),
    meta: { articleTitle: 'Article', writerName: 'Ada', href: null },
    ...o,
  }
}

const SIGNED: SignedSubmit = {
  prepareId: 'p-1',
  receipt: {
    amount: '10000000',
    articleId: 'aa',
    clientRef: 'c-1',
    contentHash: 'cc',
    cumulativeAfter: '10000000',
    highlightId: null,
    seq: 1,
  },
  signature: 'sig',
}

const never = <T>() => new Promise<T>(() => {})
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** The live tip flow over the queue's own guarded, timed calls. */
function liveSigner(user: QueueBinding, signs: string[]): QueueSigner {
  return {
    scope: { readerAddress: user.readerAddress },
    send: (e, keyId, deps) =>
      sendBalanceTip(e, keyId, {
        ...deps,
        sign: async () => {
          signs.push(e.requestId)
          return { kind: 'signed', submit: SIGNED } as never
        },
        commit: async () => {},
        sleep: async () => {},
      }),
  }
}

type Server = {
  prepare: () => Promise<unknown>
  submit: () => Promise<unknown>
}

function setup(
  server: Server,
  ctxOf: () => QueueContext,
  mayStart = () => true
) {
  const outbox = createOutbox(memoryStore())
  const reports: Array<[string, JobStatus]> = []
  const calls: string[] = []
  const queue = createSendQueue(A, {
    context: ctxOf,
    outbox,
    convex: {
      prepareTip: (() => {
        calls.push('prepare')
        return server.prepare()
      }) as never,
      submitTip: (() => {
        calls.push('submit')
        return server.submit()
      }) as never,
    },
    newRequestId: () => `fresh-${++seq}`,
    report: (id, job) => reports.push([id, job]),
    mayStart,
    noAnswerMs: LIMIT,
  })
  return { outbox, reports, calls, queue }
}

const last = (reports: Array<[string, JobStatus]>, id: string) =>
  [...reports].reverse().find(([r]) => r === id)?.[1]

const accepted = (receiptId: string): RequestAnswer => ({
  requestId: 'x',
  state: 'accepted',
  receipt: {
    receiptId,
    articleId: 'article-1',
    amountCents: 100,
    passage: null,
    writerName: 'Ada',
    articleTitle: 'Article',
  },
})

describe('a submit that never answers', () => {
  it('reads as being checked at the limit; nothing new is sent; the queue is free', async () => {
    const signs: string[] = []
    const ctx = { binding: A, signer: liveSigner(A, signs), keyId: 0 }
    const { outbox, reports, calls, queue } = setup(
      { prepare: async () => ({ prepareId: 'p-1' }), submit: never },
      () => ctx
    )
    const hung = entry()
    outbox.put(hung)
    queue.enqueue(hung)
    await wait(LIMIT / 2)
    expect(last(reports, hung.requestId)).toBeUndefined()
    await queue.idle()
    // Checking, the same request kept with its saved voucher.
    expect(last(reports, hung.requestId)).toEqual({ status: 'checking' })
    expect(outbox.list(A.userId)[0]).toMatchObject({
      requestId: hung.requestId,
      submit: SIGNED,
    })
    // One prepare, one signature, one submit: no resend, no new prepare.
    expect(calls).toEqual(['prepare', 'submit'])
    expect(signs).toEqual([hung.requestId])
  })

  it('frees the queue at the first limit: the next tip is sent', async () => {
    let hang = true
    const signs: string[] = []
    const ctx = { binding: A, signer: liveSigner(A, signs), keyId: 0 }
    const { outbox, reports, queue } = setup(
      {
        prepare: async () => ({ prepareId: 'p-1' }),
        submit: () => {
          if (hang) {
            hang = false
            return never()
          }
          return Promise.resolve({
            receiptId: 'r-2',
            receipt: SIGNED.receipt,
            voucher: { writer: 'GWRITER' },
            alreadyAccepted: false,
            leafHashes: [],
          })
        },
      },
      () => ctx
    )
    const first = entry()
    const second = entry()
    outbox.put(first)
    outbox.put(second)
    const started = Date.now()
    queue.enqueue(first)
    queue.enqueue(second)
    await queue.idle()
    expect(last(reports, first.requestId)).toEqual({ status: 'checking' })
    expect(last(reports, second.requestId)).toEqual({ status: 'sent' })
    // Freed at the first limit, not after any resends.
    expect(Date.now() - started).toBeLessThan(LIMIT * 4)
  })

  it('with every call hanging: a prepare with no answer sends nothing, and says so', async () => {
    const signs: string[] = []
    const ctx = { binding: A, signer: liveSigner(A, signs), keyId: 0 }
    const { outbox, reports, calls, queue } = setup(
      { prepare: never, submit: never },
      () => ctx
    )
    const tip = entry()
    outbox.put(tip)
    queue.enqueue(tip)
    await queue.idle()
    // Nothing was signed, so nothing can be charged: not sent, and gone.
    expect(signs).toEqual([])
    expect(calls).toEqual(['prepare'])
    expect(last(reports, tip.requestId)).toEqual({
      status: 'failed',
      code: 'NOT_SENT',
    })
    expect(outbox.list(A.userId)).toEqual([])
  })

  it('reads a late answer to a call it gave up never as an end; the server’s answer ends it', async () => {
    let answer: (value: unknown) => void = () => {}
    const signs: string[] = []
    const ctx = { binding: A, signer: liveSigner(A, signs), keyId: 0 }
    const { outbox, reports, queue } = setup(
      {
        prepare: async () => ({ prepareId: 'p-1' }),
        submit: () => new Promise((resolve) => (answer = resolve)),
      },
      () => ctx
    )
    const tip = entry()
    outbox.put(tip)
    queue.enqueue(tip)
    await queue.idle()
    // The connection returns, and the submit's answer arrives late.
    answer({
      receiptId: 'r-late',
      receipt: SIGNED.receipt,
      voucher: { writer: 'GWRITER' },
      alreadyAccepted: false,
      leafHashes: [],
    })
    await wait(5)
    expect(last(reports, tip.requestId)).toEqual({ status: 'checking' })
    // The server's answers for the request id end it (lib/payments/reconcile.ts).
    const kept = outbox.list(A.userId)[0]!
    const now = Date.now()
    expect(
      conclude(kept, new Map([[tip.requestId, accepted('r-late')]]), now)?.job
    ).toEqual({ status: 'sent', receiptId: 'r-late' })
    expect(
      conclude(
        kept,
        new Map<string, RequestAnswer>([
          [tip.requestId, { requestId: tip.requestId, state: 'closed' }],
          ['prepare:p-1', { requestId: 'prepare:p-1', state: 'closed' }],
        ]),
        now
      )?.job
    ).toMatchObject({ status: 'failed' })
    expect(
      conclude(
        kept,
        new Map<string, RequestAnswer>([
          [tip.requestId, { requestId: tip.requestId, state: 'unknown' }],
        ]),
        now
      )
    ).toBeNull()
  })
})

/** A server that holds its answers while the connection is down and gives
 * them, in the order asked, when it is back. It keeps one unsigned prepare
 * for the choice, as the real one does (convex/lib/chain/tabLedger.ts). */
function heldServer() {
  let down = true
  const waiting: Array<() => void> = []
  const rows = new Map<string, 'prepared' | 'dropped' | 'sent'>()
  const calls: string[] = []
  const open = () => [...rows].find(([, state]) => state === 'prepared')?.[0]
  const answer = <R>(run: () => R) =>
    new Promise<R>((resolve, reject) => {
      const give = () => {
        try {
          resolve(run())
        } catch (error) {
          reject(error)
        }
      }
      if (down) waiting.push(give)
      else setTimeout(give, 1)
    })
  return {
    rows,
    calls,
    back() {
      down = false
      for (const give of waiting.splice(0)) give()
    },
    convex: {
      prepareTip: ((args: { requestId: string }) =>
        answer(() => {
          calls.push(`prepare ${args.requestId}`)
          const earlier = open()
          if (earlier && earlier !== args.requestId)
            throw Object.assign(new Error('refused'), {
              data: {
                code: 'TAB_TIP_PENDING',
                message: 'Checking the earlier tip.',
                earlierRequestId: earlier,
              },
            })
          rows.set(args.requestId, 'prepared')
          return { prepareId: args.requestId }
        })) as never,
      releasePrepare: ((args: { requestId: string; prepareId: string }) =>
        answer(() => {
          calls.push(`release ${args.requestId}`)
          if (rows.get(args.prepareId) !== 'prepared') return false
          rows.set(args.prepareId, 'dropped')
          return true
        })) as never,
      submitTip: ((args: SignedSubmit) =>
        answer(() => {
          calls.push(`submit ${args.prepareId}`)
          rows.set(args.prepareId, 'sent')
          return {
            receiptId: `r-${args.prepareId}`,
            receipt: SIGNED.receipt,
            voucher: { writer: 'GWRITER' },
            alreadyAccepted: false,
            leafHashes: [],
          }
        })) as never,
    },
  }
}

describe('a prepare given up on, answered when the connection is back', () => {
  function world(user = () => A) {
    const server = heldServer()
    const outbox = createOutbox(memoryStore())
    const reports: Array<[string, JobStatus]> = []
    const signs: string[] = []
    const queue = createSendQueue(A, {
      context: () => ({
        binding: user(),
        signer: {
          scope: { readerAddress: user().readerAddress },
          send: (e, keyId, deps) =>
            sendBalanceTip(e, keyId, {
              ...deps,
              sign: async (prepared) => {
                signs.push(e.requestId)
                const { prepareId } = prepared as unknown as SignedSubmit
                return {
                  kind: 'signed',
                  submit: { ...SIGNED, prepareId },
                } as never
              },
              commit: async () => {},
              sleep: async () => {},
            }),
        },
        keyId: 0,
      }),
      outbox,
      convex: server.convex,
      newRequestId: () => `fresh-${++seq}`,
      report: (id, job) => reports.push([id, job]),
      noAnswerMs: LIMIT,
    })
    const press = () => {
      const tip = entry()
      outbox.put(tip)
      queue.enqueue(tip)
      return tip.requestId
    }
    return { server, reports, signs, queue, press }
  }
  const notSent = { status: 'failed', code: 'NOT_SENT' }

  it('is dropped, so the reader’s next press goes out, once', async () => {
    const { server, reports, signs, queue, press } = world()
    const lost = press()
    await queue.idle()
    expect(last(reports, lost)).toEqual(notSent)
    server.back()
    await wait(10)
    expect(server.rows).toEqual(new Map([[lost, 'dropped']]))
    const again = press()
    await queue.idle()
    expect(last(reports, again)).toEqual({ status: 'sent' })
    expect(last(reports, lost)).toEqual(notSent)
    expect(signs).toEqual([again])
    expect(server.rows).toEqual(
      new Map([
        [lost, 'dropped'],
        [again, 'sent'],
      ])
    )
  })

  it('is dropped first when the next press was made with the connection still down', async () => {
    const { server, reports, signs, queue, press } = world()
    press()
    await queue.idle()
    const again = press()
    await wait(LIMIT / 4)
    server.back()
    await queue.idle()
    expect(last(reports, again)).toEqual({ status: 'sent' })
    expect(signs).toEqual([again])
    expect([...server.rows.values()]).toEqual(['dropped', 'sent'])
  })

  it('and a second press given up on leaves nothing prepared either', async () => {
    const { server, reports, signs, queue, press } = world()
    const lost = [press()]
    await queue.idle()
    lost.push(press())
    await queue.idle()
    server.back()
    await wait(20)
    for (const id of lost) expect(last(reports, id)).toEqual(notSent)
    expect(signs).toEqual([])
    expect([...server.rows.values()]).toEqual(['dropped'])
    const again = press()
    await queue.idle()
    expect(last(reports, again)).toEqual({ status: 'sent' })
  })

  it('is left alone once the session names another reader', async () => {
    let user = A
    const { server, queue, press } = world(() => user)
    press()
    await queue.idle()
    user = B
    server.back()
    await wait(10)
    expect(server.calls.filter((c) => c.startsWith('release'))).toEqual([])
  })
})

describe('the end of a tip after a reconnect', () => {
  it('reaches its reader while the engine briefly lets no call start', async () => {
    let starting = true
    const ctx = { binding: A, signer: liveSigner(A, []), keyId: 0 }
    const { outbox, reports, queue } = setup(
      {
        prepare: async () => ({ prepareId: 'p-1' }),
        submit: async () => {
          // The session reloads as the answer comes.
          starting = false
          return {
            receiptId: 'r-1',
            receipt: SIGNED.receipt,
            voucher: { writer: 'GWRITER' },
            alreadyAccepted: false,
            leafHashes: [],
          }
        },
      },
      () => ctx,
      () => starting
    )
    const tip = entry()
    outbox.put(tip)
    queue.enqueue(tip)
    await queue.idle()
    expect(last(reports, tip.requestId)).toEqual({ status: 'sent' })
  })

  it('never reaches another reader: nothing is reported when the session names someone else', async () => {
    let ctx: QueueContext = { binding: A, signer: liveSigner(A, []), keyId: 0 }
    const { outbox, reports, queue } = setup(
      {
        prepare: async () => ({ prepareId: 'p-1' }),
        submit: async () => {
          // During the reconnect, the browser signed in as another reader.
          ctx = { binding: B, signer: liveSigner(B, []), keyId: 0 }
          return {
            receiptId: 'r-1',
            receipt: SIGNED.receipt,
            voucher: { writer: 'GWRITER' },
            alreadyAccepted: false,
            leafHashes: [],
          }
        },
      },
      () => ctx
    )
    const tip = entry()
    outbox.put(tip)
    queue.enqueue(tip)
    await queue.idle()
    expect(reports.filter(([, job]) => job.status === 'sent')).toEqual([])
  })
})

describe('one number', () => {
  it('is the limit for a call and when Balance reads a signed tip as being checked', () => {
    const signed = entry({ submit: SIGNED, createdAt: 1_000 })
    expect(
      sendingItemOf(signed, 1_000 + NO_ANSWER_MS - 1).checking
    ).toBeUndefined()
    expect(sendingItemOf(signed, 1_000 + NO_ANSWER_MS + 1).checking).toBe(true)
  })
})

// @vitest-environment happy-dom
/**
 * A signer that asks to prepare again after its voucher was saved ends the
 * sending of that tip (lib/payments/send-queue.ts). From then on the page only
 * asks how it ended (lib/payments/leftovers.ts), and it does so under the lock
 * of the load the tip was pressed on. That load keeps its lock while another
 * tip of its own is open (`letGoUnused`, lib/payments/publishTip.ts). So: one
 * tip handed over, a second still on its way. The real outbox, page load,
 * queue and look, over one browser's locks and a scripted server.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createLeftovers,
  type Leftovers,
  type OpenRow,
} from '@/lib/payments/leftovers'
import {
  NO_ANSWER_MS,
  idsOf,
  pageOutbox,
  pressedOn,
  type OutboxEntry,
} from '@/lib/payments/outbox'
import { loadLockName, pageLoad } from '@/lib/payments/pageLoad'
import { letGoUnused } from '@/lib/payments/publishTip'
import type { RequestAnswer } from '@/lib/payments/reconcile'
import {
  createSendQueue,
  type SendQueue,
  type SendQueueDeps,
} from '@/lib/payments/send-queue'
import { NOT_SENT, sendBalanceTip } from '@/lib/payments/tip'
import type { JobStatus } from '@/lib/payments/tip-machine'
import { createWebLocks } from '../browser/webLocks'
import { browserGives } from './lateLocks'

const READER = 'user-a'
const PAIR = 'user-a|session-1'
const WHO = { userId: READER, readerAddress: 'GREADER' }
const outbox = pageOutbox()
const run = (ms = 0) => vi.advanceTimersByTimeAsync(ms)

let locks: ReturnType<typeof createWebLocks>
let queue: SendQueue
let look: Leftovers
let unheard: () => void
/** The second tip's prepare has no answer until this is called. */
let answerSecond: () => void
/** What the server says of an id, and what it was asked, closed and sent. */
let said: Map<string, Omit<RequestAnswer, 'requestId'>>
let listed: string[]
let asked: string[][]
let closed: OpenRow[]
let prepares: string[]
let submits: string[]
let ends: [string, JobStatus][]

const open = () => outbox.list(READER).map(({ requestId }) => requestId)
const holds = () => locks.held.has(loadLockName(pageLoad.mark()))
const receipt = {
  ...{ receiptId: 'r-first', articleId: 'a1', amountCents: 100 },
  ...{ passage: null, writerName: 'Writer', articleTitle: 'Article' },
}
const tip = (requestId: string): OutboxEntry => ({
  ...{ requestId, load: pageLoad.mark(), userId: READER, pressedFor: PAIR },
  ...{ articleId: 'a1', passage: null, amountCents: 100, estimate: '1' },
  ...{ createdAt: Date.now() },
  meta: { articleTitle: 'Article', writerName: 'Writer', href: null },
})

/** The signer saves a voucher for the first tip and then asks to prepare it
 * once more. The second tip is signed as usual. */
const signer: NonNullable<ReturnType<SendQueueDeps['context']>['signer']> = {
  scope: WHO,
  send: (entry, keyId, deps) =>
    sendBalanceTip(entry, keyId, {
      ...deps,
      sign: async ({ prepareId }) => {
        const submit = {
          ...{ prepareId, receipt: { clientRef: prepareId }, signature: 's' },
        } as never
        if (entry.requestId !== 'first')
          return { kind: 'signed', submit } as never
        expect(deps.saveSubmit(entry.requestId, submit)).toBe(true)
        return { kind: 'retry_prepare', reason: 'unknown_leaf' } as never
      },
      commit: async () => {},
    }),
}

beforeEach(async () => {
  vi.useFakeTimers()
  vi.setSystemTime(Date.UTC(2027, 0, 2, 12))
  localStorage.clear()
  locks = createWebLocks()
  browserGives(locks)
  said = new Map()
  listed = []
  asked = []
  closed = []
  prepares = []
  submits = []
  ends = []
  const second = new Promise<void>((resolve) => (answerSecond = resolve))
  let made = 0
  queue = createSendQueue(WHO, {
    outbox,
    context: () => ({ binding: WHO, keyId: 0, signer }),
    mine: (entry) => pressedOn(entry, pageLoad.mark()),
    convex: {
      prepareTip: async ({ requestId }) => {
        prepares.push(requestId)
        if (requestId === 'second') await second
        return { prepareId: `p-${requestId}`, existing: false } as never
      },
      submitTip: async ({ prepareId }) => {
        submits.push(prepareId)
        return {
          ...{ status: 'ACCEPTED', receiptId: `r-${prepareId}` },
          ...{ receipt: { amount: '1' }, voucher: { writer: 'GWRITER' } },
          alreadyAccepted: false,
        } as never
      },
    },
    newRequestId: () => `again-${++made}`,
    report: (id, job) => ends.push([id, job]),
  })
  look = createLeftovers({
    list: () =>
      outbox.list(READER).filter((entry) => !pressedOn(entry, pageLoad.mark())),
    outbox,
    counted: (entry) => idsOf(entry).some((id) => listed.includes(id)),
    moreIds: () => [],
    ask: async (keys) => {
      asked.push(keys)
      return new Map(
        keys.map((key) => [
          key,
          { requestId: key, ...(said.get(key) ?? { state: 'open' }) },
        ])
      ) as Map<string, RequestAnswer>
    },
    close: async (row) => {
      closed.push(row)
      return true
    },
    mayAsk: () => !pageLoad.away(),
    report: (ids, job) => ends.push([ids[0]!, job]),
    neverLeft: () => {},
  })
  // As the page does at each change of its tips (PaymentsEngine.tsx).
  unheard = outbox.subscribe(() => letGoUnused(outbox, READER))

  let held = false
  pageLoad.hold((yes) => (held = yes), 3_000)
  await run(1)
  expect(held).toBe(true)
  for (const requestId of ['first', 'second']) {
    outbox.put(tip(requestId), true)
    expect(queue.enqueue(outbox.list(READER).at(-1)!)).toBe(true)
  }
  await run(100)
})
afterEach(async () => {
  unheard()
  look.stop()
  queue.dispose()
  answerSecond()
  pageLoad.renew()
  await run(10)
  localStorage.clear()
  vi.useRealTimers()
})

/** The first tip is handed over, the second waits for its prepare. */
const handedOver = () => {
  const [first, second] = outbox.list(READER)
  expect(first).toMatchObject({
    ...{ requestId: 'first', taken: true },
    submit: { prepareId: 'p-first' },
  })
  expect(second).toMatchObject({ requestId: 'second' })
  expect(second!.taken).toBeUndefined()
  expect(prepares).toEqual(['first', 'second'])
  expect(submits).toEqual([])
  expect(ends.at(-1)).toEqual(['first', { status: 'checking' }])
  expect(holds()).toBe(true)
}
/** The second tip goes out, and the page has heard that it counts. */
const secondEnds = async () => {
  answerSecond()
  await queue.idle()
  expect(submits).toEqual(['p-second'])
  outbox.remove('second')
  await run(10)
}

describe('a tip that is only asked about, beside one still on its way', () => {
  it.each<[string, Omit<RequestAnswer, 'requestId'>, JobStatus]>([
    [
      'was accepted',
      { state: 'accepted', receipt } as never,
      { status: 'sent', receiptId: 'r-first' },
    ],
    [
      'is closed',
      { state: 'closed' } as never,
      { status: 'failed', code: 'EXPIRED_CONFIRMED' },
    ],
  ])(
    'waits for the page lock, and ends once the second has ended (%s)',
    async (_name, answer, end) => {
      handedOver()
      for (const key of ['first', 'prepare:p-first']) said.set(key, answer)
      look.check()
      await run(10_000)
      // The page itself still holds the lock: nothing is asked, closed or said
      // of the first, and no other press is needed for it.
      expect(asked).toEqual([])
      expect(closed).toEqual([])
      expect(open()).toEqual(['first', 'second'])
      expect(ends.at(-1)).toEqual(['first', { status: 'checking' }])
      expect(holds()).toBe(true)

      await secondEnds()
      expect(ends.at(-1)).toEqual(['first', end])
      expect(asked[0]).toEqual(['first', 'prepare:p-first'])
      // Its own two ids only, and never a second sending.
      expect(new Set(asked.flat())).toEqual(
        new Set(['first', 'prepare:p-first'])
      )
      expect(prepares).toEqual(['first', 'second'])
      expect(submits).toEqual(['p-second'])
      expect(closed).toEqual([])
      if (end.status === 'sent') {
        // Kept until the session counts it, as any accepted tip.
        listed = ['first']
        look.check(true)
        await run(10)
      }
      expect(open()).toEqual([])
      await run(10)
      expect(holds()).toBe(false)
    }
  )

  it('closes its prepare only once the second has ended', async () => {
    handedOver()
    look.check()
    await run(10_000)
    expect(closed).toEqual([])
    await secondEnds()
    expect(closed).toEqual([{ requestId: 'first', prepareId: 'p-first' }])
    expect(ends.at(-1)).toEqual([
      'first',
      { status: 'failed', code: 'EXPIRED_CONFIRMED' },
    ])
    expect(open()).toEqual([])
    expect(submits).toEqual(['p-second'])
  })

  it('also ends once the second is given up without an answer', async () => {
    handedOver()
    for (const key of ['first', 'prepare:p-first'])
      said.set(key, { state: 'closed' } as never)
    look.check()
    await run(NO_ANSWER_MS - 1_000)
    expect(asked).toEqual([])
    expect(open()).toEqual(['first', 'second'])
    await run(2_000)
    expect(ends).toContainEqual([
      'second',
      { status: 'failed', code: NOT_SENT },
    ])
    expect(ends.at(-1)).toEqual([
      'first',
      { status: 'failed', code: 'EXPIRED_CONFIRMED' },
    ])
    expect(open()).toEqual([])
    expect(submits).toEqual([])
    expect(holds()).toBe(false)
  })

  it('ends at once where the session lists it as accepted, and leaves the second alone', async () => {
    handedOver()
    for (const key of ['first', 'prepare:p-first'])
      said.set(key, { state: 'accepted', receipt } as never)
    listed = ['first']
    look.check()
    await run(10)
    expect(ends.at(-1)).toEqual([
      'first',
      { status: 'sent', receiptId: 'r-first' },
    ])
    expect(open()).toEqual(['second'])
    expect(holds()).toBe(true)
    await secondEnds()
    expect(ends.filter(([id]) => id === 'second').at(-1)?.[1]).toMatchObject({
      status: 'sent',
    })
    expect(submits).toEqual(['p-second'])
    expect(holds()).toBe(false)
  })
})

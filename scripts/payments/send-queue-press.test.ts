// @vitest-environment happy-dom
/**
 * One press, one tip, in the page's queue (lib/payments/send-queue.ts, rule 9):
 * the real queue, flow, outbox and press rule over a scripted server. What each
 * call says of its press, when it signs nothing, and what it leaves for the
 * next press.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { leftTips } from '@/lib/payments/leftTips'
import { leftoverKeys, leftoverStep } from '@/lib/payments/leftovers'
import {
  NO_ANSWER_MS,
  createOutbox,
  entryFor,
  type OutboxEntry,
} from '@/lib/payments/outbox'
import {
  createPressRule,
  type AcceptedBefore,
  type ReleaseAnswer,
  type ToldTip,
} from '@/lib/payments/pressRule'
import {
  createSendQueue,
  type PrepareAnswer,
  type SendQueue,
  type SendQueueDeps,
} from '@/lib/payments/send-queue'
import { NOT_SENT, sendBalanceTip } from '@/lib/payments/tip'
import type { JobStatus } from '@/lib/payments/tip-machine'
import { tipNumber } from '@/lib/payments/tipNumber'
import { tipOffers } from '@/lib/payments/tipOffers'

const ME = 'user-a|session-1'
const WHO = { userId: 'user-a', readerAddress: 'GREADER' }
const G = 'a'.repeat(16)
const at = (n: number, text = G) => `${text}:${n}`
const CHOICE = { articleId: 'a1', amountCents: 100, highlight: null }
const NOT_SENT_END = { status: 'failed', code: NOT_SENT }

type Convex = SendQueueDeps['convex']
type Prepare = Parameters<Convex['prepareTip']>[0]
type Submit = Parameters<Convex['submitTip']>[0]
type Close = Parameters<NonNullable<Convex['releasePrepare']>>[0]
type Entry = OutboxEntry & { press: NonNullable<OutboxEntry['press']> }

const refusal = (code: string, more: object = {}) =>
  Object.assign(new Error(code), { data: { code, ...more } })
const later = <T>() => {
  const held = {} as { answer(value: T): void; lose(error?: unknown): void }
  const promise = new Promise<T>((resolve, reject) => {
    held.answer = resolve
    held.lose = (error = new Error('lost')) => reject(error)
  })
  return Object.assign(held, { promise })
}
const run = (ms = 0) => vi.advanceTimersByTimeAsync(ms)

let compares: boolean
let told: ToldTip[]
let rule: ReturnType<typeof createPressRule>
let queue: SendQueue
let wires: SendQueueDeps
let writes: boolean
let outbox: ReturnType<typeof createOutbox>
/** Storage refuses the next write, and takes those after it. */
let refusesNext: boolean
let reports: [string, JobStatus][]
let signed: string[]
/** The server's number, and what each kind of call answers. */
let now: number
/** The saved tips for which a press was stopped, and whether this page has said
 * how they ended. */
let untold: string[]
let hasSaid: boolean
let server: {
  prepare(args: Prepare, count: number): PrepareAnswer | Promise<PrepareAnswer>
  submit(args: Submit, count: number): ReturnType<Convex['submitTip']>
  release(args: Close, count: number): ReleaseAnswer | Promise<ReleaseAnswer>
}
let calls: { prepare: Prepare[]; submit: Submit[]; release: Close[] }
/** What the device's key does with a prepared tip. `save` keeps a voucher on
 * the entry, as the flow does before it sends one. */
let device: (
  save: (prepareId: string) => boolean,
  prepareId: string
) => { kind: 'signed' } | { kind: 'stop' | 'retry_prepare'; reason: string }

const prepared = (
  { requestId }: { requestId: string },
  over: object = {}
): PrepareAnswer =>
  ({
    prepareId: `p-${requestId}`,
    existing: false,
    revision: { from: at(now), to: at(++now) },
    otherChangeAgoMs: null,
    otherOpen: [],
    ...over,
  }) as never
const accepted = (args: Submit) =>
  ({
    status: 'ACCEPTED',
    receiptId: `r-${args.prepareId}`,
    receipt: { amount: '1' },
    voucher: { writer: 'GWRITER' },
    alreadyAccepted: false,
    revision: { from: at(now), to: at(++now) },
  }) as never
const before = (requestId: string): AcceptedBefore => ({
  accepted: true,
  requestId,
  receipt: { receiptId: 'r-before' },
  revision: { from: at(1), to: at(9) },
})

/** A press on the button, as the engine makes it. */
function press(
  over: {
    seen?: string | null
    waited?: boolean
    tooOld?: boolean
    passage?: Entry['passage']
  } = {}
): Entry {
  const down = { steady: performance.now(), wall: Date.now() }
  const seen =
    over.seen === undefined ? tipNumber.at(ME, performance.now()) : over.seen
  const passage = over.passage ?? null
  const { madeAt: _, ...begun } = rule.begin(
    { ...CHOICE, highlight: passage },
    {
      ...{ down, seen, waited: over.waited ?? queue.busy() },
    }
  )
  const entry: Entry = {
    ...{ userId: 'user-a', articleId: 'a1', passage, amountCents: 100 },
    ...{ estimate: '1', createdAt: Date.now(), meta: {} as never },
    ...(over.tooOld ? { freshUntil: Date.now() } : {}),
    ...begun,
  }
  leftTips.take(entry.requestId)
  outbox.put(entry)
  expect(queue.enqueue(entry, 0)).toBe(true)
  return entry
}
/** The press has run to its end, and its button has shown that. */
async function done(entry: Entry) {
  await queue.idle()
  await run(1_000)
  return last(entry)
}
const last = ({ requestId }: OutboxEntry) =>
  reports.findLast(([id]) => id === requestId)?.[1]
const inOutbox = () => outbox.list('user-a').map((each) => each.requestId)
/** What the next press goes on with, as it stands in this browser. */
const left = () => leftTips.find(ME, CHOICE)

beforeEach(async () => {
  vi.useFakeTimers()
  vi.setSystemTime(Date.UTC(2026, 11, 30, 12))
  window.localStorage.clear()
  leftTips.clear()
  tipOffers.clear()
  tipNumber.keepOnly(null)
  compares = true
  told = []
  reports = []
  signed = []
  now = 1
  calls = { prepare: [], submit: [], release: [] }
  untold = []
  hasSaid = false
  server = {
    prepare: (args) => prepared(args),
    submit: async (args) => accepted(args),
    release: () => true,
  }
  device = () => ({ kind: 'signed' })
  rule = createPressRule({
    pair: ME,
    comparesTips: () => compares,
    told: (tip) => told.push(tip) > 0,
  })
  writes = true
  const data = new Map<string, string>()
  refusesNext = false
  outbox = createOutbox({
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      if (!writes) throw new Error('Storage refused')
      if (refusesNext) {
        refusesNext = false
        throw new Error('full')
      }
      data.set(key, value)
    },
  })
  const ask = <K extends keyof typeof calls>(kind: K, args: object) =>
    calls[kind].push(args as never)
  wires = {
    outbox,
    rule,
    context: () => ({
      binding: WHO,
      keyId: 0,
      signer: {
        scope: WHO,
        send: (entry, keyId, deps) =>
          sendBalanceTip(entry, keyId, {
            ...deps,
            sign: async ({ prepareId }) => {
              const voucher = (id: string) =>
                ({
                  prepareId: id,
                  receipt: { clientRef: id },
                  signature: 's',
                }) as never
              const save = (id: string) =>
                deps.saveSubmit(entry.requestId, voucher(id))
              const answer = device(save, prepareId)
              if (answer.kind !== 'signed') return answer as never
              signed.push(prepareId)
              return { kind: 'signed', submit: voucher(prepareId) } as never
            },
            commit: async () => {},
          }),
      },
    }),
    convex: {
      prepareTip: async (args) => server.prepare(args, ask('prepare', args)),
      submitTip: async (args) => server.submit(args, ask('submit', args)),
      releasePrepare: async (args) =>
        server.release(args, ask('release', args)),
    },
    newRequestId: rule.newId,
    onUntoldSavedTip: (id) => untold.push(id) > 0 && hasSaid,
    report: (id, job) => reports.push([id, job]),
    lock: async (_name, fn) => ({ ran: true, value: await fn() }),
  }
  queue = createSendQueue(WHO, wires)
  tipNumber.took(ME, at(1))
  await run(1_000)
})
afterEach(() => {
  queue.dispose()
  vi.useRealTimers()
  window.localStorage.clear()
})

describe('a press that is a tip', () => {
  it('names itself in each call, moves the number, and leaves nothing', async () => {
    const tip = press()
    expect(await done(tip)).toEqual({ status: 'sent' })
    expect(calls.prepare).toEqual([
      expect.objectContaining({
        requestId: tip.requestId,
        seenRevision: at(1),
        pressId: tip.press.id,
        // An empty list as well: it takes over a tip that names no press.
        leftPressId: [],
      }),
    ])
    expect(calls.prepare[0]).not.toHaveProperty('firstPressId')
    expect(calls.submit).toMatchObject([{ pressId: tip.press.id }])
    expect(calls.release).toEqual([])
    expect(left()).toBeNull()
    // Its own two changes are known to the next press.
    const next = press()
    await done(next)
    expect(calls.prepare[1]).toMatchObject({ seenRevision: at(3) })
    expect(calls.prepare[1]!.requestId).not.toBe(tip.requestId)
  })

  it('goes on with the tip its button offers again, in every call that can make one', async () => {
    server.release = () => false
    server.prepare = (args) => prepared(args, { revision: undefined })
    const one = press()
    expect(await done(one)).toEqual(NOT_SENT_END)
    server.prepare = (args) => prepared(args)
    const two = press()
    expect(await done(two)).toEqual({ status: 'sent' })
    expect(calls.prepare[1]).toMatchObject({
      requestId: one.requestId,
      leftPressId: [one.press.id],
      firstPressId: one.press.id,
      pressId: two.press.id,
    })
    // Once it was a tip, nothing is offered again.
    const three = press()
    expect(three.requestId).not.toBe(one.requestId)
    expect(three.press).not.toHaveProperty('first')
  })
})

describe('a ready press on a second browser before the saved tip result', () => {
  it.each([
    [true, false, 'TAB_TIP_PENDING'],
    [false, false, 'TAB_TIP_PENDING'],
    // The words then say how it ended, and not that it is checked.
    [true, true, 'EARLIER_TIP_SENT'],
    [false, true, 'EARLIER_TIP_SENT'],
  ])(
    'signs nothing and closes only the new prepare, release answered %s, this page has said how that tip ended: %s',
    async (released, said, code) => {
      hasSaid = said
      server.release = () => released
      server.prepare = (args) =>
        prepared(args, {
          sameSavedTip: 'already-sent',
          otherOpen: ['already-sent'],
        })
      const tip = press({ waited: false })
      expect(await done(tip)).toEqual({ status: 'failed', code })
      expect(calls.prepare[0]?.seenRevision).toBe(at(1))
      expect(signed).toEqual([])
      expect(calls.submit).toEqual([])
      expect(calls.release.map((x) => x.requestId)).toEqual([tip.requestId])
      expect(inOutbox()).toEqual([])
      expect(untold).toEqual(['already-sent'])
      server.prepare = (args) => prepared(args)
      expect(await done(press({ waited: false }))).toEqual({ status: 'sent' })
      expect(signed).toHaveLength(1)
      expect(calls.submit).toHaveLength(1)
      expect(untold).toHaveLength(1)
    }
  )
})

describe('the same answer, for a tip whose prepare is asked again', () => {
  const saved = { sameSavedTip: 'already-sent', otherOpen: ['already-sent'] }
  it('after a lost answer: the press is stopped, with nothing signed', async () => {
    server.prepare = (args, count) => {
      if (count === 1) throw new Error('lost')
      return prepared(args, saved)
    }
    const tip = press({ waited: false })
    await run(60_000)
    expect(await done(tip)).toEqual({
      status: 'failed',
      code: 'TAB_TIP_PENDING',
    })
    expect(calls.prepare.map((x) => [x.requestId, x.pressId])).toEqual(
      Array(2).fill([tip.requestId, tip.press.id])
    )
    expect(signed).toEqual([])
  })

  it('never after a voucher that may have left: that one is only sent again', async () => {
    server.submit = () => Promise.reject(new Error('lost'))
    const tip = press({ waited: false })
    await run(60_000)
    expect(await done(tip)).toEqual({ status: 'checking' })
    const sends = calls.submit.length
    server.prepare = (args) => prepared(args, saved)
    queue.enqueue(outbox.list('user-a')[0]!)
    await run(60_000)
    expect(await done(tip)).toEqual({ status: 'checking' })
    expect(calls.submit.length).toBeGreaterThan(sends)
    expect(calls.prepare).toHaveLength(1)
    expect(inOutbox()).toEqual([tip.requestId])
    expect(untold).toEqual([])
  })
})

describe('a tip that was accepted before', () => {
  it('is said as sent once: nothing is signed, sent or closed', async () => {
    server.prepare = () => before('from-another-tab')
    const tip = press()
    expect(await done(tip)).toEqual({ status: 'sent', receiptId: 'r-before' })
    expect(reports.map(([, job]) => job)).toEqual([
      { status: 'sent', receiptId: 'r-before' },
    ])
    expect(signed).toEqual([])
    expect(calls).toMatchObject({ submit: [], release: [] })
    expect(calls.prepare).toHaveLength(1)
    expect(inOutbox()).toEqual([])
    // It is no tip to go on with, and the next press knows of its change.
    expect(left()).toBeNull()
    server.prepare = (args) => prepared(args)
    const next = press()
    await done(next)
    expect(calls.prepare[1]).toMatchObject({ seenRevision: at(9) })
    expect(calls.prepare[1]).not.toHaveProperty('firstPressId')
  })

  it('also when that answer comes after the page gave up: its button says so, and no press goes on with it', async () => {
    const late = later<PrepareAnswer>()
    server.prepare = () => late.promise
    const tip = press()
    await run(NO_ANSWER_MS)
    expect(await done(tip)).toEqual(NOT_SENT_END)
    expect(left()).toMatchObject({ requestId: tip.requestId })
    late.answer(before('from-another-tab'))
    await run()
    expect(told).toMatchObject([{ choice: CHOICE, ids: [tip.requestId] }])
    expect(left()).toBeNull()
    // Nothing is open that could be closed.
    expect(calls.release).toEqual([])
  })
})

describe('a press that is no tip any more', () => {
  const other = { otherChangeAgoMs: 0 }

  it('signs nothing, says that nothing was sent, and closes its prepare in its own name', async () => {
    server.prepare = (args) => prepared(args, { revision: undefined })
    const tip = press()
    expect(await done(tip)).toEqual(NOT_SENT_END)
    expect(signed).toEqual([])
    expect(calls.submit).toEqual([])
    expect(calls.release).toEqual([
      {
        requestId: tip.requestId,
        prepareId: `p-${tip.requestId}`,
        pressId: tip.press.id,
        leftPressId: [],
      },
    ])
    expect(inOutbox()).toEqual([])
    // Closed: this browser has nothing left of it.
    expect(left()).toBeNull()
  })

  it('that knew no number is stopped by a change right before its prepare, and by none long ago', async () => {
    server.prepare = (args) => prepared(args, other)
    expect(await done(press({ seen: null }))).toEqual(NOT_SENT_END)
    server.prepare = (args) => prepared(args, { otherChangeAgoMs: 60_000 })
    expect(await done(press({ seen: null }))).toEqual({ status: 'sent' })
    expect(calls.prepare.map((each) => each.seenRevision)).toEqual([null, null])
  })

  it('does not wait for the close, and is kept for the next press until that is answered', async () => {
    const close = later<ReleaseAnswer>()
    server.prepare = (args) => prepared(args, { revision: undefined })
    server.release = () => close.promise
    const tip = press()
    expect(await done(tip)).toEqual(NOT_SENT_END)
    expect(left()).toMatchObject({
      requestId: tip.requestId,
      names: [tip.press.id],
    })
    close.answer(true)
    await run()
    expect(left()).toBeNull()
  })

  const passage = { text: 'Old words.', startOffset: 0, endOffset: 10 }

  it('offers a reload only for changed words on an unsigned line prepare', async () => {
    server.prepare = () => {
      throw refusal('TAB_WORDS_CHANGED')
    }
    expect(await done(press({ passage }))).toEqual({
      status: 'failed',
      code: 'WORDS_CHANGED',
    })
    await run(20_000)
    expect(calls.prepare).toHaveLength(1)
    expect(calls.prepare[0]?.highlight).toEqual(passage)
    expect(signed).toEqual([])
    expect(calls.submit).toEqual([])
    expect(inOutbox()).toEqual([])
  })

  it('keeps an unknown answer for the whole article out of the line reload path', async () => {
    server.prepare = () => {
      throw refusal('TAB_WORDS_CHANGED')
    }
    expect(await done(press())).toEqual(NOT_SENT_END)
    expect(signed).toEqual([])
    expect(calls.submit).toEqual([])
  })

  it('a words answer after signing leaves the same voucher for checking across a reload', async () => {
    server.submit = async () => {
      throw refusal('TAB_WORDS_CHANGED')
    }
    const tip = press({ passage })
    expect(await done(tip)).toEqual({ status: 'checking' })
    const stored = outbox.list('user-a')[0]!
    expect(stored.requestId).toBe(tip.requestId)
    expect(stored.submit?.prepareId).toBe(signed[0])
    const resumed = entryFor(stored, ME, 'after-reload')
    expect(resumed.leftover).toBe(true)
    const keys = leftoverKeys(resumed)
    expect(keys).toEqual([tip.requestId, 'prepare:' + signed[0]])
    expect(leftoverStep(resumed, keys, new Map())).toEqual({ do: 'wait' })
    expect(inOutbox()).toEqual([tip.requestId])
    expect(calls.prepare).toHaveLength(1)
    expect(signed).toHaveLength(1)
    expect(calls.submit).toHaveLength(1)
  })

  it('TAB_READER_CHANGED at prepare never signs or retries the stopped press', async () => {
    // The wallet changed before the comparison with the earlier tip.
    server.prepare = () => {
      throw refusal('TAB_READER_CHANGED')
    }
    const entry = press()
    expect(await done(entry)).toEqual({
      status: 'failed',
      code: 'TAB_READER_CHANGED',
    })
    expect(calls.prepare).toHaveLength(1)
    expect(signed).toEqual([])
    expect(calls.submit).toEqual([])
    expect(inOutbox()).toEqual([])
    // Only a deliberate new press may pay.
    server.prepare = (args) => prepared(args)
    await run(2_000)
    expect(calls.prepare).toHaveLength(1)
    expect(await done(press())).toEqual({ status: 'sent' })
    expect(signed).toHaveLength(1)
    expect(calls.submit).toHaveLength(1)
  })

  it('names the earlier tip only for the stopped prepare and keeps its number and offer', async () => {
    server.prepare = () => {
      throw refusal('TAB_TIP_CROSSED', {
        tipRevision: at(7),
        earlierTipSent: true,
      })
    }
    const tip = press()
    expect(await done(tip)).toEqual({
      status: 'failed',
      code: 'EARLIER_TIP_SENT',
    })
    expect(signed).toEqual([])
    expect(calls.submit).toEqual([])
    expect(inOutbox()).toEqual([])
    server.prepare = (args) => prepared(args)
    expect(await done(press())).toEqual({ status: 'sent' })
    expect(calls.prepare[1]).toMatchObject({
      requestId: tip.requestId,
      seenRevision: at(7),
      firstPressId: tip.press.id,
    })
    expect(signed).toHaveLength(1)
    expect(calls.submit).toHaveLength(1)
  })

  it('a crossed answer after signing cannot end a voucher or report an earlier tip', async () => {
    server.submit = async () => {
      throw refusal('TAB_TIP_CROSSED', {
        tipRevision: at(7),
        earlierTipSent: true,
      })
    }
    const tip = press()
    expect(await done(tip)).toEqual({ status: 'checking' })
    expect(inOutbox()).toEqual([tip.requestId])
    expect(calls.submit).toHaveLength(1)
  })

  // No current signer saves a voucher and then asks to prepare again.
  // Even if it does, no later prepare can settle that voucher. Its own
  // request and prepare must still be there to ask about after a reload.
  it.each([
    ['TAB_READER_CHANGED', true],
    ['TAB_TIP_CROSSED', true],
    ['TAB_TIP_PENDING', true],
    ['TAB_READER_CHANGED', false],
  ] as const)(
    'a saved voucher keeps its id instead of another prepare (%s, can mark it: %s)',
    async (code, canMark) => {
      const saves: boolean[] = []
      device = (save, prepareId) => {
        saves.push(save(prepareId))
        writes = canMark
        return { kind: 'retry_prepare', reason: 'unknown_leaf' }
      }
      // A refusal of a new prepare could say nothing about the first
      // one. No new id may be advertised, whatever that refusal would be.
      const announced: string[][] = []
      wires.noteIds = (ids) => {
        announced.push([...ids])
        return true
      }
      server.prepare = (args, count) => {
        if (count === 1) return prepared(args)
        throw refusal(
          code,
          code === 'TAB_TIP_CROSSED'
            ? { tipRevision: at(7), earlierTipSent: true }
            : {}
        )
      }
      const tip = press()
      const id = tip.requestId
      outbox.update(id, { load: 'here' })
      expect(await done(tip)).toEqual({ status: 'checking' })
      expect(saves).toEqual([true])
      expect(calls.prepare).toHaveLength(1)
      expect(inOutbox()).toEqual([id])
      const prepareId = `p-${id}`
      const saved = () => outbox.list('user-a')[0]!
      expect(saved().submit).toEqual({
        prepareId,
        receipt: { clientRef: prepareId },
        signature: 's',
      })
      expect(!!saved().taken).toBe(canMark)
      expect(announced).toEqual([[id]])

      // An old copy can still be in the poller's hands. If storage refused
      // the mark, even a new queue on this page retries only the mark.
      await run(10_000)
      queue.enqueue(tip)
      await queue.idle()
      expect(calls.submit).toEqual([])
      expect(calls.prepare).toHaveLength(1)
      expect(!!saved().taken).toBe(canMark)
      queue.dispose()
      queue = createSendQueue(WHO, wires)
      queue.enqueue(saved())
      await queue.idle()
      expect(calls.submit).toEqual([])
      writes = true
      await run(10_000)
      queue.enqueue(saved())
      await queue.idle()
      const held = saved()
      expect(held.taken).toBe(true)
      expect(entryFor(held, ME, 'here').leftover).toBe(true)
      expect(entryFor(held, ME, 'after-reload').leftover).toBe(true)
      expect(queue.enqueue(held)).toBe(false)
      expect(last(tip)).toEqual({ status: 'checking' })
      expect(calls.prepare).toHaveLength(1)
      expect(calls.submit).toEqual([])
      expect(calls.release).toEqual([])
      expect(saves).toEqual([true])

      const keys = leftoverKeys(held)
      const row = `prepare:${prepareId}`
      expect(keys).toEqual([id, row])
      const closed = (requestId: string) => ({
        requestId,
        state: 'closed' as const,
      })
      expect(leftoverStep(held, keys, new Map([[id, closed(id)]]))).toEqual({
        do: 'wait',
      })
      expect(
        leftoverStep(held, keys, new Map(keys.map((key) => [key, closed(key)])))
      ).toEqual({
        do: 'end',
        job: { status: 'failed', code: 'EXPIRED_CONFIRMED' },
        sameId: false,
      })
      const receipt = {
        receiptId: 'receipt',
        articleId: tip.articleId,
        amountCents: tip.amountCents,
        passage: null,
        writerName: 'Writer',
        articleTitle: 'Article',
      }
      expect(
        leftoverStep(
          held,
          keys,
          new Map([
            [row, { requestId: row, state: 'accepted' as const, receipt }],
          ])
        )
      ).toEqual({
        do: 'end',
        job: { status: 'sent', receiptId: 'receipt' },
        sameId: false,
      })
    }
  )

  it.each([
    { earlierTipSent: true },
    { tipRevision: at(7), earlierTipSent: 'true' },
  ])(
    'a crossed answer without a number or clear proof says only that this press stopped (%j)',
    async (fields) => {
      server.prepare = () => {
        throw refusal('TAB_TIP_CROSSED', fields)
      }
      expect(await done(press())).toEqual(NOT_SENT_END)
      expect(signed).toEqual([])
    }
  )

  it('is refused as crossed: the next press goes on with it, and with the number of that answer', async () => {
    server.prepare = () => {
      throw refusal('TAB_TIP_CROSSED', { tipRevision: at(7) })
    }
    const tip = press()
    expect(await done(tip)).toEqual(NOT_SENT_END)
    server.prepare = (args) => prepared(args)
    const next = press()
    expect(await done(next)).toEqual({ status: 'sent' })
    expect(calls.prepare[1]).toMatchObject({
      requestId: tip.requestId,
      seenRevision: at(7),
      firstPressId: tip.press.id,
    })
  })
})

describe('an id from before the numbers were renewed', () => {
  const NEW = 'b'.repeat(16)
  const old = () => {
    throw refusal('TAB_OLD_ID', { tipRevision: at(1, NEW) })
  }

  it('is replaced once by a new one that names the old one', async () => {
    server.prepare = (args, count) =>
      count === 1
        ? old()
        : prepared(args, { revision: { from: at(1, NEW), to: at(2, NEW) } })
    const tip = press()
    expect(await done(tip)).toEqual({ status: 'sent' })
    const [, second] = calls.prepare
    expect(second!.requestId).toMatch(new RegExp(`^${NEW}-`))
    expect(second).toMatchObject({
      replacesRequestId: tip.requestId,
      pressId: tip.press.id,
      leftPressId: [],
      // The number of its finger: whether that crossed is the server's word.
      seenRevision: at(1),
    })
    expect(signed).toEqual([`p-${second!.requestId}`])
  })

  it('a second refusal ends it as not sent, and the next press names both ids', async () => {
    server.prepare = old
    const tip = press()
    expect(await done(tip)).toEqual(NOT_SENT_END)
    expect(calls.prepare).toHaveLength(2)
    const second = calls.prepare[1]!.requestId
    server.prepare = (args) => prepared(args)
    const next = press()
    await done(next)
    expect(calls.prepare[2]).toMatchObject({
      requestId: second,
      replacesRequestId: tip.requestId,
      firstPressId: tip.press.id,
      leftPressId: [tip.press.id],
    })
  })
})

describe('a prepare that has run out', () => {
  const expired = () => {
    throw refusal('TAB_PREPARE_EXPIRED')
  }
  it.each([
    ['asks once more where it goes on with an earlier request', true, 2],
    ['ends where the request is its own', false, 1],
  ])('%s', async (_name, tooOld, prepares) => {
    server.prepare = expired
    const tip = press({ tooOld })
    expect(await done(tip)).toEqual({
      status: 'failed',
      code: 'TAB_PREPARE_EXPIRED',
    })
    expect(calls.prepare).toHaveLength(prepares)
  })
})

describe('a server of an earlier release', () => {
  it('is asked for no tip: said at once, with no call', async () => {
    compares = false
    const tip = press()
    expect(await done(tip)).toEqual(NOT_SENT_END)
    expect(calls).toEqual({ prepare: [], submit: [], release: [] })
    expect(inOutbox()).toEqual([])
  })

  it('gets no new argument, also when it came between two calls', async () => {
    server.prepare = (args) => {
      compares = false
      return prepared(args)
    }
    expect(await done(press())).toEqual({ status: 'sent' })
    expect(calls.submit[0]).not.toHaveProperty('pressId')
    compares = true
    device = () => ({ kind: 'stop', reason: 'key_missing' })
    const tip = press()
    await done(tip)
    expect(calls.release).toEqual([
      { requestId: tip.requestId, prepareId: `p-${tip.requestId}` },
    ])
  })
})

describe('another press has the prepare', () => {
  const taken = () => {
    throw refusal('TAB_ANOTHER_PRESS')
  }
  it.each<[string, () => void, object]>([
    [
      'when it is asked for',
      () => (server.prepare = taken),
      { submit: 0, release: 0 },
    ],
    [
      'when it is sent: nothing of it is closed',
      () => (server.submit = async () => taken()),
      { submit: 1, release: 0 },
    ],
    [
      'when it is closed after the key stopped',
      () => {
        device = () => ({ kind: 'stop', reason: 'key_missing' })
        server.release = () => 'another-press'
      },
      { submit: 0, release: 1 },
    ],
    [
      'when it is closed after its submit was refused',
      () => {
        server.submit = async () => {
          throw refusal('TAB_CLOSING')
        }
        server.release = () => 'another-press'
      },
      { submit: 1, release: 1 },
    ],
  ])('%s: not sent, and kept for the next press', async (_name, set, made) => {
    set()
    const tip = press()
    expect(await done(tip)).toEqual(NOT_SENT_END)
    expect(calls.prepare).toHaveLength(1)
    expect({
      submit: calls.submit.length,
      release: calls.release.length,
    }).toEqual(made)
    expect(inOutbox()).toEqual([])
    expect(left()).toMatchObject({
      requestId: tip.requestId,
      names: [tip.press.id],
      first: tip.press.id,
    })
  })
})

describe('what a press leaves', () => {
  it.each<[string, () => void]>([
    [
      'no answer to the prepare',
      () => (server.prepare = () => new Promise(() => {})),
    ],
    [
      'a prepare refused as another press',
      () =>
        (server.prepare = () => {
          throw refusal('TAB_ANOTHER_PRESS')
        }),
    ],
    [
      'no answer to the release',
      () => {
        server.prepare = (args) => prepared(args, { revision: undefined })
        server.release = () => {
          throw new Error('lost')
        }
      },
    ],
    [
      'a release that says no',
      () => {
        server.prepare = (args) => prepared(args, { revision: undefined })
        server.release = () => false
      },
    ],
    [
      'a release refused as another press',
      () => {
        server.prepare = (args) => prepared(args, { revision: undefined })
        server.release = () => 'another-press'
      },
    ],
  ])(
    '%s: it stays, with at most eight names, its own first',
    async (_n, set) => {
      set()
      const presses: Entry[] = []
      for (let i = 0; i < 10; i++) {
        const tip = press()
        presses.unshift(tip)
        await run(NO_ANSWER_MS)
        expect(await done(tip)).toEqual(NOT_SENT_END)
        expect(left()).toMatchObject({
          requestId: presses.at(-1)!.requestId,
          names: presses.slice(0, 8).map((each) => each.press.id),
          first: presses.at(-1)!.press.id,
        })
      }
      expect(calls.prepare.at(-1)!.leftPressId).toEqual(
        presses.slice(1, 9).map((each) => each.press.id)
      )
    }
  )

  it('stands from before its release is answered, also where the press waits for that', async () => {
    const close = later<ReleaseAnswer>()
    device = () => ({ kind: 'stop', reason: 'key_missing' })
    server.release = () => close.promise
    const tip = press()
    await run()
    expect(calls.release).toHaveLength(1)
    // The page can end now: the next one still goes on with this tip.
    expect(last(tip)).toBeUndefined()
    expect(left()).toMatchObject({ names: [tip.press.id] })
    close.answer(true)
    expect(await done(tip)).toMatchObject({ status: 'failed' })
    expect(left()).toBeNull()
  })

  it('is as old as its newest id: that is when its prepare was asked for', async () => {
    const first = later<PrepareAnswer>()
    server.prepare = (_, count) => {
      if (count === 1) return first.promise
      throw refusal('TAB_ANOTHER_PRESS')
    }
    const tip = press()
    const began = Date.now()
    await run(10_000)
    first.lose(refusal('TAB_OLD_ID', { tipRevision: at(1) }))
    expect(await done(tip)).toEqual(NOT_SENT_END)
    expect(left()).toMatchObject({
      replaces: tip.requestId,
      madeAt: { wall: began + 10_000 },
    })
  })

  it('goes when the server says that it is closed, under each id until it says so', async () => {
    server.prepare = () => {
      throw refusal('TAB_OLD_ID', { tipRevision: at(1) })
    }
    const tip = press()
    await done(tip)
    // Two ids now. Nothing is known of the newest, and the other is closed.
    server.prepare = (args) => prepared(args, { revision: undefined })
    server.release = ({ requestId }) => requestId === tip.requestId
    const next = press()
    expect(await done(next)).toEqual(NOT_SENT_END)
    expect(calls.release.map((each) => each.requestId)).toEqual([
      next.requestId,
      tip.requestId,
    ])
    for (const each of calls.release)
      expect(each).toMatchObject({
        pressId: next.press.id,
        leftPressId: [tip.press.id],
      })
    expect(left()).toBeNull()
  })

  it('stays as a later press wrote it, when the answer for the earlier one comes last', async () => {
    const close = later<ReleaseAnswer>()
    server.prepare = (args) => prepared(args, { revision: undefined })
    server.release = () => close.promise
    const one = press()
    await done(one)
    server.prepare = () => {
      throw refusal('TAB_ANOTHER_PRESS')
    }
    const two = press()
    await done(two)
    const kept = left()
    expect(kept).toMatchObject({ names: [two.press.id, one.press.id] })
    close.answer(true)
    await run()
    expect(left()).toEqual(kept)
  })
})

describe('a press after one that was given up on', () => {
  it('waits for the close, and then asks with the number as it is by then', async () => {
    const late = later<PrepareAnswer>()
    server.prepare = () => late.promise
    const one = press()
    await run(NO_ANSWER_MS)
    expect(await done(one)).toEqual(NOT_SENT_END)
    server.prepare = (args, count) => {
      if (count > 2) return prepared(args)
      throw refusal('TAB_TIP_PENDING', { earlierRequestId: one.requestId })
    }
    const two = press()
    await run()
    expect(calls.prepare).toHaveLength(2)
    expect(calls.release).toEqual([])
    late.answer(prepared(one))
    expect(await done(two)).toEqual({ status: 'sent' })
    expect(calls.release).toMatchObject([
      { requestId: one.requestId, pressId: one.press.id },
    ])
    expect(calls.prepare.map((each) => each.seenRevision)).toEqual([
      ...[at(1), at(1)],
      // What its own page changed is known to it.
      at(2),
    ])
    expect(signed).toHaveLength(1)
  })
})

describe('a later press of the same tip has the entry of its id', () => {
  it('the earlier one goes no further, and takes nothing from it', async () => {
    const held = later<PrepareAnswer>()
    server.prepare = () => held.promise
    const one = press()
    await run()
    // As "Send" writes it: the same id, another press.
    const two = { ...one, press: { ...one.press, id: crypto.randomUUID() } }
    outbox.put(two)
    held.answer(prepared(one))
    // The later one speaks for the tip itself.
    expect(await done(one)).toBeUndefined()
    expect(calls.submit).toEqual([])
    expect(outbox.list('user-a')).toMatchObject([
      { press: { id: two.press.id } },
    ])
  })

  it('goes right after the earlier one, whose voucher gets no answer and does not leave again', async () => {
    server.submit = () => Promise.reject(new Error('no answer'))
    const one = press()
    await run()
    expect(calls.submit).toHaveLength(1)
    // The page learns that nothing of it is open while its job still runs.
    outbox.remove(one.requestId)
    rule.concluded(one, [one.requestId], NOT_SENT_END as JobStatus)
    await run(1)
    reports = []
    server.submit = async (args) => accepted(args)
    const two = press()
    expect(two).toMatchObject({
      requestId: one.requestId,
      press: { waited: true, names: [one.press.id] },
    })
    // It waits here once, whoever asks for it again.
    expect(queue.enqueue(two)).toBe(false)
    // The earlier one stops where it would have asked again.
    await run(1_000)
    expect(await done(two)).toEqual({ status: 'sent' })
    expect(reports).toEqual([[two.requestId, { status: 'sent' }]])
    expect(calls.submit).toMatchObject([
      { pressId: one.press.id },
      { pressId: two.press.id },
    ])
    expect(queue.busy()).toBe(false)
  })
})

describe('a tip put aside for its reader after it was queued', () => {
  const lineUp = async (over: Partial<OutboxEntry>, refuses = false) => {
    const held = later<PrepareAnswer>()
    const first = press()
    server.prepare = (args) =>
      args.requestId === first.requestId ? held.promise : prepared(args)
    await run()
    const behind = { ...first, requestId: 'behind', originId: undefined }
    behind.press = { ...first.press, id: 'press-behind' }
    outbox.put(behind)
    // The engine hands over the entry as it was before the change.
    queue.enqueue(behind)
    refusesNext = refuses
    expect(outbox.update('behind', over)).toBe(!refuses)
    expect(refusesNext).toBe(false)
    held.answer(prepared(first))
    await queue.idle()
    return first
  }

  it('is asked for and signed when nothing put it aside', async () => {
    const first = await lineUp({})
    expect(calls.prepare.map(({ requestId }) => requestId)).toEqual([
      first.requestId,
      'behind',
    ])
  })

  it.each([
    ['', false],
    [', also when storage refuses that once', true],
  ])(
    'is never asked for, signed or ended by the queue: it stays for the press of its reader%s',
    async (_storage, refuses) => {
      const first = await lineUp({ waiting: true }, refuses)
      expect(calls.prepare.map(({ requestId }) => requestId)).toEqual([
        first.requestId,
      ])
      expect(signed).toEqual([`p-${first.requestId}`])
      expect(reports.filter(([id]) => id === 'behind')).toEqual([])
      expect(
        outbox.list('user-a').filter(({ requestId }) => requestId === 'behind')
      ).toMatchObject([{ waiting: true }])
    }
  )

  it('a signed one that may have left has no such mark, and is sent again as it was signed', async () => {
    const submit = { prepareId: 'p-behind', receipt: {}, signature: 's' }
    await lineUp({ submit: submit as never })
    expect(calls.prepare).toHaveLength(1)
    expect(calls.submit.map(({ prepareId }) => prepareId)).toContain('p-behind')
    expect(signed).toHaveLength(1)
  })
})

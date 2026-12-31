/**
 * The tips of other page loads (`lib/payments/leftovers.ts`): what the
 * server's answers allow, and a page that asks, closes and ends them. The
 * module is given no way to prepare, sign or submit, so what is shown here
 * is the other half: "not sent" only after the server's own answer for every
 * id, and an acceptance under any id that always wins.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { withCrossTabLock } from '../../lib/browser/crossTabLock'
import {
  createLeftovers,
  leftoverKeys,
  leftoverStep,
  type LeftoverDeps,
  type OpenRow,
} from '../../lib/payments/leftovers'
import { createOutbox, type OutboxEntry } from '../../lib/payments/outbox'
import { loadLockName } from '../../lib/payments/pageLoad'
import type { RequestAnswer } from '../../lib/payments/reconcile'
import type { JobStatus } from '../../lib/payments/tip-machine'
import { createWebLocks } from '../browser/webLocks'

const T0 = 1_900_000_000_000
/** The end of a prepare made at T0, and the server's margin after it. */
const EXPIRES = T0 + 300_000
const OVER = EXPIRES + 60_001

const entryOf = (over: Partial<OutboxEntry> = {}): OutboxEntry => ({
  requestId: 'tip',
  userId: 'reader',
  articleId: 'article',
  passage: null,
  amountCents: 100,
  estimate: '0',
  createdAt: T0,
  meta: { articleTitle: 'A', writerName: 'W', href: null },
  load: 'gone',
  ...over,
})
const voucher = (prepareId?: string) =>
  ({
    prepareId,
    receipt: {},
    signature: 'sig',
  }) as unknown as NonNullable<OutboxEntry['submit']>
const base = {
  keyId: 1,
  writer: 'G',
  cumulative: '0',
  expiresAt: EXPIRES,
} as NonNullable<OutboxEntry['signBase']>
const signedEntry = (over: Partial<OutboxEntry> = {}) =>
  entryOf({ signBase: base, submit: voucher('row'), ...over })

const accepted = (
  requestId: string,
  facts: Partial<Extract<RequestAnswer, { state: 'accepted' }>['receipt']> = {}
): RequestAnswer => ({
  requestId,
  state: 'accepted',
  receipt: {
    receiptId: `receipt-${requestId}`,
    articleId: 'article',
    amountCents: 100,
    passage: null,
    writerName: 'W',
    articleTitle: 'A',
    ...facts,
  },
})
type Said = Omit<RequestAnswer, 'requestId'>
const step = (
  entry: OutboxEntry,
  said: Record<string, Said | RequestAnswer>,
  stuck: string[] = [],
  more: string[] = []
) =>
  leftoverStep(
    entry,
    leftoverKeys(entry, more),
    new Map(
      Object.entries(said).map(([key, answer]) => [
        key,
        { requestId: key, ...answer } as RequestAnswer,
      ])
    ),
    new Set(stuck)
  )
const notSent = (sameId: boolean) => ({
  do: 'end',
  job: { status: 'failed', code: 'EXPIRED_CONFIRMED' },
  sameId,
})

/** The server's data was put back to a copy that may lack this tip. */
const NOT_HERE = { state: 'unknown', why: 'not-here' } as Said
const LOST = {
  do: 'end',
  job: { status: 'failed', code: 'OUTCOME_LOST' },
  sameId: false,
}

describe('what the answers allow', () => {
  it('asks for every id the tip ever had, and for the row its voucher names', () => {
    expect(
      leftoverKeys(
        signedEntry({
          requestId: 'c',
          originId: 'a',
          pastIds: ['a', 'b'],
          replacesRequestId: 'z',
        }),
        ['other tab', 'a']
      )
    ).toEqual(['other tab', 'a', 'b', 'c', 'z', 'prepare:row'])
  })

  it.each<[string, OutboxEntry, Record<string, Said | RequestAnswer>, unknown]>(
    [
      [
        'never reached the server: not sent, and a new press may keep its id',
        entryOf(),
        { tip: { state: 'none', checkedAt: T0 } as Said },
        notSent(true),
      ],
      [
        'prepared and over: not sent',
        entryOf(),
        { tip: { state: 'closed' } },
        notSent(false),
      ],
      [
        'prepared and open: closed first',
        entryOf(),
        { tip: { state: 'open' } },
        { do: 'close', rows: [{ requestId: 'tip' }] },
      ],
      [
        'over by time, but its page could still renew it: closed too',
        entryOf(),
        { tip: { state: 'closed', mayRefresh: true } as Said },
        { do: 'close', rows: [{ requestId: 'tip' }] },
      ],
      [
        'signed and open: closed by the row its voucher names',
        signedEntry(),
        { tip: { state: 'open' }, 'prepare:row': { state: 'open' } },
        { do: 'close', rows: [{ requestId: 'tip', prepareId: 'row' }] },
      ],
      [
        'signed, and nothing found: no word until the server looked late enough',
        signedEntry(),
        {
          tip: { state: 'none', checkedAt: OVER } as Said,
          'prepare:row': { state: 'none', checkedAt: OVER - 2 } as Said,
        },
        { do: 'wait' },
      ],
      [
        'signed, nothing found, looked after its prepare had ended: not sent',
        signedEntry(),
        {
          tip: { state: 'none', checkedAt: OVER } as Said,
          'prepare:row': { state: 'none', checkedAt: OVER } as Said,
        },
        notSent(false),
      ],
      [
        'a voucher that names no row: never called not sent',
        signedEntry({ submit: voucher() }),
        { tip: { state: 'closed' } },
        { do: 'wait' },
      ],
      [
        'partly paid before it closed: ended, with no word of a charge',
        signedEntry(),
        {
          tip: { state: 'closed', code: 'TAB_NOT_ACCEPTED' } as Said,
          'prepare:row': { state: 'closed' },
        },
        {
          do: 'end',
          job: { status: 'failed', code: 'TAB_NOT_ACCEPTED' },
          sameId: false,
        },
      ],
      [
        'accepted under its first id while the present one is closed: sent',
        entryOf({ requestId: 'b', originId: 'a' }),
        { a: accepted('a'), b: { state: 'closed' } },
        {
          do: 'end',
          job: { status: 'sent', receiptId: 'receipt-a' },
          sameId: false,
        },
      ],
      [
        'accepted under the id it replaced',
        entryOf({ replacesRequestId: 'z' }),
        { tip: { state: 'none' }, z: accepted('z') },
        {
          do: 'end',
          job: { status: 'sent', receiptId: 'receipt-z' },
          sameId: false,
        },
      ],
      [
        'the receipt is of another amount: found, not sent',
        entryOf(),
        { tip: accepted('tip', { amountCents: 500 }) },
        {
          do: 'end',
          job: { status: 'found', receipt: expect.objectContaining({}) },
          sameId: false,
        },
      ],
      [
        'a receipt that cannot be named: not known',
        entryOf(),
        { tip: accepted('tip', { amountCents: null }) },
        { do: 'wait' },
      ],
      [
        'one id left out of the answer',
        entryOf({ originId: 'a' }),
        { tip: { state: 'closed' } },
        { do: 'wait' },
      ],
      [
        'one id not known',
        entryOf({ originId: 'a' }),
        { tip: { state: 'closed' }, a: { state: 'unknown' } },
        { do: 'wait' },
      ],
      [
        'prepared again under an id this page never heard of',
        entryOf(),
        { tip: { state: 'closed', replacedByRequestId: 'next' } as Said },
        { do: 'ask', ids: ['next'] },
      ],
      [
        'the data lacks what it had: nobody can tell',
        signedEntry(),
        { tip: NOT_HERE, 'prepare:row': NOT_HERE },
        LOST,
      ],
      [
        'one id may be missing, the other is over: nobody can tell',
        entryOf({ originId: 'a' }),
        { tip: { state: 'closed' }, a: NOT_HERE },
        LOST,
      ],
      [
        'one id may be missing, the other is open: that one is closed first',
        entryOf({ originId: 'a' }),
        { tip: { state: 'open' }, a: NOT_HERE },
        { do: 'close', rows: [{ requestId: 'tip' }] },
      ],
      [
        'one id may be missing, the other was accepted: sent',
        entryOf({ originId: 'a' }),
        { tip: accepted('tip'), a: NOT_HERE },
        {
          do: 'end',
          job: { status: 'sent', receiptId: 'receipt-tip' },
          sameId: false,
        },
      ],
      [
        'one id may be missing, the other has no answer',
        entryOf({ originId: 'a' }),
        { a: NOT_HERE },
        { do: 'wait' },
      ],
      [
        'tips are held back: nothing is said yet',
        entryOf(),
        { tip: { state: 'unknown', why: 'not-yet' } as Said },
        { do: 'wait' },
      ],
    ]
  )('%s', (_name, entry, said, expected) => {
    expect(step(entry, said)).toEqual(expected)
  })

  it('an open id the server would not close is waited for, whatever the others say', () => {
    expect(
      step(
        entryOf({ originId: 'a' }),
        { a: { state: 'open' }, tip: { state: 'open' } },
        ['a']
      )
    ).toEqual({ do: 'wait' })
  })
})

/** One browser and one server; each `page()` is a page of the reader. */
function world(entries: OutboxEntry[]) {
  const data = new Map<string, string>()
  const blocked = { write: false }
  const store = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (blocked.write) throw new Error('quota')
      data.set(key, value)
    },
  }
  const locks = createWebLocks()
  const writer = createOutbox(store, () => T0)
  for (const entry of entries) writer.put(entry, true)
  /** What the server has: nothing for an id it does not name. */
  const rows = new Map<string, Said | RequestAnswer>()
  const server = {
    rows,
    asked: [] as string[][],
    closes: [] as OpenRow[],
    /** Rows another session prepared: this one cannot close them. */
    foreign: new Set<string>(),
    down: false,
    /** Runs while a question or a close is on its way. */
    during: null as null | (() => void | Promise<void>),
  }
  const answer = (key: string): RequestAnswer =>
    ({
      requestId: key,
      ...(rows.get(key) ?? { state: 'none', checkedAt: Date.now() }),
    }) as RequestAnswer
  function page(over: Partial<LeftoverDeps> = {}) {
    const outbox = createOutbox(store, () => T0)
    const said: [string[], JobStatus][] = []
    const kept: string[] = []
    const here = { bound: true, listed: new Set<string>() }
    const leftovers = createLeftovers({
      list: () => outbox.list('reader'),
      outbox,
      counted: (entry) => here.listed.has(entry.requestId),
      moreIds: () => [],
      ask: async (keys) => {
        server.asked.push(keys)
        const got = new Map(keys.map((key) => [key, answer(key)]))
        await Promise.resolve()
        const during = server.during
        server.during = null
        await during?.()
        return server.down ? null : got
      },
      close: async (row) => {
        server.closes.push(row)
        const during = server.during
        server.during = null
        await during?.()
        if (server.down) return null
        const state = rows.get(row.requestId)?.state
        if (server.foreign.has(row.requestId) || state !== 'open') return false
        rows.set(row.requestId, { state: 'closed' })
        if (row.prepareId)
          rows.set(`prepare:${row.prepareId}`, { state: 'closed' })
        return true
      },
      mayAsk: () => here.bound,
      report: (ids, job) => void said.push([ids, job]),
      neverLeft: ({ requestId }) => void kept.push(requestId),
      lock: (name, fn, options) =>
        withCrossTabLock(name, fn, { ...options, locks }),
      locksSupported: () => true,
      ...over,
    })
    const last = () => said.at(-1)?.[1]
    return { leftovers, outbox, said, kept, here, last }
  }
  const stored = () => writer.list('reader')
  /** Another page holds the lock of the load `mark` until the result runs. */
  function holds(mark: string) {
    let free = () => {}
    void locks.request(
      loadLockName(mark),
      {},
      () => new Promise<void>((resolve) => void (free = resolve))
    )
    return () => free()
  }
  return { server, rows, page, stored, holds, blocked, writer, locks }
}
const pass = (ms = 50) => vi.advanceTimersByTimeAsync(ms)
const NOT_SENT = { status: 'failed', code: 'EXPIRED_CONFIRMED' }
const CHECKING = { status: 'checking' }

beforeEach(() => {
  vi.useFakeTimers({ now: T0 + 5_000 })
})
afterEach(() => {
  vi.useRealTimers()
})

describe('a page that finds a tip of a load that is gone', () => {
  it('that never reached the server: checking, then not sent, and its id is kept for a new press', async () => {
    const w = world([entryOf()])
    const p = w.page()
    p.leftovers.check()
    await pass()
    expect(p.said).toEqual([
      [['tip'], CHECKING],
      [['tip'], NOT_SENT],
    ])
    expect(w.stored()).toEqual([])
    expect(p.kept).toEqual(['tip'])
    expect(w.server.closes).toEqual([])
    expect(w.locks.held.size).toBe(0)
    // Nothing is left to ask about.
    await pass(3_600_000)
    expect(w.server.asked).toHaveLength(1)
  })

  it('that is still open: closed on the server first, then not sent', async () => {
    const w = world([signedEntry()])
    w.rows.set('tip', { state: 'open' })
    w.rows.set('prepare:row', { state: 'open' })
    const p = w.page()
    p.leftovers.check()
    await pass()
    expect(w.server.closes).toEqual([{ requestId: 'tip', prepareId: 'row' }])
    expect(p.last()).toEqual(NOT_SENT)
    expect(p.kept).toEqual([])
    expect(w.stored()).toEqual([])
  })

  it('that is accepted while the page wants to close it: sent, never "not sent"', async () => {
    const w = world([signedEntry()])
    w.rows.set('tip', { state: 'open' })
    w.rows.set('prepare:row', { state: 'open' })
    const p = w.page()
    w.server.during = () => {
      // The answer "open" is on its way; the acceptance comes first.
      w.rows.set('tip', accepted('tip'))
      w.rows.set('prepare:row', accepted('prepare:row'))
    }
    p.leftovers.check()
    await pass()
    expect(w.server.closes).toHaveLength(1)
    expect(p.said.map(([, job]) => job.status)).toEqual(['checking', 'sent'])
  })

  it.each([
    ['the question is lost', 'ask'],
    ['the closing is lost', 'close'],
  ])(
    '%s: still checking, and asked again until it is known',
    async (_n, at) => {
      const w = world([entryOf()])
      w.rows.set('tip', { state: 'open' })
      const p = w.page()
      if (at === 'ask') w.server.down = true
      else
        w.server.during = () => {
          w.server.during = () => void (w.server.down = true)
        }
      p.leftovers.check()
      await pass()
      expect(p.said).toEqual([[['tip'], CHECKING]])
      expect(w.stored()).toHaveLength(1)
      await pass(60_000)
      expect(p.last()).toEqual(CHECKING)
      w.server.down = false
      await pass(60_000)
      expect(p.last()).toEqual(NOT_SENT)
      expect(w.stored()).toEqual([])
    }
  )

  it('whose receipt may be missing: its row is ended, and nobody says "not sent"', async () => {
    const w = world([entryOf()])
    w.rows.set('tip', { state: 'open' })
    const p = w.page()
    // The server ends the row, and answers with no "closed".
    w.server.during = () => {
      w.server.during = () => void w.rows.set('tip', NOT_HERE)
    }
    p.leftovers.check()
    await pass(60_000)
    expect(w.server.closes).toHaveLength(1)
    expect(p.said).toEqual([
      [['tip'], CHECKING],
      [['tip'], LOST.job],
    ])
    expect(w.stored()).toEqual([])
    expect(p.kept).toEqual([])
  })

  it('while tips are held back: checking, and its end once they go on', async () => {
    const w = world([entryOf()])
    w.rows.set('tip', { state: 'unknown', why: 'not-yet' } as Said)
    const p = w.page()
    p.leftovers.check()
    await pass(600_000)
    expect(p.said).toEqual([[['tip'], CHECKING]])
    expect(w.stored()).toHaveLength(1)
    w.rows.set('tip', NOT_HERE)
    await pass(300_000)
    expect(p.last()).toEqual(LOST.job)
    expect(w.stored()).toEqual([])
  })

  it.each([
    ['after the data was put back: it never arrived', 6_000, NOT_SENT],
    ['before that: nobody can tell', 5_000, LOST.job],
  ])('pressed 5 s ago with no number yet, %s', async (_, ago, ended) => {
    // That load of the page had been open for longer than this one.
    const down = { steady: performance.now() + 3_600_000, wall: T0 }
    const press = { id: 'p', seen: null, waited: false, names: [] }
    const w = world([
      entryOf({
        requestId: 'none-p',
        press: { ...press, down, madeAt: down },
      }),
    ])
    w.rows.set('none-p', { ...NOT_HERE, restoredAgoMs: ago } as Said)
    const p = w.page()
    p.leftovers.check()
    await pass()
    expect(p.last()).toEqual(ended)
    expect(p.kept).toEqual(ended === NOT_SENT ? ['none-p'] : [])
  })

  it.each([
    [20, NOT_SENT],
    [21, CHECKING],
  ])('whose prepare was made again under %i ids in a row', async (n, ended) => {
    const w = world([entryOf()])
    const by = (id: string) =>
      ({ state: 'closed', replacedByRequestId: id }) as Said
    w.rows.set('tip', by('i1'))
    for (let i = 1; i < n; i++) w.rows.set(`i${i}`, by(`i${i + 1}`))
    w.rows.set(`i${n}`, { state: 'closed' })
    const p = w.page()
    p.leftovers.check()
    await pass()
    expect(p.last()).toEqual(ended)
    expect(w.server.asked).toHaveLength(21)
    expect(w.stored()).toHaveLength(ended === CHECKING ? 1 : 0)
  })

  it('prepared in another session: the server will not close it, so it stays "checking" until its window ended', async () => {
    const w = world([entryOf()])
    w.rows.set('tip', { state: 'open' })
    w.server.foreign.add('tip')
    const p = w.page()
    p.leftovers.check()
    await pass(300_000)
    expect(p.said).toEqual([[['tip'], CHECKING]])
    // Asked once to close it, never again.
    expect(w.server.closes).toHaveLength(1)
    w.rows.set('tip', { state: 'closed', mayRefresh: true } as Said)
    await pass(60_000)
    expect(p.last()).toEqual(CHECKING)
    w.rows.set('tip', { state: 'closed' })
    await pass(300_000)
    expect(p.last()).toEqual(NOT_SENT)
  })

  it('ends by the server alone: no time on this device ends it', async () => {
    const w = world([entryOf()])
    w.rows.set('tip', { state: 'unknown' })
    const p = w.page()
    p.leftovers.check()
    await pass()
    for (const clock of [T0 - 86_400_000, T0 + 7 * 86_400_000]) {
      vi.setSystemTime(clock)
      p.leftovers.check(true)
      await pass()
      expect(p.last()).toEqual(CHECKING)
      expect(w.stored()).toHaveLength(1)
    }
  })
})

describe('a tip that was accepted', () => {
  it('keeps its amount off the balance until the page has read one that counts it', async () => {
    const w = world([entryOf()])
    w.rows.set('tip', accepted('tip'))
    const p = w.page()
    p.leftovers.check()
    await pass()
    expect(p.last()).toMatchObject({ status: 'sent' })
    // The entry is what holds the amount back.
    expect(w.stored()).toHaveLength(1)
    p.here.listed.add('tip')
    p.leftovers.check()
    await pass()
    expect(w.stored()).toEqual([])
    expect(p.said.map(([, job]) => job.status)).toEqual(['checking', 'sent'])
  })

  it('goes at the next look at the latest, when the balance names newer tips only', async () => {
    const w = world([entryOf()])
    w.rows.set('tip', accepted('tip'))
    const p = w.page()
    p.leftovers.check()
    await pass(120_000)
    expect(w.stored()).toEqual([])
    expect(p.said.map(([, job]) => job.status)).toEqual(['checking', 'sent'])
  })
})

describe('a tip whose own page is still open', () => {
  it('is not asked about, not closed and not ended here while that page has it', async () => {
    const w = world([entryOf({ load: 'open' })])
    w.rows.set('tip', { state: 'open' })
    w.holds('open')
    await pass()
    const p = w.page()
    p.leftovers.check()
    await pass(600_000)
    expect(p.said).toEqual([[['tip'], CHECKING]])
    expect(w.server.asked).toEqual([])
    expect(w.server.closes).toEqual([])
    expect(w.stored()[0]).not.toHaveProperty('taken')
  })

  it('ends here as sent once the session lists it', async () => {
    const w = world([entryOf({ load: 'open' })])
    w.rows.set('tip', accepted('tip'))
    w.holds('open')
    await pass()
    const p = w.page()
    p.here.listed.add('tip')
    p.leftovers.check()
    await pass()
    expect(p.last()).toMatchObject({ status: 'sent' })
    expect(w.server.closes).toEqual([])
  })

  it('is taken over at once when that page goes', async () => {
    const w = world([entryOf({ load: 'open' })])
    w.rows.set('tip', { state: 'open' })
    const free = w.holds('open')
    await pass()
    const p = w.page()
    p.leftovers.check()
    await pass()
    free()
    await pass()
    expect(p.last()).toEqual(NOT_SENT)
    expect(w.server.closes).toHaveLength(1)
  })
})

describe('taking a tip over', () => {
  it('is written before the first question', async () => {
    const w = world([entryOf()])
    const p = w.page()
    let takenThen: unknown
    w.server.during = () => void (takenThen = w.stored()[0]?.taken)
    p.leftovers.check()
    await pass()
    expect(takenThen).toBe(true)
  })

  it('that cannot be written: nothing is closed and nothing called not sent', async () => {
    const w = world([entryOf()])
    w.rows.set('tip', { state: 'open' })
    w.blocked.write = true
    const p = w.page()
    p.leftovers.check()
    await pass(600_000)
    expect(p.said).toEqual([[['tip'], CHECKING]])
    expect(w.server.closes).toEqual([])
    w.blocked.write = false
    await pass(300_000)
    expect(p.last()).toEqual(NOT_SENT)
  })

  it('two pages at once: one of them asks, closes and ends it, once', async () => {
    const w = world([entryOf()])
    w.rows.set('tip', { state: 'open' })
    const [p, q] = [w.page(), w.page()]
    p.leftovers.check()
    q.leftovers.check()
    await pass(1_000)
    expect(w.server.closes).toHaveLength(1)
    expect(w.stored()).toEqual([])
    expect(
      [p, q].filter(({ last }) => last()?.status === 'failed')
    ).toHaveLength(1)
  })

  it('a voucher saved meanwhile is never thrown away', async () => {
    const w = world([entryOf()])
    const p = w.page()
    w.server.during = () =>
      void w.writer.update('tip', { submit: voucher('row') })
    p.leftovers.check()
    await pass()
    expect(p.last()).toEqual(CHECKING)
    expect(w.stored()[0]?.submit).toBeDefined()
  })

  it('without locks in the browser it still asks: no page sends there', async () => {
    const w = world([entryOf()])
    const p = w.page({
      lock: async () => ({ ran: false, reason: 'unsupported' }),
      locksSupported: () => false,
    })
    p.leftovers.check()
    await pass()
    expect(p.last()).toEqual(NOT_SENT)
  })

  it('a lock that only failed is not taken for a free one', async () => {
    const w = world([entryOf()])
    w.rows.set('tip', { state: 'open' })
    const p = w.page({
      lock: async () => ({ ran: false, reason: 'unsupported' }),
    })
    p.leftovers.check()
    await pass()
    expect(p.said).toEqual([[['tip'], CHECKING]])
    expect(w.server.closes).toEqual([])
  })
})

describe('a page that is put away, or whose reader changes, in the middle', () => {
  it.each(['question', 'closing'])(
    'during the %s: nothing is ended, and the lock is free at once',
    async (at) => {
      const w = world([entryOf()])
      w.rows.set('tip', { state: 'open' })
      const p = w.page()
      let answer = () => {}
      const hang = () => new Promise<void>((resolve) => void (answer = resolve))
      w.server.during =
        at === 'question' ? hang : () => void (w.server.during = hang)
      p.leftovers.check()
      await pass()
      expect(w.locks.held.size).toBe(1)
      p.here.bound = false
      p.leftovers.stop()
      await pass()
      expect(w.locks.held.size).toBe(0)
      answer()
      await pass(600_000)
      expect(p.said).toEqual([[['tip'], CHECKING]])
      expect(w.stored()).toHaveLength(1)
    }
  )

  it('shown again while a question is out: that one is given up and a new one ends it', async () => {
    const w = world([entryOf()])
    const p = w.page()
    w.server.during = () => new Promise(() => {})
    p.leftovers.check()
    await pass()
    expect(w.server.asked).toHaveLength(1)
    // A second look alone does not press in.
    p.leftovers.check()
    await pass()
    expect(w.server.asked).toHaveLength(1)
    p.leftovers.check(true)
    await pass()
    expect(w.server.asked).toHaveLength(2)
    expect(p.last()).toEqual(NOT_SENT)
  })
})

describe('several tips', () => {
  it('of one load are asked about in one question; one lost answer keeps only its own', async () => {
    const w = world([
      entryOf({ requestId: 'a' }),
      entryOf({ requestId: 'b' }),
      entryOf({ requestId: 'c', load: 'another' }),
    ])
    w.rows.set('b', { state: 'unknown' })
    const p = w.page()
    p.leftovers.check()
    await pass()
    expect(w.server.asked).toEqual([['a', 'b'], ['c']])
    expect(w.stored().map((entry) => entry.requestId)).toEqual(['b'])
  })

  it('the wait between two questions grows, and never stops', async () => {
    const w = world([entryOf()])
    w.rows.set('tip', { state: 'unknown' })
    const p = w.page()
    p.leftovers.check()
    await pass(360_000)
    const inWindow = w.server.asked.length
    expect(inWindow).toBeGreaterThan(8)
    expect(inWindow).toBeLessThan(20)
    await pass(3_600_000)
    const after = w.server.asked.length - inWindow
    expect(after).toBeGreaterThan(9)
    expect(after).toBeLessThan(18)
  })
})

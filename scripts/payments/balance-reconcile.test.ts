/**
 * The rules of lib/payments/reconcile.ts and the control's phases for a tip
 * not known yet (lib/payments/tip-machine.ts): only the server's answer for
 * the request ends it; Sent only when the receipt is this tip; refused only
 * when confirmed; a press while checking sends nothing.
 */
import { describe, expect, it } from 'vitest'
import { tipAmount } from '../../lib/payments/money'
import { OUTBOX_TTL_MS, type OutboxEntry } from '../../lib/payments/outbox'
import {
  EXPIRED_CONFIRMED,
  MOST_FOLLOWED,
  OUTCOME_LOST,
  SERVER_WINDOW_MS,
  conclude,
  entriesToCheck,
  follow,
  idsToCheck,
  keysOf,
  nextAskIn,
  readBy,
  receiptMatches,
  type AcceptedFacts,
  type RequestAnswer,
} from '../../lib/payments/reconcile'
import { onJob, onTap, tipLabel } from '../../lib/payments/tip-machine'
import type { TipPhase } from '../../lib/payments/types'
import { tipOutcome } from '../../system/money/tipOutcome'

const NOW = 1_800_000_000_000
const entry = (over: Partial<OutboxEntry> = {}): OutboxEntry => ({
  requestId: 'r1',
  userId: 'u',
  articleId: 'a1',
  passage: { text: 'Line', startOffset: 4, endOffset: 8 },
  amountCents: 100,
  estimate: '1',
  createdAt: NOW - 1000,
  meta: { articleTitle: 'Twenty grams', writerName: 'Mara', href: null },
  ...over,
})
const facts = (over: Partial<AcceptedFacts> = {}): AcceptedFacts => ({
  receiptId: 'rc1',
  articleId: 'a1',
  amountCents: 100,
  passage: { startOffset: 4, endOffset: 8 },
  writerName: 'Mara',
  articleTitle: 'Twenty grams',
  ...over,
})
const SIGNED = { signature: 's' } as never
/** One answer, as the server gives a list of them. */
const end = (e: OutboxEntry, a: RequestAnswer | undefined, now: number) =>
  conclude(e, new Map(a ? [[a.requestId, a]] : []), now)

describe('which entries are asked about', () => {
  it('asks about signed, old and listed entries, not a fresh unsigned one', () => {
    const fresh = entry({ requestId: 'fresh' })
    const signed = entry({ requestId: 'signed', submit: SIGNED })
    const old = entry({ requestId: 'old', createdAt: NOW - OUTBOX_TTL_MS - 1 })
    const listed = entry({ requestId: 'listed' })
    expect(
      entriesToCheck(
        [fresh, signed, old, listed],
        new Set(['listed']),
        NOW
      ).map((e) => e.requestId)
    ).toEqual(['signed', 'old', 'listed'])
  })
})

describe('what an answer ends', () => {
  it('Sent, with its receipt, when the receipt is this tip', () => {
    expect(
      end(
        entry(),
        { requestId: 'r1', state: 'accepted', receipt: facts() },
        NOW
      )
    ).toEqual({ requestId: 'r1', job: { status: 'sent', receiptId: 'rc1' } })
  })

  it('"found" with the receipt’s own facts when it differs in amount, article or line', () => {
    for (const other of [
      facts({ amountCents: 200 }),
      facts({ articleId: 'a2' }),
      facts({ passage: null }),
      facts({ passage: { startOffset: 5, endOffset: 8 } }),
    ]) {
      expect(receiptMatches(entry(), other)).toBe(false)
      const ended = end(
        entry(),
        { requestId: 'r1', state: 'accepted', receipt: other },
        NOW
      )
      expect(ended?.job.status).toBe('found')
    }
    const found = end(
      entry(),
      {
        requestId: 'r1',
        state: 'accepted',
        receipt: facts({ amountCents: 200, passage: null }),
      },
      NOW
    )
    expect(found?.job).toEqual({
      status: 'found',
      receipt: {
        amount: tipAmount(200),
        writerName: 'Mara',
        targetLabel: '“Twenty grams”',
      },
    })
  })

  it('an article tip matches only an article receipt', () => {
    expect(
      receiptMatches(entry({ passage: null }), facts({ passage: null }))
    ).toBe(true)
    expect(receiptMatches(entry({ passage: null }), facts())).toBe(false)
  })

  it('distinguishes a closed receipt from a prepare that never left, after all ids resolve', () => {
    const tip = entry({
      originId: 'first',
      submit: { prepareId: 'p1', signature: 'old' } as never,
    })
    const answers = new Map<string, RequestAnswer>([
      ['r1', { requestId: 'r1', state: 'closed', code: 'TAB_NOT_ACCEPTED' }],
      ['first', { requestId: 'first', state: 'closed' }],
    ])
    expect(conclude(tip, answers, NOW)).toBeNull()
    answers.set('prepare:p1', { requestId: 'prepare:p1', state: 'closed' })
    expect(conclude(tip, answers, NOW)?.job).toEqual({
      status: 'failed',
      code: 'TAB_NOT_ACCEPTED',
    })
    answers.set('first', {
      requestId: 'first',
      state: 'accepted',
      receipt: facts(),
    })
    expect(conclude(tip, answers, NOW)?.job).toEqual({
      status: 'sent',
      receiptId: 'rc1',
    })
  })

  it('still ends the exact stale request when an observer may wait for a refresh', () => {
    const stale = {
      requestId: 'r1',
      state: 'closed',
      mayRefresh: true,
    } as const
    const closed = {
      requestId: 'r1',
      job: { status: 'failed', code: EXPIRED_CONFIRMED },
    }
    expect(end(entry(), stale, NOW)).toEqual(closed)
    const signed = entry({
      submit: { prepareId: 'p1', signature: 's' } as never,
    })
    const answers = new Map<string, RequestAnswer>([['r1', stale]])
    expect(conclude(signed, answers, NOW)).toBeNull()
    answers.set('prepare:p1', { ...stale, requestId: 'prepare:p1' })
    expect(conclude(signed, answers, NOW)).toEqual(closed)
  })

  it('a confirmed refusal only on "closed", or with nothing prepared after the server window', () => {
    expect(
      end(entry(), { requestId: 'r1', state: 'closed' }, NOW)?.job
    ).toEqual({
      status: 'failed',
      code: EXPIRED_CONFIRMED,
    })
    expect(tipOutcome(EXPIRED_CONFIRMED)).toBe('refused')
    // Nothing prepared yet: a prepare may still be on its way.
    expect(end(entry(), { requestId: 'r1', state: 'none' }, NOW)).toBeNull()
    const late = entry({ createdAt: NOW - SERVER_WINDOW_MS - 1 })
    expect(end(late, { requestId: 'r1', state: 'none' }, NOW)?.job).toEqual({
      status: 'failed',
      code: EXPIRED_CONFIRMED,
    })
  })

  it('keeps the entry on "open", "unknown", no answer or another id’s answer', () => {
    expect(end(entry(), { requestId: 'r1', state: 'open' }, NOW)).toBeNull()
    expect(end(entry(), { requestId: 'r1', state: 'unknown' }, NOW)).toBeNull()
    expect(end(entry(), undefined, NOW)).toBeNull()
    expect(end(entry(), { requestId: 'r2', state: 'closed' }, NOW)).toBeNull()
    // A receipt with no amount cannot be named: still not known.
    expect(
      end(
        entry(),
        {
          requestId: 'r1',
          state: 'accepted',
          receipt: facts({ amountCents: null, articleId: 'a2' }),
        },
        NOW
      )
    ).toBeNull()
  })
})

describe('the control while a tip is not known', () => {
  const sending: TipPhase = {
    phase: 'sending',
    requestId: 'r1',
    amount: tipAmount(100),
  }
  const ready = { online: true, available: tipAmount(1000), unavailable: null }

  it('moves sending to checking on a lost answer or a code that is not a refusal', () => {
    for (const job of [
      { status: 'checking' as const },
      { status: 'failed' as const, code: 'UNCONFIRMED' },
      { status: 'failed' as const, code: 'TAB_DUPLICATE_REFERENCE' },
      { status: 'failed' as const, code: 'ERROR' },
      { status: 'failed' as const, code: 'SOMETHING_NEW' },
    ])
      expect(onJob(sending, job)).toEqual({
        phase: 'checking',
        requestId: 'r1',
        amount: tipAmount(100),
      })
  })

  it('takes no press while checking: nothing new is sent', () => {
    const checking = onJob(sending, { status: 'checking' })
    expect(onTap(checking, 100, ready, 'r2')).toEqual({
      send: false,
      phase: checking,
    })
    expect(tipLabel(checking, tipAmount(100), false)).toBe(
      'Checking your tip $1'
    )
    // A resend of the same request keeps it checking.
    expect(onJob(checking, { status: 'sending' })).toBe(checking)
  })

  it('ends checking by its request: sent, found, or a confirmed refusal', () => {
    const checking = onJob(sending, { status: 'checking' })
    expect(onJob(checking, { status: 'sent', receiptId: 'rc1' })).toEqual({
      phase: 'sent',
      requestId: 'r1',
      amount: tipAmount(100),
    })
    const receipt = {
      amount: tipAmount(200),
      writerName: 'Mara',
      targetLabel: null,
    }
    expect(onJob(checking, { status: 'found', receipt })).toEqual({
      phase: 'found',
      receipt,
    })
    expect(
      onJob(checking, { status: 'failed', code: EXPIRED_CONFIRMED })
    ).toEqual({
      phase: 'failed',
      code: EXPIRED_CONFIRMED,
      amount: tipAmount(100),
      requestId: 'r1',
    })
    // A later not-known code does not end it.
    expect(onJob(checking, { status: 'failed', code: 'ERROR' })).toBe(checking)
  })

  it('after "found" a press is a new tip, with the usual button', () => {
    const found: TipPhase = {
      phase: 'found',
      receipt: {
        amount: tipAmount(200),
        writerName: 'Mara',
        targetLabel: null,
      },
    }
    expect(onTap(found, 100, ready, 'r3').send).toBe(true)
    expect(tipLabel(found, tipAmount(100), true)).toBe('Tip this line $1')
  })
})

describe('a signed tip, and a tip renamed by a fresh prepare', () => {
  const late = NOW - SERVER_WINDOW_MS - 1
  it.each([false, true])(
    'the device was a day slow at the press, with a saved voucher %s',
    (saved) => {
      const signBase = {
        keyId: 0,
        writer: 'writer',
        cumulative: '1',
        expiresAt: NOW + 300_000,
      }
      const slow = entry({
        createdAt: NOW - 86_400_000,
        signBase,
        ...(saved
          ? { submit: { prepareId: 'p1', signature: 's' } as never }
          : {}),
      })
      const check = (checkedAt: number) =>
        conclude(
          slow,
          new Map<string, RequestAnswer>([
            ['r1', { requestId: 'r1', state: 'none', checkedAt }],
            [
              'prepare:p1',
              { requestId: 'prepare:p1', state: 'none', checkedAt },
            ],
          ]),
          NOW + 86_400_000
        )
      expect(check(NOW)).toBeNull()
      expect(check(signBase.expiresAt + 60_000)).toBeNull()
      expect(check(signBase.expiresAt + 60_001)?.job).toEqual({
        status: 'failed',
        code: EXPIRED_CONFIRMED,
      })
    }
  )

  it('old signing evidence without server expiry cannot time out on absence alone', () => {
    const old = entry({
      createdAt: late,
      signBase: { keyId: 0, writer: 'writer', cumulative: '1' },
    })
    expect(
      end(old, { requestId: 'r1', state: 'none', checkedAt: NOW }, NOW)
    ).toBeNull()
    expect(end(old, { requestId: 'r1', state: 'closed' }, NOW)?.job).toEqual({
      status: 'failed',
      code: EXPIRED_CONFIRMED,
    })
  })

  it('checks a fresh signing base immediately and ends a missing prepare only after the server window', () => {
    const signBase = {
      keyId: 0,
      writer: 'writer',
      cumulative: '1',
      expiresAt: NOW + 300_000,
    }
    const fresh = entry({ signBase, createdAt: NOW })
    expect(idsToCheck([fresh], new Set(), NOW)).toEqual(['r1'])
    const missing = { requestId: 'r1', state: 'none' } as const
    const forward = NOW + 86_400_000
    expect(end(fresh, missing, forward)).toBeNull()
    expect(
      end(fresh, { ...missing, checkedAt: NOW + SERVER_WINDOW_MS }, forward)
    ).toBeNull()
    expect(
      end(fresh, { ...missing, checkedAt: NOW + SERVER_WINDOW_MS + 1 }, NOW)
        ?.job
    ).toEqual({ status: 'failed', code: EXPIRED_CONFIRMED })
    expect(
      end(fresh, { requestId: 'r1', state: 'unknown' }, forward)
    ).toBeNull()
  })

  it('a saved voucher needs dated absence of its own prepare as well as every request', () => {
    const signed = entry({
      createdAt: NOW + 86_400_000,
      signBase: {
        keyId: 0,
        writer: 'writer',
        cumulative: '1',
        expiresAt: NOW - 60_001,
      },
      submit: { prepareId: 'p1', signature: 's' } as never,
    })
    const answers = new Map<string, RequestAnswer>([
      ['r1', { requestId: 'r1', state: 'none', checkedAt: NOW }],
      [
        'prepare:p1',
        { requestId: 'prepare:p1', state: 'none', checkedAt: NOW },
      ],
    ])
    expect(conclude(signed, answers, NOW)?.job).toEqual({
      status: 'failed',
      code: EXPIRED_CONFIRMED,
    })
    answers.set('r1', { requestId: 'r1', state: 'open' })
    expect(conclude(signed, answers, NOW)).toBeNull()
  })

  it('a signed voucher without a prepare id stays unknown, however old', () => {
    expect(
      end(
        entry({ submit: SIGNED, createdAt: late }),
        { requestId: 'r1', state: 'none' },
        NOW
      )
    ).toBeNull()
  })

  it('a signed tip is refused only when the row its voucher names proves it too', () => {
    const signed = entry({
      submit: { prepareId: 'p1', signature: 's' } as never,
      createdAt: late,
    })
    const none: RequestAnswer = { requestId: 'r1', state: 'none' }
    expect(
      conclude(
        signed,
        new Map<string, RequestAnswer>([
          ['r1', none],
          ['prepare:p1', { requestId: 'prepare:p1', state: 'none' }],
        ]),
        NOW + 86400000
      )
    ).toBeNull()
    expect(conclude(signed, new Map([['r1', none]]), NOW)).toBeNull()
    expect(
      conclude(
        signed,
        new Map<string, RequestAnswer>([
          ['r1', none],
          ['prepare:p1', { requestId: 'prepare:p1', state: 'open' }],
        ]),
        NOW
      )
    ).toBeNull()
    expect(
      conclude(
        signed,
        new Map<string, RequestAnswer>([
          ['r1', none],
          ['prepare:p1', { requestId: 'prepare:p1', state: 'closed' }],
        ]),
        NOW
      )?.job
    ).toEqual({ status: 'failed', code: EXPIRED_CONFIRMED })
  })

  it('asks about the first id of a renamed tip too, and once', () => {
    const renamed = entry({
      requestId: 'fresh-1',
      originId: 'pressed-1',
      submit: SIGNED,
    })
    expect(idsToCheck([renamed, renamed], new Set(), NOW)).toEqual([
      'pressed-1',
      'fresh-1',
    ])
    // Listed as accepted under its first id: asked about even unsigned.
    const unsigned = entry({ requestId: 'fresh-2', originId: 'pressed-2' })
    expect(idsToCheck([unsigned], new Set(['pressed-2']), NOW)).toEqual([
      'pressed-2',
      'fresh-2',
    ])
  })

  it('ends as Sent when the server accepted the voucher under the first id', () => {
    const renamed = entry({
      requestId: 'fresh-1',
      originId: 'pressed-1',
      submit: SIGNED,
      createdAt: late,
    })
    const answers = new Map<string, RequestAnswer>([
      [
        'pressed-1',
        { requestId: 'pressed-1', state: 'accepted', receipt: facts() },
      ],
      ['fresh-1', { requestId: 'fresh-1', state: 'none' }],
    ])
    expect(conclude(renamed, answers, NOW)).toEqual({
      requestId: 'fresh-1',
      job: { status: 'sent', receiptId: 'rc1' },
    })
  })

  it('keeps the retired id closed and requires the refreshed id’s own answer', () => {
    const renamed = entry({
      requestId: 'fresh-1',
      originId: 'pressed-1',
      submit: SIGNED,
      createdAt: late,
    })
    const retired = {
      requestId: 'pressed-1',
      state: 'closed' as const,
      replacedByRequestId: 'fresh-1',
    }
    const answers = new Map<string, RequestAnswer>([['pressed-1', retired]])
    expect(conclude(renamed, answers, NOW)).toBeNull()
    answers.set('fresh-1', { requestId: 'fresh-1', state: 'open' })
    expect(conclude(renamed, answers, NOW)).toBeNull()
    answers.set('fresh-1', {
      requestId: 'fresh-1',
      state: 'accepted',
      receipt: facts(),
    })
    expect(conclude(renamed, answers, NOW)).toMatchObject({
      requestId: 'fresh-1',
      job: { status: 'sent', receiptId: 'rc1' },
    })
  })

  it('is refused only with proof for every id it has had', () => {
    const renamed = entry({
      requestId: 'fresh-1',
      originId: 'pressed-1',
      createdAt: late,
    })
    const closed = (id: string): RequestAnswer => ({
      requestId: id,
      state: 'closed',
    })
    expect(
      conclude(renamed, new Map([['fresh-1', closed('fresh-1')]]), NOW)
    ).toBeNull()
    expect(
      conclude(
        renamed,
        new Map([
          ['fresh-1', closed('fresh-1')],
          [
            'pressed-1',
            { requestId: 'pressed-1', state: 'open' } as RequestAnswer,
          ],
        ]),
        NOW
      )
    ).toBeNull()
    expect(
      conclude(
        renamed,
        new Map([
          ['fresh-1', closed('fresh-1')],
          ['pressed-1', closed('pressed-1')],
        ]),
        NOW
      )?.job
    ).toEqual({ status: 'failed', code: EXPIRED_CONFIRMED })
  })

  it('matches the line by both ends', () => {
    expect(
      receiptMatches(
        entry(),
        facts({ passage: { startOffset: 4, endOffset: 9 } })
      )
    ).toBe(false)
  })
})

type Said = Omit<RequestAnswer, 'requestId'>
const said = (all: Record<string, object>) =>
  new Map(
    Object.entries(all).map(([requestId, answer]) => [
      requestId,
      { requestId, ...(answer as Said) } as RequestAnswer,
    ])
  )
const CLOSED = { state: 'closed' }
const HERE = { state: 'accepted', receipt: facts() }
const NOT_HERE = { state: 'unknown', why: 'not-here' }
const NOT_YET = { state: 'unknown', why: 'not-yet' }
const by = (id: string) => ({ ...CLOSED, replacedByRequestId: id })
const SENT = { status: 'sent', receiptId: 'rc1' }
const REFUSED = { status: 'failed', code: EXPIRED_CONFIRMED }
const LOST = { status: 'failed', code: OUTCOME_LOST }
/** What these answers end for a tip that is asked about late. */
const job = (
  all: Record<string, object>,
  over: Partial<OutboxEntry> = {},
  canRefuse = true
) =>
  conclude(entry(over), said(all), NOW + SERVER_WINDOW_MS, [], canRefuse)
    ?.job ?? null

describe('a tip that goes on with an earlier one', () => {
  const over = { replacesRequestId: 'before' }

  it('is asked about under that id too, once', () => {
    expect(keysOf(entry(over))).toEqual(['r1', 'before'])
    expect(
      keysOf(
        entry({ originId: 'before', pastIds: ['mid'], ...over, submit: SIGNED })
      )
    ).toEqual(['before', 'mid', 'r1'])
  })

  it.each([
    ['accepted under it, with nothing under its own', HERE, SENT],
    ['closed under both', CLOSED, REFUSED],
    ['still open under it', { state: 'open' }, null],
    ['not known under it', { state: 'unknown' }, null],
  ])('%s', (_, before, ended) => {
    expect(job({ r1: { state: 'none' }, before }, over)).toEqual(ended)
  })

  it('says nothing while the server leaves that id out', () => {
    expect(job({ r1: CLOSED }, over)).toBeNull()
  })
})

describe('an id whose prepare was made again under another one', () => {
  it.each([
    ['no answer for the next one: nothing is said', {}, null],
    ['the next one is open: nothing is said', { b: { state: 'open' } }, null],
    ['the next one was accepted: this tip was sent', { b: HERE }, SENT],
    ['the next one is closed: not sent', { b: CLOSED }, REFUSED],
    ['the last one is open', { b: by('c'), c: { state: 'open' } }, null],
    ['the last one was accepted', { b: by('c'), c: HERE }, SENT],
    ['the last one is closed', { b: by('c'), c: CLOSED }, REFUSED],
    ['two that name each other end the search', { b: by('r1') }, REFUSED],
  ])('%s', (_, more, ended) => {
    expect(job({ r1: by('b'), ...more })).toEqual(ended)
  })

  /** A server that knows a chain of `n` ids after the first one. */
  const chain = (n: number) => {
    const asked: string[][] = []
    const answer = (i: number) =>
      [`i${i}`, i < n ? by(`i${i + 1}`) : CLOSED] as const
    const ask = async (ids: string[]) => {
      asked.push(ids)
      return said(
        Object.fromEntries(ids.map((id) => answer(Number(id.slice(1)))))
      )
    }
    const first = said({ r1: by('i1'), other: { state: 'open' } })
    return { asked, all: () => follow(first, ask) }
  }

  it.each([
    [1, REFUSED],
    [MOST_FOLLOWED, REFUSED],
    [MOST_FOLLOWED + 1, null],
  ])('%i in a row, asked one after the other', async (n, ended) => {
    const { asked, all } = chain(n)
    const answers = await all()
    expect(asked).toHaveLength(Math.min(n, MOST_FOLLOWED))
    expect(asked[0]).toEqual(['i1'])
    expect(
      conclude(entry(), answers, NOW + SERVER_WINDOW_MS)?.job ?? null
    ).toEqual(ended)
  })

  it('a question that is lost, or left out, proves nothing, and is asked once', async () => {
    const first = said({ r1: by('b') })
    for (const heard of [null, said({})]) {
      let asked = 0
      const answers = await follow(first, async () => (asked++, heard))
      expect(asked).toBe(1)
      expect(conclude(entry(), answers, NOW + SERVER_WINDOW_MS)).toBeNull()
    }
  })
})

describe('data that was put back to a copy', () => {
  it.each([
    ['not here', { r1: NOT_HERE }, LOST],
    ['not here under one of its ids', { r1: CLOSED, x: NOT_HERE }, LOST],
    ['nothing under its own id', { r1: { state: 'none' }, x: NOT_HERE }, LOST],
    ['a row of nobody known', { r1: { state: 'unknown' }, x: NOT_HERE }, LOST],
    ['accepted under the other id', { r1: HERE, x: NOT_HERE }, SENT],
    [
      'still open under the other',
      { r1: { state: 'open' }, x: NOT_HERE },
      null,
    ],
    ['not asked about the other', { x: NOT_HERE }, null],
    ['tips are held back', { r1: NOT_YET }, null],
    ['held back at the second question', { r1: NOT_YET, x: NOT_HERE }, null],
  ])('%s', (_, answers, ended) => {
    const over = 'x' in answers ? { replacesRequestId: 'x' } : {}
    expect(job(answers, over)).toEqual(ended)
    // Also for a signed one, and where not every id is known here.
    const signed = { submit: SIGNED, ...over }
    expect(job(answers, signed)).toEqual(ended)
    expect(job(answers, over, false)).toEqual(ended)
  })

  /** A press of `age` ago on each clock, made before its page knew a number. */
  const pressed = (wall: number, steady: number | null) =>
    entry({
      requestId: 'none-p',
      press: {
        ...{ id: 'p', seen: null, waited: false, names: [] },
        madeAt: { steady: null, wall: NOW },
        down: {
          steady: steady === null ? null : 50_000 - steady,
          wall: NOW - wall,
        },
      },
    })
  const clocks = { wall: NOW, steady: 50_000 }
  const agoIs = (restoredAgoMs: number) => ({ ...NOT_HERE, restoredAgoMs })
  const read = (e: OutboxEntry, answers: object, ownLoad = true) =>
    readBy(e, said(answers as never), clocks, ownLoad).get('none-p')?.state

  it.each([
    ['after it, by both clocks', 999, 999, 'none'],
    ['in the same moment', 1_000, 1_000, 'unknown'],
    ['before it by the page’s clock', 999, 1_000, 'unknown'],
    ['before it by the wall clock', 1_000, 999, 'unknown'],
    ['ahead of the page’s clock', 1, -1, 'unknown'],
    ['after it, by the only clock it has', 999, null, 'none'],
    ['before it, by the only clock it has', 1_000, null, 'unknown'],
  ])(
    'a press that went down %s: %s and %s ms ago',
    (_, wall, steady, state) => {
      const answers = { 'none-p': agoIs(1_000) }
      expect(read(pressed(wall, steady), answers)).toBe(state)
    }
  )

  it('a press of another load has the wall clock only', () => {
    const answers = { 'none-p': agoIs(1_000) }
    expect(read(pressed(999, 5_000), answers, false)).toBe('none')
    expect(read(pressed(1_000, 1), answers, false)).toBe('unknown')
  })

  it('ends a press of after it like any id with nothing under it: not sent, and only past the window', () => {
    const e = pressed(999, 999)
    const answers = readBy(e, said({ 'none-p': agoIs(1_000) }), clocks, true)
    expect(conclude(e, answers, e.createdAt + SERVER_WINDOW_MS)).toBeNull()
    expect(
      conclude(e, answers, e.createdAt + SERVER_WINDOW_MS + 1)?.job
    ).toEqual(REFUSED)
    // A signed one had a row: that this is gone proves nothing.
    const signed = { ...e, submit: { prepareId: 'row' } as never }
    expect(
      conclude(signed, answers, e.createdAt + SERVER_WINDOW_MS + 1)
    ).toBeNull()
  })

  it('says nothing for the id of another press, for "not yet", or with no time', () => {
    const e = pressed(1, 1)
    const other = said({ 'none-q': agoIs(1_000) })
    expect(readBy(e, other, clocks, true)).toBe(other)
    expect(read(e, { 'none-p': { ...agoIs(1_000), why: 'not-yet' } })).toBe(
      'unknown'
    )
    expect(read(e, { 'none-p': NOT_HERE })).toBe('unknown')
    expect(readBy(entry(), other, clocks, true)).toBe(other)
  })
})

describe('how soon the next question goes', () => {
  it('right after a window ends, never later', () => {
    const now = 1_800_000_000_000
    // A tip whose window ends in 5 s, after a wait of 20 s.
    const tip = { createdAt: now - SERVER_WINDOW_MS + 5_000 }
    expect(nextAskIn([tip], now, 20_000)).toBe(6_000)
    // Inside the window: at most 30 s.
    expect(nextAskIn([{ createdAt: now }], now, 60_000)).toBe(30_000)
    // After every window: up to 5 minutes.
    expect(
      nextAskIn([{ createdAt: now - SERVER_WINDOW_MS - 1 }], now, 400_000)
    ).toBe(300_000)
  })
})

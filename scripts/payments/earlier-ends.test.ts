/**
 * How the end of a tip from an earlier page load is told: once, in one place
 * (`lib/payments/earlierEnds.ts`).
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  earlierEnds,
  earlierOutcome,
  type EarlierEnd,
} from '../../lib/payments/earlierEnds'
import type { OutboxEntry } from '../../lib/payments/outbox'
import type { JobStatus } from '../../lib/payments/tip-machine'

const PAIR = 'reader|session'
const entry = (requestId: string, articleId = 'article'): OutboxEntry => ({
  requestId,
  userId: 'reader',
  articleId,
  passage: null,
  amountCents: 100,
  estimate: '0',
  createdAt: 1,
  meta: { articleTitle: 'A', writerName: 'W', href: null },
})
const end = (
  requestId: string,
  over: Partial<EarlierEnd> = {}
): EarlierEnd => ({
  pair: PAIR,
  ids: [requestId, `${requestId}-first`],
  entry: entry(requestId),
  outcome: 'not-sent',
  ...over,
})
const inBalance = () =>
  earlierEnds.inBalance(PAIR).map(({ entry: { requestId } }) => requestId)
const inBar = (bar: object, article = 'article', pair: string | null = PAIR) =>
  earlierEnds.forBar(pair, article, bar)?.entry.requestId ?? null

afterEach(() => earlierEnds.keepOnly(null))

describe('what a report means for a tip of an earlier load', () => {
  it('"not sent" only for a refusal the server confirmed', () => {
    expect(
      [
        { status: 'sent' as const },
        { status: 'failed' as const, code: 'EXPIRED_CONFIRMED' },
        { status: 'failed' as const, code: 'TAB_NOT_ACCEPTED' },
        { status: 'failed' as const, code: 'OUTCOME_LOST' },
        { status: 'failed' as const, code: null },
        { status: 'checking' as const },
        { status: 'sending' as const },
      ].map((job) => earlierOutcome(job as JobStatus))
    ).toEqual([
      'sent',
      'not-sent',
      'not-completed',
      'lost',
      'not-completed',
      null,
      null,
    ])
  })
})

describe('where an end is told', () => {
  it('in the bar of its article, by the first bar that shows it', () => {
    const [bar, other] = [{}, {}]
    earlierEnds.add(end('one'), false)
    expect(inBar(bar, 'another article')).toBeNull()
    expect(inBar(bar, 'article', 'someone|else')).toBeNull()
    expect(inBar(bar, 'article', null)).toBeNull()
    expect(inBar(bar)).toBe('one')
    earlierEnds.inBar('one-first', bar)
    expect(inBar(bar)).toBe('one')
    expect(inBar(other)).toBeNull()
    // Balance opened over the article says it no second time.
    earlierEnds.takeForBalance()
    expect(inBalance()).toEqual([])
    earlierEnds.told('one')
    expect(inBar(bar)).toBeNull()
  })

  it('in Balance when no bar has told it, and nowhere once the reader left', () => {
    earlierEnds.add(end('one'), false)
    earlierEnds.takeForBalance()
    expect(inBalance()).toEqual(['one'])
    expect(earlierEnds.inBalance('someone|else')).toEqual([])
    expect(inBar({})).toBeNull()
    earlierEnds.leftBalance()
    expect(inBalance()).toEqual([])
    expect(inBar({})).toBeNull()
  })

  it('in Balance at once while it is open, also over the article', () => {
    earlierEnds.add(end('one'), true)
    expect(inBalance()).toEqual(['one'])
    expect(inBar({})).toBeNull()
  })

  it.each(['sent', 'not-completed'] as const)(
    '"%s" has no row of its own in Balance, and is not told later either',
    (outcome) => {
      earlierEnds.add(end('open', { outcome }), true)
      earlierEnds.add(end('one', { outcome }), false)
      earlierEnds.takeForBalance()
      expect(inBalance()).toEqual([])
      expect(inBar({})).toBeNull()
    }
  )

  it.each(['lost', 'stopped'] as const)(
    'one that ended as "%s" has a row in Balance, with its outcome',
    (outcome) => {
      earlierEnds.add(end('open', { outcome }), true)
      earlierEnds.add(end('one', { outcome }), false)
      earlierEnds.takeForBalance()
      expect(
        earlierEnds
          .inBalance(PAIR)
          .map(({ entry: { requestId }, outcome }) => [requestId, outcome])
          .sort()
      ).toEqual([
        ['one', outcome],
        ['open', outcome],
      ])
      expect(inBar({})).toBeNull()
    }
  )

  it('once for each tip, under any of its ids', () => {
    earlierEnds.add(end('one'), false)
    earlierEnds.add(end('one'), false)
    earlierEnds.add(
      end('renamed', { ids: ['renamed', 'one-first'], outcome: 'sent' }),
      false
    )
    earlierEnds.told('one')
    expect(inBar({})).toBeNull()
  })

  it('the newest first when there are several', () => {
    const bar = {}
    earlierEnds.add(end('one'), false)
    earlierEnds.add(end('two'), false)
    expect(inBar(bar)).toBe('two')
    earlierEnds.told('two')
    expect(inBar(bar)).toBe('one')
  })

  it('never to another reader or another session', () => {
    earlierEnds.add(end('one'), false)
    earlierEnds.add(end('two'), true)
    earlierEnds.keepOnly('reader|another session')
    expect(inBar({})).toBeNull()
    expect(inBalance()).toEqual([])
  })
})

it('says nothing when nothing changed, and keeps the ids it knows', () => {
  const heard = vi.fn()
  const stop = earlierEnds.subscribe(heard)
  earlierEnds.takeForBalance()
  earlierEnds.leftBalance()
  earlierEnds.told('nobody')
  expect(heard).not.toHaveBeenCalled()
  earlierEnds.add(end('three'), false)
  expect(heard).toHaveBeenCalledTimes(1)
  stop()
  earlierEnds.keepOnly(null)
  expect(heard).toHaveBeenCalledTimes(1)
  expect(['three', 'three-first', 'four'].map(earlierEnds.knows)).toEqual([
    true,
    true,
    false,
  ])
})

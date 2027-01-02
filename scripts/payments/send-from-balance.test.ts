// @vitest-environment happy-dom
/**
 * "Send" on a tip that waits in Balance for its reader. Each press ends in one
 * of two ways: the engine takes it and writes the tip to be sent, or the store
 * says for this tip that nothing was sent (`missedSends`), until the next
 * press. The store and the outbox alone here; the engine's half is in
 * `reader-away-and-back.test.ts` and `send-waits-for-lock.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { rowWords } from '../../components/pocket/copy'
import {
  PRESS_SENT_NOTHING,
  refusalWords,
} from '../../components/read/refusalWords'
import { balanceStop } from '../../lib/payments/balanceStop'
import { fromBalanceOutcome } from '../../lib/payments/fromBalance'
import { convertedMoney, money } from '../../lib/payments/money'
import { pageOutbox, type OutboxEntry } from '../../lib/payments/outbox'
import { pageLoad } from '../../lib/payments/pageLoad'
import { reserveTip } from '../../lib/payments/reservedTips'
import { TAP_WAIT_MS, paymentsStore } from '../../lib/payments/store'
import { paymentsActions } from '../../lib/payments/storeActions'
import type { JobStatus } from '../../lib/payments/tip-machine'
import type { BalanceView } from '../../lib/payments/types'
import { notSentItemOf } from '../../lib/payments/views'
import { TIP_OUTCOMES } from '../../system/money/tipOutcome'
import { A, A_AGAIN, B, tokenNames, writeToken } from './sessionToken'

const keeps = (over: Partial<OutboxEntry> = {}) => {
  const entry: OutboxEntry = {
    requestId: 'kept',
    load: pageLoad.mark(),
    userId: 'user-a',
    pressedFor: A,
    articleId: 'article',
    passage: null,
    amountCents: 100,
    estimate: '1',
    createdAt: Date.now(),
    waiting: true,
    meta: { articleTitle: 'T', writerName: 'W', href: null },
    ...over,
  }
  pageOutbox().put(entry, true)
  return entry
}
const waits = () =>
  paymentsStore.get().waitingSends.map(({ requestId }) => requestId)
const missed = () => paymentsStore.get().missedSends
/** The engine of this session looks for presses. */
const taken = (pair: string | null = A) =>
  paymentsActions.takeWaiting(pair).map(({ requestId }) => requestId)
const NOTHING_SENT = { kept: true }

beforeEach(() => {
  vi.useFakeTimers()
  localStorage.clear()
  tokenNames(A)
  paymentsStore.setAuth('signed-in')
  paymentsActions.claim(A)
})
afterEach(() => {
  pageLoad.renew()
  paymentsStore.setAuth('signed-out')
  tokenNames(null)
  vi.useRealTimers()
})

describe('a press on "Send"', () => {
  it('is taken once, and says nothing', () => {
    keeps()
    paymentsActions.sendWaiting('kept')
    expect(taken()).toEqual(['kept'])
    expect(taken()).toEqual([])
    vi.advanceTimersByTime(60_000)
    expect(missed()).toEqual({})
  })

  it('waits three seconds for the engine; one that comes later sends nothing, and it is said', () => {
    keeps()
    paymentsActions.sendWaiting('kept')
    vi.advanceTimersByTime(TAP_WAIT_MS - 1)
    expect([waits(), missed()]).toEqual([['kept'], {}])
    vi.advanceTimersByTime(1)
    expect([waits(), missed()]).toEqual([[], NOTHING_SENT])
    expect(taken()).toEqual([])
    expect(missed()).toEqual(NOTHING_SENT)
  })

  it.each([
    [
      'the wall clock',
      () => vi.setSystemTime(Date.now() + TAP_WAIT_MS + 1),
      [],
    ],
    [
      'the clock of the page, and the wall clock was set back',
      () => {
        const steady = performance.now() + TAP_WAIT_MS + 1
        vi.setSystemTime(Date.now() - 60_000)
        vi.spyOn(performance, 'now').mockReturnValue(steady)
      },
      [],
    ],
    [
      'neither: exactly three seconds',
      () => vi.setSystemTime(Date.now() + TAP_WAIT_MS),
      ['kept'],
    ],
  ])(
    'a timer that runs late takes no old press: past the limit by %s',
    (_clock, passes, sends) => {
      keeps()
      paymentsActions.sendWaiting('kept')
      passes()
      expect(taken()).toEqual(sends)
      expect(missed()).toEqual(sends.length ? {} : NOTHING_SENT)
      vi.restoreAllMocks()
    }
  )

  it('counts its limit from the press, and its age from the finger', () => {
    keeps()
    const down = { steady: 5, wall: Date.now() - 4_000 }
    paymentsActions.sendWaiting('kept', down)
    expect(paymentsActions.takeWaiting(A)).toEqual([
      { requestId: 'kept', pair: A, down },
    ])
  })

  it('without the time of the finger is as old as its call', () => {
    keeps()
    const at = { steady: performance.now(), wall: Date.now() }
    paymentsActions.sendWaiting('kept')
    vi.advanceTimersByTime(1_000)
    expect(paymentsActions.takeWaiting(A)).toMatchObject([{ down: at }])
  })

  it('the next one takes the words off at once, and has three seconds of its own', () => {
    keeps()
    paymentsActions.sendWaiting('kept')
    vi.advanceTimersByTime(TAP_WAIT_MS)
    paymentsActions.sendWaiting('kept')
    expect([waits(), missed()]).toEqual([['kept'], {}])
    vi.advanceTimersByTime(TAP_WAIT_MS - 1)
    expect(taken()).toEqual(['kept'])
    vi.advanceTimersByTime(60_000)
    expect(missed()).toEqual({})
  })

  it('a second one while the first one waits is the same press, with one limit', () => {
    keeps()
    paymentsActions.sendWaiting('kept')
    vi.advanceTimersByTime(2_000)
    paymentsActions.sendWaiting('kept')
    expect(waits()).toEqual(['kept'])
    vi.advanceTimersByTime(TAP_WAIT_MS - 2_000)
    expect([waits(), missed()]).toEqual([[], NOTHING_SENT])
  })

  it('a second one while the taken one waits for its lock is the same press', () => {
    const entry = keeps()
    paymentsActions.sendWaiting('kept')
    expect(taken()).toEqual(['kept'])
    const over = reserveTip(entry)
    paymentsActions.sendWaiting('kept')
    expect(waits()).toEqual([])
    vi.advanceTimersByTime(60_000)
    expect(missed()).toEqual({})
    over()
    paymentsActions.sendWaiting('kept')
    expect(waits()).toEqual(['kept'])
  })

  it('each tip has its own', () => {
    keeps()
    keeps({ requestId: 'other' })
    paymentsActions.sendWaiting('kept')
    vi.advanceTimersByTime(2_000)
    paymentsActions.sendWaiting('other')
    vi.advanceTimersByTime(1_000)
    expect([waits(), missed()]).toEqual([['other'], NOTHING_SENT])
    expect(taken()).toEqual(['other'])
    expect(missed()).toEqual(NOTHING_SENT)
    // Both sent nothing: a press on one takes off its own words alone.
    paymentsActions.sendWaiting('other')
    vi.advanceTimersByTime(TAP_WAIT_MS)
    expect(missed()).toEqual({ kept: true, other: true })
    paymentsActions.sendWaiting('other')
    expect(missed()).toEqual(NOTHING_SENT)
  })
})

describe('a press that cannot be taken', () => {
  it('the balance takes no tips: said at once', () => {
    keeps()
    paymentsActions.sendWaiting('kept')
    expect(taken(null)).toEqual([])
    expect([waits(), missed()]).toEqual([[], NOTHING_SENT])
  })

  it('made in the last session of its reader: the engine of the new one sends nothing, and it is said', () => {
    keeps()
    paymentsActions.sendWaiting('kept')
    tokenNames(A_AGAIN)
    paymentsActions.claim(A_AGAIN)
    expect(taken(A_AGAIN)).toEqual([])
    expect(missed()).toEqual(NOTHING_SENT)
  })

  it('the token names another session, and no event said so', () => {
    keeps()
    paymentsActions.sendWaiting('kept')
    writeToken(A_AGAIN)
    expect(taken(A)).toEqual([])
    expect([waits(), missed()]).toEqual([[], NOTHING_SENT])
  })

  it.each([
    ['the page looks at its session', () => paymentsStore.setAuth('loading')],
    ['the money code fails', () => paymentsStore.fail()],
    ['its reader signs in again', () => tokenNames(A_AGAIN)],
  ])(
    'the page clears what it holds of its reader: %s. The words stay for them',
    (_why, clears) => {
      keeps()
      paymentsActions.sendWaiting('kept')
      clears()
      expect([waits(), missed()]).toEqual([[], NOTHING_SENT])
      paymentsStore.setAuth('loading')
      paymentsStore.setAuth('signed-in')
      paymentsActions.claim(paymentsStore.get().session!)
      vi.advanceTimersByTime(60_000)
      expect(missed()).toEqual(NOTHING_SENT)
    }
  )
})

describe('a press in a new session that the engine does not answer for yet', () => {
  const pressed = () => {
    keeps()
    tokenNames(A_AGAIN)
    paymentsActions.sendWaiting('kept')
  }

  it('the engine of the last session neither takes nor ends it, and a claim of its own session keeps it', () => {
    pressed()
    let changes = 0
    const stop = paymentsStore.subscribe(() => changes++)
    expect(taken(A)).toEqual([])
    stop()
    // An answer that changed the store would be asked for again, for ever.
    expect(changes).toBe(0)
    expect([waits(), missed()]).toEqual([['kept'], {}])
    const before = paymentsStore.get().waitingSends
    paymentsActions.claim(A_AGAIN)
    expect([waits(), missed()]).toEqual([['kept'], {}])
    // The engine looks at a list that has changed.
    expect(paymentsStore.get().waitingSends).not.toBe(before)
    expect(taken(A_AGAIN)).toEqual(['kept'])
    vi.advanceTimersByTime(60_000)
    expect(missed()).toEqual({})
  })

  it.each([
    ['one millisecond before its limit', TAP_WAIT_MS - 1, ['kept']],
    ['at its limit', TAP_WAIT_MS, []],
  ])('claimed %s', (_when, ms, sends) => {
    pressed()
    vi.advanceTimersByTime(ms)
    paymentsActions.claim(A_AGAIN)
    expect(taken(A_AGAIN)).toEqual(sends)
    expect(missed()).toEqual(sends.length ? {} : NOTHING_SENT)
  })

  it('claimed past its limit, and its timer runs late: nothing is sent, and it is said', () => {
    pressed()
    vi.setSystemTime(Date.now() + TAP_WAIT_MS + 1)
    paymentsActions.claim(A_AGAIN)
    expect(taken(A_AGAIN)).toEqual([])
    expect([waits(), missed()]).toEqual([[], NOTHING_SENT])
  })

  it('the balance takes no tips: said at once', () => {
    pressed()
    expect(taken(null)).toEqual([])
    expect([waits(), missed()]).toEqual([[], NOTHING_SENT])
  })

  it('a claim of another session of its reader ends it, and it is said', () => {
    pressed()
    const last = `${A_AGAIN}-later`
    tokenNames(last)
    paymentsActions.claim(last)
    expect([waits(), missed()]).toEqual([[], NOTHING_SENT])
    expect(taken(last)).toEqual([])
  })

  it('a claim of another account ends it: nothing is said to them, nor later to its reader', () => {
    pressed()
    tokenNames(B)
    paymentsActions.claim(B)
    expect([waits(), missed()]).toEqual([[], {}])
    tokenNames(A_AGAIN)
    paymentsActions.claim(A_AGAIN)
    vi.advanceTimersByTime(60_000)
    expect([waits(), missed()]).toEqual([[], {}])
  })
})

describe('nothing is said of a tip that does not wait for its reader any more', () => {
  it.each([
    ['it has ended', () => void pageOutbox().remove('kept')],
    ['another tab took it over', () => void pageOutbox().takeOver('kept')],
    [
      'it is on its way',
      () => void pageOutbox().update('kept', { waiting: undefined }),
    ],
    ['the page was put away and came back', () => pageLoad.renew()],
  ])('%s', (_why, ends) => {
    keeps()
    paymentsActions.sendWaiting('kept')
    ends()
    vi.advanceTimersByTime(TAP_WAIT_MS)
    expect([waits(), missed()]).toEqual([[], {}])
  })

  it('and the words go when the page is put away', () => {
    keeps()
    paymentsActions.sendWaiting('kept')
    taken(null)
    expect(missed()).toEqual(NOTHING_SENT)
    pageLoad.renew(true)
    expect(missed()).toEqual({})
    pageLoad.renew()
    expect(missed()).toEqual({})
  })
})

describe('nobody else hears of it', () => {
  const comesBack = () => {
    tokenNames(A)
    paymentsStore.setAuth('signed-in')
    paymentsActions.claim(A)
  }
  /** Each way that the reader is gone, and whether they still hear of it as
   * they come back to this page. */
  const others: [string, () => void, object][] = [
    ['another account signs in', () => tokenNames(B), {}],
    [
      'its reader is signed out',
      () => paymentsStore.setAuth('signed-out'),
      NOTHING_SENT,
    ],
    [
      'no session is left in this browser',
      () => tokenNames(null),
      NOTHING_SENT,
    ],
  ]
  it.each(others)('a press that waits, and %s', (_who, comes, later) => {
    keeps()
    paymentsActions.sendWaiting('kept')
    comes()
    expect([waits(), missed()]).toEqual([[], {}])
    vi.advanceTimersByTime(60_000)
    expect(missed()).toEqual({})
    comesBack()
    expect([waits(), missed()]).toEqual([[], later])
  })

  it.each(others)('what was said before, and %s', (_who, comes, later) => {
    keeps()
    paymentsActions.sendWaiting('kept')
    taken(null)
    expect(missed()).toEqual(NOTHING_SENT)
    comes()
    expect(missed()).toEqual({})
    comesBack()
    expect(missed()).toEqual(later)
    // The next press takes the words off, also for a moment like that one.
    paymentsActions.sendWaiting('kept')
    expect(taken()).toEqual(['kept'])
    comes()
    comesBack()
    expect(missed()).toEqual({})
  })

  it('nobody is here, and then another account: it is over, also for its reader', () => {
    keeps()
    paymentsActions.sendWaiting('kept')
    tokenNames(null)
    tokenNames(B)
    expect(missed()).toEqual({})
    comesBack()
    expect(missed()).toEqual({})
  })

  it('nobody is here as the page is put away: it is over', () => {
    keeps()
    paymentsActions.sendWaiting('kept')
    tokenNames(null)
    pageLoad.renew()
    comesBack()
    expect(missed()).toEqual({})
  })
})

describe('how a tip that was sent from Balance ended', () => {
  const FACTS = { amount: '$1', writer: 'W', canAdd: true, canSetUp: true }

  it.each([...Object.keys(TIP_OUTCOMES), 'HOLD_LIVE', 'A_NEW_CODE'])(
    '%s: "not sent" only where the bar says that nothing was charged',
    (code) => {
      const saysSo =
        TIP_OUTCOMES[code] === 'refused' &&
        refusalWords(code, FACTS).words.includes('You were not charged.')
      const outcome = fromBalanceOutcome({ status: 'failed', code })
      expect(outcome).not.toBeNull()
      expect(outcome === 'not-sent').toBe(saysSo)
    }
  )

  it.each([
    ['TAB_TIP_PENDING', 'lost'],
    ['TAB_FIRST_TIP_HELD', 'lost'],
    ['HOLD_LIVE', 'lost'],
    ['OUTCOME_LOST', 'lost'],
    ['A_NEW_CODE', 'lost'],
    ['TAB_NOT_ACCEPTED', 'not-completed'],
    ['EARLIER_TIP_SENT', 'sent'],
    ['EXPIRED_CONFIRMED', 'not-sent'],
    ['TAB_DAILY_LIMIT', 'not-sent'],
    ['NOT_SENT', 'stopped'],
    ['UNREACHABLE', 'stopped'],
    ['TAB_READER_CHANGED', 'stopped'],
    ['WORDS_CHANGED', 'stopped'],
    // The server's own code, after a signature: nobody knows how it ended.
    ['TAB_WORDS_CHANGED', 'lost'],
  ])('%s: %s', (code, outcome) => {
    expect(fromBalanceOutcome({ status: 'failed', code })).toBe(outcome)
  })

  // The same tip may have gone out by another press: "try again" could be a
  // second one.
  it.each(['NOT_SENT', 'UNREACHABLE'])(
    '%s: the bar and Balance say that this press sent nothing, with no word about a charge and no second press',
    (code) => {
      expect(refusalWords(code, FACTS)).toEqual({
        words: PRESS_SENT_NOTHING,
        leave: 'Keep reading',
      })
      const row = rowWords(notSentItemOf(keeps(), 'stopped'))
      expect(row).toEqual({
        ...{ status: 'failed', short: 'Not sent' },
        long: 'This press sent nothing.',
      })
      for (const said of [PRESS_SENT_NOTHING, row.short, row.long])
        expect(said).not.toMatch(/charge|again/i)
    }
  )

  it('a tip that was sent says nothing here, nor does one without an end', () => {
    const jobs: JobStatus[] = [
      { status: 'sent' },
      { status: 'sending' },
      { status: 'checking' },
      { status: 'unconfirmed' },
      { status: 'dropped' },
    ]
    for (const job of jobs) expect(fromBalanceOutcome(job)).toBeNull()
  })
})

describe('whether a tip can go out from a balance', () => {
  const READY: BalanceView = {
    status: 'ready',
    available: convertedMoney(254),
    pending: money(0),
    deviceReady: true,
    device: 'ready',
    limits: null,
    amounts: [],
    noAmountReason: null,
    settlement: { enabled: true, accepting: true, expectedWithinMs: 1 },
    online: true,
    network: 'testnet',
  }
  const settlement = { enabled: true, accepting: false, expectedWithinMs: 1 }

  // The first reason that holds is the one that is said.
  const reasons: [ReturnType<typeof balanceStop>, Partial<BalanceView>][] = [
    ['device', { deviceReady: false, device: 'needs-setup' }],
    ['device-checking', { device: 'checking' }],
    ['price-paused', { pricePausedUntil: 1 }],
    ['settlement-off', { settlement }],
    ['closing', { status: 'closing' }],
    ['no-balance', { status: 'none' }],
    ['passkey-change', { backupClosed: { mode: 'wait', cause: 'removal' } }],
    ['signed-out', { status: 'signed-out' }],
  ]

  it('one that is open, on a device that can sign', () => {
    expect(balanceStop(READY)).toBeNull()
  })

  it.each(reasons)('%s', (reason, over) => {
    expect(balanceStop({ ...READY, ...over })).toBe(reason)
  })

  it('says the first of several reasons', () => {
    let balance = READY
    for (const [reason, over] of reasons) {
      balance = { ...balance, ...over }
      expect(balanceStop(balance)).toBe(reason)
    }
  })
})

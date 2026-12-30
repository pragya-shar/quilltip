/**
 * The one rule for "settlement is taking longer than usual"
 * (`lib/payments/settlement-delay.ts`), and that the screens agree: the tab
 * screens' notice for the reader and the collect panel for the writer apply
 * it with the server's terms, and Balance's rows and earnings use the same
 * minimum. One tip age gives one answer, on both sides of the limit.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { rowWords } from '../../components/pocket/copy'
import {
  CHECKING_SLOW,
  NOTICE_COPY,
  RESUMING_COPY,
  STEP_COPY,
  TAB_REFUSAL_COPY,
  TAB_TIP_RESULT,
} from '../../lib/copy/payment-states'
import { statusCopy } from '../../lib/payments/copy'
import {
  SETTLEMENT_DELAY_MIN_MS,
  isSettlementDelayed,
  settlementDelayAfterMs,
  type SettlementTerms,
} from '../../lib/payments/settlement-delay'
import * as uiState from '../../lib/payments/ui-state'
import {
  LAG_NOTICE_MS,
  activityItemOf,
  earningsViewOf,
  readerItemsOf,
  type ActivityEntry,
  type EarningsRead,
} from '../../lib/payments/views'
import { collectIsDelayed, settlementHealth } from '../../lib/tab-ui/tab-status'

const NOW = 1_800_000_000_000
const MIN = 5 * 60 * 1000

describe('the rule', () => {
  it('waits 5 minutes when the server states nothing slower', () => {
    expect(SETTLEMENT_DELAY_MIN_MS).toBe(MIN)
    for (const stated of [undefined, null, 0, 1, 75_000, 90_000, MIN]) {
      expect(
        settlementDelayAfterMs(
          stated === undefined || stated === null
            ? stated
            : { expectedWithinMs: stated }
        ),
        String(stated)
      ).toBe(MIN)
    }
  })

  it('waits for the server’s expectation when that is slower', () => {
    expect(settlementDelayAfterMs({ expectedWithinMs: MIN + 1 })).toBe(MIN + 1)
    expect(settlementDelayAfterMs({ expectedWithinMs: 11 * 60_000 })).toBe(
      11 * 60_000
    )
  })

  it('reads a figure that is not a number as not stated', () => {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, -1, '900000']) {
      expect(
        settlementDelayAfterMs({ expectedWithinMs: bad as number }),
        String(bad)
      ).toBe(MIN)
    }
  })

  it('is delayed only past the limit, never at it', () => {
    expect(isSettlementDelayed(NOW - MIN + 1, NOW)).toBe(false)
    expect(isSettlementDelayed(NOW - MIN, NOW)).toBe(false)
    expect(isSettlementDelayed(NOW - MIN - 1, NOW)).toBe(true)
    // The earlier tab screens waited 8 hours; 20 minutes is late now.
    expect(isSettlementDelayed(NOW - 20 * 60_000, NOW)).toBe(true)
  })

  it('is never delayed when nothing waits', () => {
    expect(isSettlementDelayed(null, NOW)).toBe(false)
    expect(isSettlementDelayed(undefined, NOW)).toBe(false)
    expect(
      isSettlementDelayed(null, NOW, { enabled: true, expectedWithinMs: 1 })
    ).toBe(false)
  })

  it('is never delayed while settlement is off: that is paused', () => {
    for (const age of [MIN + 1, 60 * 60_000, 30 * 24 * 60 * 60_000]) {
      expect(
        isSettlementDelayed(NOW - age, NOW, {
          enabled: false,
          expectedWithinMs: 75_000,
        })
      ).toBe(false)
      expect(isSettlementDelayed(NOW - age, NOW, { enabled: false })).toBe(
        false
      )
    }
  })

  it('is the one function the payment states export, and Balance’s minimum is the same number', () => {
    expect(uiState.isSettlementDelayed).toBe(isSettlementDelayed)
    expect(uiState.SETTLEMENT_DELAY_MIN_MS).toBe(SETTLEMENT_DELAY_MIN_MS)
    expect(LAG_NOTICE_MS).toBe(SETTLEMENT_DELAY_MIN_MS)
  })
})

// --- One tip age, the reader's and the writer's screens ------------------------

const entry = (role: 'reader' | 'writer', at: number): ActivityEntry => ({
  id: `${role}-1`,
  requestId: 'r1',
  role,
  counterparty: { name: 'A reader', username: null },
  article: { id: 'article-1', title: 'A', slug: 'a', authorUsername: 'w' },
  passage: null,
  amountCents: 50,
  netCents: 48.75,
  paidCents: 0,
  paidNetCents: 0,
  feeCents: 1.25,
  unpaidCents: 50,
  unpaidNetCents: 48.75,
  state: 'accepted',
  notPaidReason: null,
  at,
  txHash: null,
  baseUnits: { token: 'XLM', gross: '39268660', net: '38286944' },
})

const earningsRead = (oldestPendingAt: number) =>
  ({
    isWriter: true,
    pendingCents: 48.75,
    availableCents: 0,
    collectedCents: 0,
    totalCents: 48.75,
    onHoldCents: 0,
    notPaidCents: 0,
    pendingCount: 1,
    settledCount: 0,
    onHoldCount: 0,
    notPaidCount: 0,
    oldestPendingAt,
    baseUnits: {
      token: 'XLM',
      pendingAndOnHold: '38286944',
      available: '0',
      collected: '0',
    },
  }) as unknown as EarningsRead

/**
 * What the tab screens say about one tip accepted at `at`: the reader's
 * notice and the writer's collect panel, with the terms the server states.
 */
function tabScreens(at: number, terms: SettlementTerms | undefined) {
  const fields = {
    settlementEnabled: terms?.enabled ?? true,
    ...(terms ? { settlementExpectedWithinMs: terms.expectedWithinMs } : {}),
    oldestUnsettledAt: at,
    settleWindowEndsSoon: false,
  }
  return {
    'the rule': isSettlementDelayed(at, NOW, terms),
    'the reader’s tab notice': settlementHealth(fields, NOW).kind === 'delayed',
    'the writer’s collect panel': collectIsDelayed(
      { ...fields, pendingNet: '38286944' },
      NOW
    ),
  }
}

/** What Balance says about the same tip: its rows and a writer's earnings. */
function balanceScreens(at: number) {
  return {
    'Balance, the reader’s row': activityItemOf(entry('reader', at), NOW)
      .lagging,
    'Balance, the reader’s list': readerItemsOf({
      entries: [entry('reader', at)],
      outbox: [],
      session: undefined,
      now: NOW,
    })[0]!.lagging,
    'Balance, the writer’s row': activityItemOf(entry('writer', at), NOW)
      .lagging,
    'the writer’s earnings': earningsViewOf({
      signedIn: true,
      earnings: earningsRead(at),
      now: NOW,
    }).lagging,
  }
}

const sidesOf = (limit: number): Array<[number, boolean]> => [
  [1_000, false],
  [limit - 1, false],
  [limit, false],
  [limit + 1, true],
  [limit + 60_000, true],
  [24 * 60 * 60_000, true],
]

describe('the reader’s and the writer’s tab screens give one answer for one tip age', () => {
  const cases: Array<[string, SettlementTerms | undefined, number]> = [
    ['no terms stated', undefined, MIN],
    ['the default terms', { enabled: true, expectedWithinMs: 75_000 }, MIN],
    [
      'terms while a run is held',
      { enabled: true, expectedWithinMs: 90_000 },
      MIN,
    ],
    [
      'a deployment that settles after 10 minutes',
      { enabled: true, expectedWithinMs: 11 * 60_000 },
      11 * 60_000,
    ],
  ]

  it.each(cases)(
    'with %s: on time at the limit, delayed 1 ms past it',
    (_, terms, limit) => {
      for (const [age, delayed] of sidesOf(limit)) {
        const answers = tabScreens(NOW - age, terms)
        expect(Object.keys(answers)).toHaveLength(3)
        for (const [screen, answer] of Object.entries(answers)) {
          expect(answer, `${screen}, ${age} ms old`).toBe(delayed)
        }
      }
    }
  )

  it('with settlement off, neither says delayed, however old the tip', () => {
    const off = { enabled: false, expectedWithinMs: 75_000 }
    for (const age of [MIN + 1, 60 * 60_000, 9 * 60 * 60_000]) {
      for (const [screen, answer] of Object.entries(
        tabScreens(NOW - age, off)
      )) {
        expect(answer, `${screen}, ${age} ms old`).toBe(false)
      }
    }
    // The reader's screen says paused, with whether a tip waits; not delayed.
    expect(
      settlementHealth(
        {
          settlementEnabled: false,
          oldestUnsettledAt: NOW - 60 * 60_000,
          settleWindowEndsSoon: false,
        },
        NOW
      )
    ).toEqual({ kind: 'off', waiting: true })
  })
})

describe('Balance and the tab screens agree', () => {
  // Balance's rows and earnings keep the minimum as their own limit
  // (`LAG_NOTICE_MS`, the same number). With the server's default terms
  // that is the whole rule, so every screen gives one answer.
  it.each([
    ['no terms stated', undefined],
    ['the default terms', { enabled: true, expectedWithinMs: 75_000 }],
    ['terms while a run is held', { enabled: true, expectedWithinMs: 90_000 }],
  ] as Array<[string, SettlementTerms | undefined]>)(
    'with %s, on both sides of 5 minutes',
    (_, terms) => {
      for (const [age, delayed] of sidesOf(MIN)) {
        const answers = {
          ...tabScreens(NOW - age, terms),
          ...balanceScreens(NOW - age),
        }
        expect(Object.keys(answers)).toHaveLength(7)
        for (const [screen, answer] of Object.entries(answers)) {
          expect(answer, `${screen}, ${age} ms old`).toBe(delayed)
        }
      }
    }
  )

  it('a tip the old 8-hour rule called on time is delayed on every screen', () => {
    const at = NOW - 20 * 60_000
    const answers = {
      ...tabScreens(at, { enabled: true, expectedWithinMs: 75_000 }),
      ...balanceScreens(at),
    }
    expect(new Set(Object.values(answers))).toEqual(new Set([true]))
  })
})

describe('the writer’s collect panel', () => {
  const base = {
    settlementEnabled: true,
    oldestUnsettledAt: NOW - MIN - 1,
    settleWindowEndsSoon: false,
    pendingNet: '1',
  }

  it('says delayed only while something waits', () => {
    expect(collectIsDelayed(base, NOW)).toBe(true)
    for (const pendingNet of ['0', '', 'x', '-1']) {
      expect(collectIsDelayed({ ...base, pendingNet }, NOW), pendingNet).toBe(
        false
      )
    }
  })

  it('says delayed when the settle window ends soon, as before', () => {
    expect(
      collectIsDelayed(
        { ...base, oldestUnsettledAt: NOW - 1_000, settleWindowEndsSoon: true },
        NOW
      )
    ).toBe(true)
    expect(
      collectIsDelayed(
        {
          ...base,
          settlementEnabled: false,
          oldestUnsettledAt: NOW - 1_000,
          settleWindowEndsSoon: true,
        },
        NOW
      )
    ).toBe(false)
  })
})

// --- What a delayed or checking state may say ---------------------------------

/**
 * A promise of an outcome: that a tip will settle, arrive or be paid, or
 * that nothing can be lost. A tip that is delayed, or a payment that is
 * still being checked, can still end unpaid, so no such state may say it.
 */
const PROMISE =
  /\bwill (settle|arrive|be paid|be settled|reach|go through|complete|land)\b|\bnothing is lost\b|\buntil (it|they) (arrives?|does|do|settles?|is paid|are paid)\b|\bstill settles?\b|\bguarantee/i

const promises = (texts: Record<string, string | null | undefined>) =>
  Object.entries(texts)
    .filter(([, text]) => !!text && PROMISE.test(text))
    .map(([where]) => where)

describe('a delayed or checking state promises no outcome', () => {
  const lagging = (role: 'reader' | 'writer') =>
    activityItemOf(entry(role, NOW - MIN - 1), NOW)

  it('the detector finds the promises the notices used to make', () => {
    for (const text of [
      'Your tips are recorded and will settle. Nothing is lost.',
      'These tips are recorded and will settle.',
      'It stays On its way until it arrives.',
      'Tips you already sent still settle.',
    ]) {
      expect(PROMISE.test(text), text).toBe(true)
    }
    for (const text of [
      'Tips you sent are recorded.',
      'If one cannot complete, what was not paid stays in your balance.',
      'Some tips sent to you are recorded, but not paid out yet.',
      'If the payment went through, it shows here, and it cannot be charged twice.',
    ]) {
      expect(PROMISE.test(text), text).toBe(false)
    }
  })

  it('the delayed notices say what is known, for the reader and the writer', () => {
    const { settlementDelayedReader: reader, settlementDelayedWriter: writer } =
      NOTICE_COPY
    expect(reader.title).toBe('Taking longer than usual')
    expect(writer.title).toBe(reader.title)
    expect(reader.detail).toBe(
      'Tips you sent are recorded. If one cannot complete, what was not paid stays in your balance.'
    )
    // No page saves or offers a writer's voucher: nothing here says so.
    expect(writer.detail).toBe(
      'Some tips sent to you are recorded, but not paid out yet. You do not need to do anything.'
    )
    expect(
      promises({
        'reader title': reader.title,
        'reader detail': reader.detail,
        'writer title': writer.title,
        'writer detail': writer.detail,
      })
    ).toEqual([])
  })

  it('the checking states promise nothing either', () => {
    expect(
      promises({
        resuming: RESUMING_COPY,
        'still checking, title': CHECKING_SLOW.title,
        'still checking, detail': CHECKING_SLOW.detail,
        'waiting for confirmation': STEP_COPY.checking(),
        'checking the details': STEP_COPY.simulating,
        'tab balance being checked, title': TAB_REFUSAL_COPY.checking.title,
        'tab balance being checked, detail': TAB_REFUSAL_COPY.checking.detail,
        'tab tip being checked, reader': TAB_TIP_RESULT.rejected.reader.detail,
        'tab tip being checked, writer': TAB_TIP_RESULT.rejected.writer.detail,
      })
    ).toEqual([])
  })

  it('every delayed sentence is checked', () => {
    const earningsScreen = readFileSync(
      path.resolve(__dirname, '../../components/payments/EarningsScreen.tsx'),
      'utf8'
    )
    const notice = /data-testid="earnings-lagging"[\s\S]*?<\/p>/.exec(
      earningsScreen
    )
    expect(notice, 'the earnings delay notice').not.toBeNull()
    const earningsSection = readFileSync(
      path.resolve(__dirname, '../../components/pocket/EarningsSection.tsx'),
      'utf8'
    )
    const line = /earnings\.lagging\s*\?\s*'([^']+)'/.exec(earningsSection)
    expect(line, 'the earnings delay line on the balance page').not.toBeNull()
    const delayed = {
      'tab notice, reader': NOTICE_COPY.settlementDelayedReader.detail,
      'tab notice, writer': NOTICE_COPY.settlementDelayedWriter.detail,
      'Balance row, reader': statusCopy(lagging('reader')).detail,
      'Balance row, writer': statusCopy(lagging('writer')).detail,
      'Balance row label, writer': statusCopy(lagging('writer')).label,
      'pocket row, reader': rowWords(lagging('reader')).long,
      'pocket row, writer': rowWords(lagging('writer')).long,
      'pocket row short': rowWords(lagging('reader')).short,
      'earnings notice': notice![0].replace(/\s+/g, ' '),
      'earnings line, balance page': line![1],
    }
    for (const [where, text] of Object.entries(delayed)) {
      expect(text, where).toBeTruthy()
    }
    // None presupposes that the tip arrives.
    expect(promises(delayed)).toEqual([])
    // The two earnings pages say it in the same words.
    expect(delayed['earnings notice']).toContain(
      delayed['earnings line, balance page']
    )
  })
})

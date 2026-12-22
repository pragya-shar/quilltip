/**
 * A balance being withdrawn on the Pocket (#671): the one unlock rule
 * (`withdrawUnlock`, lib/payments/format.ts) from the chain's unlock ledger
 * and the session's ledger read, the balance view it gives
 * (`balanceViewOf`, `closing`), and the Pocket's three forms of words
 * (`closingWords`): a day, "soon" when the estimate has passed, and
 * unlocked. The words never show a past date.
 */
import { describe, expect, it } from 'vitest'
import { LEDGER_SECONDS, withdrawUnlock } from '../../lib/payments/format'
import { balanceViewOf, type SessionRead } from '../../lib/payments/views'
import type { BalanceView } from '../../lib/payments/types'
import {
  CLOSING_LABEL,
  closingLabel,
  closingWords,
  practiceStaysBehind,
  unlockedLeft,
} from '../../components/pocket/copy'
import { closingView } from '../../e2e/fixtures/pocket/closingSessions'

const DAY_MS = 86_400_000
const DAY_LEDGERS = DAY_MS / (LEDGER_SECONDS * 1000)
// Noon UTC, so the day is the same in every time zone the tests run in.
const NOW = Date.UTC(2026, 11, 21, 12, 0, 0)
const UNLOCK = 1_000_000
const fresh = (sequence: number) => ({ sequence, closedAt: NOW })

describe('withdrawUnlock', () => {
  it('estimates the day from the ledgers still to close', () => {
    const u = withdrawUnlock({
      unlockLedger: UNLOCK,
      clock: fresh(UNLOCK - 2 * DAY_LEDGERS),
      now: NOW,
      locale: 'en-GB',
    })
    expect(u).toMatchObject({ ready: false, overdue: false })
    expect(u.unlocksAt?.getTime()).toBe(NOW + 2 * DAY_MS)
    expect(u.unlocksAround).toBe('Wednesday 23 December')
  })

  it('is ready at the unlock ledger itself, not one ledger before', () => {
    const at = (sequence: number) =>
      withdrawUnlock({ unlockLedger: UNLOCK, clock: fresh(sequence), now: NOW })
    expect(at(UNLOCK)).toMatchObject({ ready: true, overdue: false })
    expect(at(UNLOCK + 5)).toMatchObject({ ready: true, overdue: false })
    expect(at(UNLOCK - 1)).toMatchObject({ ready: false })
  })

  it('is overdue once the estimate has passed and the ledger has not', () => {
    const clock = { sequence: UNLOCK - 100, closedAt: NOW - 2 * DAY_MS }
    const estimate = clock.closedAt + 100 * LEDGER_SECONDS * 1000
    const at = (now: number) =>
      withdrawUnlock({ unlockLedger: UNLOCK, clock, now })
    expect(at(estimate - 1)).toMatchObject({ ready: false, overdue: false })
    expect(at(estimate + 1)).toMatchObject({ ready: false, overdue: true })
    // Reached: ready, never overdue, however late.
    expect(
      withdrawUnlock({
        unlockLedger: UNLOCK,
        clock: { ...clock, sequence: UNLOCK },
        now: NOW + 10 * DAY_MS,
      })
    ).toMatchObject({ ready: true, overdue: false })
  })

  it('gives no estimate with no ledger read or no unlock ledger', () => {
    const none = {
      ready: false,
      overdue: false,
      unlocksAt: null,
      unlocksAround: null,
    }
    expect(
      withdrawUnlock({ unlockLedger: UNLOCK, clock: null, now: NOW })
    ).toEqual(none)
    expect(
      withdrawUnlock({ unlockLedger: null, clock: fresh(UNLOCK), now: NOW })
    ).toEqual(none)
  })
})

function closingSession(
  o: {
    unlock?: number | null
    clock?: { sequence: number; closedAt: number } | null
    status?: 'open' | 'closing'
  } = {}
): NonNullable<SessionRead> {
  return {
    userId: 'u1' as never,
    accountAddress: 'GREADER',
    network: 'testnet',
    wallet: { address: 'GREADER', verifiedAt: 1 },
    prices: [{ token: 'xlm', usd: 0.25, at: NOW }],
    ledger: o.clock === undefined ? fresh(UNLOCK - DAY_LEDGERS) : o.clock,
    settlement: { enabled: true, expectedWithinMs: 75_000 },
    status: o.status ?? 'closing',
    ...(o.unlock !== undefined && { withdrawUnlockLedger: o.unlock }),
    tokens: [
      {
        token: 'xlm',
        contractId: 'C',
        confirmed: '200000000',
        outstanding: '0',
        available: '200000000',
        availableCents: 500,
      },
    ],
    availableCents: 500,
    pendingCents: 0,
    limits: null,
    devices: [],
    recentRequestIds: [],
    onChain: true,
  } as unknown as NonNullable<SessionRead>
}

const view = (s: SessionRead, now = NOW) =>
  balanceViewOf({
    authLoading: false,
    signedIn: true,
    session: s,
    outbox: [],
    device: 'needs-setup',
    online: true,
    now,
  })

describe('the balance view of a closing balance', () => {
  it('carries the estimate from the session ledger read', () => {
    const v = view(closingSession({ unlock: UNLOCK }))
    expect(v.status).toBe('closing')
    expect(v.closing).toMatchObject({
      ready: false,
      overdue: false,
      unlocksAt: NOW + DAY_MS,
    })
    expect(v.closing?.unlocksAround).toEqual(expect.any(String))
    // The figure is still what comes back.
    expect(v.available?.cents).toBe(500)
  })

  it('is ready and overdue by the same rule, as time passes', () => {
    expect(
      view(closingSession({ unlock: UNLOCK, clock: fresh(UNLOCK) })).closing
    ).toMatchObject({ ready: true, overdue: false })
    expect(
      view(closingSession({ unlock: UNLOCK }), NOW + 2 * DAY_MS).closing
    ).toMatchObject({ ready: false, overdue: true })
  })

  it('gives no estimate for an answer without the unlock ledger', () => {
    // An older deployment's answer, or an index with no unlock ledger.
    for (const s of [
      closingSession(),
      closingSession({ unlock: null }),
      closingSession({ unlock: UNLOCK, clock: null }),
    ])
      expect(view(s).closing).toEqual({
        ready: false,
        overdue: false,
        unlocksAt: null,
        unlocksAround: null,
      })
  })

  it('is absent from an open balance, which is unchanged', () => {
    expect(view(closingSession({ status: 'open' }))).not.toHaveProperty(
      'closing'
    )
  })
})

describe('the Pocket words for a closing balance', () => {
  const closing = (
    o: Partial<NonNullable<BalanceView['closing']>>
  ): BalanceView['closing'] => ({
    ready: false,
    overdue: false,
    unlocksAt: NOW + DAY_MS,
    unlocksAround: 'Tuesday 22 December',
    ...o,
  })

  it('says the day it unlocks, as an estimate from testnet ledgers', () => {
    expect(closingWords(closing({}))).toEqual({
      form: 'day',
      title: 'Unlocks around Tuesday 22 December',
      body: 'Your balance is being withdrawn. The day is an estimate from Stellar testnet ledgers. Tipping is paused until the withdrawal ends. Adding money cancels the withdrawal.',
    })
  })

  it('says soon when overdue, and never the past day', () => {
    const words = closingWords(
      closing({ overdue: true, unlocksAround: 'Saturday 19 December' })
    )
    expect(words).toEqual({
      form: 'soon',
      title: 'Unlocks soon',
      body: 'Your balance is being withdrawn. The estimated day has passed. It unlocks as soon as Stellar testnet confirms the wait is over. Tipping is paused until the withdrawal ends. Adding money cancels the withdrawal.',
    })
    expect(`${words.title} ${words.body}`).not.toContain('19 December')
    // Plain words: no ledgers named.
    expect(words.body).not.toMatch(/ledger/i)
  })

  it('says it can be withdrawn once unlocked, with no day', () => {
    const words = closingWords(closing({ ready: true }))
    expect(words).toEqual({
      form: 'unlocked',
      title: 'Unlocked',
      body: 'Your balance can now be withdrawn to your wallet. Tipping stays paused. Adding money cancels the withdrawal.',
    })
  })

  it('once unlocked with practice money in the balance too, names only the money the reader added', () => {
    expect(
      closingWords(closing({ ready: true }), { practiceStays: true }).body
    ).toBe(
      'The money you added can now be withdrawn to your wallet. Tipping stays paused. Adding money cancels the withdrawal.'
    )
    // Before the unlock it changes nothing: the line above the words says
    // that the practice money stays.
    expect(closingWords(closing({}), { practiceStays: true })).toEqual(
      closingWords(closing({}))
    )
  })

  it('once unlocked with nothing of the reader’s own, says ending it sends nothing and costs a fee', () => {
    const FEE =
      'Ending the withdrawal sends nothing to your wallet, and your wallet pays a small Stellar testnet network fee.'
    // Practice money: a practice reader cannot add money, so it is not named.
    expect(
      closingWords(closing({ ready: true }), {
        left: 'practice',
        canAdd: false,
      })
    ).toEqual({
      form: 'unlocked',
      title: 'Unlocked',
      body: `Nothing of your own is left to withdraw, only practice money. ${FEE} After that you can tip with your practice money again.`,
    })
    // Nothing at all, for a reader who can add money.
    expect(
      closingWords(closing({ ready: true }), { left: 'nothing', canAdd: true })
    ).toEqual({
      form: 'unlocked',
      title: 'Unlocked',
      body: `Nothing is left in your balance to withdraw. ${FEE} Adding money cancels the withdrawal.`,
    })
    // Nothing at all, for a practice reader: ending it is the way out.
    expect(
      closingWords(closing({ ready: true }), {
        left: 'nothing',
        canAdd: false,
        grantsOn: true,
      }).body
    ).toBe(
      `Nothing is left in your balance to withdraw. ${FEE} Until it ends, no new practice money can reach your balance.`
    )
    // With grants off, no practice money is named.
    expect(
      closingWords(closing({ ready: true }), {
        left: 'nothing',
        canAdd: false,
      }).body
    ).toBe(`Nothing is left in your balance to withdraw. ${FEE}`)
    // Before the unlock what is left changes nothing.
    expect(closingWords(closing({}), { left: 'nothing' })).toEqual(
      closingWords(closing({}))
    )
  })

  it('never names adding money to a reader who cannot add it, nor a control to a passkey account', () => {
    for (const c of [
      closing({}),
      closing({ overdue: true }),
      closing({ unlocksAt: null, unlocksAround: null }),
      closing({ ready: true }),
    ])
      for (const left of ['own', 'practice', 'nothing'] as const)
        expect(
          closingWords(c, { left, canAdd: false }).body,
          `${left} ${JSON.stringify(c)}`
        ).not.toMatch(/Adding money/)
    const passkey = closingWords(closing({ ready: true }), {
      left: 'own',
      canAdd: false,
      passkey: true,
    })
    expect(passkey.body).toBe(
      'Your balance has unlocked. Withdrawing or ending it is not offered for a passkey account here, so tipping stays paused.'
    )
    expect(passkey.body).not.toMatch(/to your wallet|Ending the withdrawal/)
  })

  it('with no estimate, says the wait the contract sets', () => {
    for (const c of [
      null,
      undefined,
      closing({ unlocksAt: null, unlocksAround: null }),
    ]) {
      const words = closingWords(c)
      expect(words).toMatchObject({
        form: 'no-day',
        title: 'Unlocks about 3 days after the withdrawal started',
      })
      expect(words.body).toContain('Adding money cancels the withdrawal.')
    }
  })

  it('labels the figure as what comes back, not what can be tipped', () => {
    expect(CLOSING_LABEL).toBe('Comes back to you')
    expect(closingLabel(closingView('closing-ready', NOW))).toBe(CLOSING_LABEL)
    expect(closingLabel(closingView('closing', NOW))).toBe(CLOSING_LABEL)
  })

  it('and only where it is when practice money, which does not come back, is in it or may be', () => {
    for (const kind of [
      'closing-ready-both',
      'closing-ready-practice',
      'closing-ready-practice-spent',
    ] as const)
      expect(closingLabel(closingView(kind, NOW)), kind).toBe('In your balance')
    // Practice money started, and the answer does not say how much is left.
    expect(
      closingLabel({
        holds: 'own',
        practice: {
          started: true,
          keyHere: false,
          grantsOn: true,
          grantWaiting: false,
        },
        practiceLeft: null,
      })
    ).toBe('In your balance')
  })
})

describe('what an unlocked balance has to withdraw', () => {
  it('reads the money layer’s own view', () => {
    expect(unlockedLeft(closingView('closing-ready', NOW))).toBe('own')
    expect(unlockedLeft(closingView('closing-ready-practice', NOW))).toBe(
      'practice'
    )
    expect(unlockedLeft(closingView('closing-ready-empty', NOW))).toBe(
      'nothing'
    )
    const spent = closingView('closing-ready-practice-spent', NOW)
    expect(spent.holds).toBe('practice')
    expect(unlockedLeft(spent)).toBe('nothing')
  })

  it('says that practice money stays, unless the server says there is none', () => {
    const at = (kind: Parameters<typeof closingView>[0]) =>
      practiceStaysBehind(closingView(kind, NOW))
    expect(at('closing-ready')).toBe(false)
    expect(at('closing-ready-both')).toBe(true)
    expect(at('closing-ready-practice')).toBe(true)
    const started = {
      started: true,
      keyHere: false,
      grantsOn: true,
      grantWaiting: false,
    }
    const none = { cents: 0, display: '$0.00' }
    // It started and is spent: the server's own zero.
    expect(
      practiceStaysBehind({
        holds: 'own',
        practice: started,
        practiceLeft: none,
      })
    ).toBe(false)
    // It started, and the answer says nothing of how much is left.
    expect(
      practiceStaysBehind({
        holds: 'own',
        practice: started,
        practiceLeft: null,
      })
    ).toBe(true)
  })

  it('counts own money with no dollar value, and both kinds as own', () => {
    const money = (cents: number) => ({
      cents,
      display: '$' + (cents / 100).toFixed(2),
      converted: true,
    })
    // No price: the exact amount decides.
    expect(
      unlockedLeft({
        holds: 'own',
        available: null,
        exact: { token: 'XLM', available: '5' },
        practiceLeft: null,
      })
    ).toBe('own')
    expect(
      unlockedLeft({
        holds: 'own',
        available: money(0),
        exact: { token: 'XLM', available: '0' },
        practiceLeft: null,
      })
    ).toBe('nothing')
    expect(
      unlockedLeft({
        holds: 'both',
        available: money(300),
        exact: null,
        practiceLeft: money(38),
      })
    ).toBe('own')
    expect(
      unlockedLeft({
        holds: 'practice',
        available: money(0),
        exact: null,
        practiceLeft: money(0),
      })
    ).toBe('nothing')
  })
})

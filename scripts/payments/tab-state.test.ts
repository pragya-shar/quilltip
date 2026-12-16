/**
 * The client's copy of the server's clock limit on the Tab state
 * (`lib/payments/tab-state.ts`): a screen offers tab tips and top-ups only
 * while the server would accept them, by the client's own clock, and says
 * tips are paused once the limit passes instead of letting a press fail.
 */
import { describe, expect, it } from 'vitest'
import {
  acceptsTabTipsAt,
  tabTipsStopAt,
  type TabStateTerms,
} from '../../lib/payments/tab-state'
import { balanceViewOf, type SessionRead } from '../../lib/payments/views'
import { readingFromSession } from '../../lib/addMoney/operation'
import { TAB_STATE_MAX_SILENCE_MS } from '../../convex/lib/chain/tabReadiness'

const T0 = Date.UTC(2026, 11, 2, 12, 0, 0)
const LIMIT = TAB_STATE_MAX_SILENCE_MS

const terms = (o: Partial<TabStateTerms> = {}): TabStateTerms => ({
  enabled: true,
  tabReady: true,
  tabStateReadAt: T0,
  tabStateMaxSilenceMs: LIMIT,
  ...o,
})

describe('acceptsTabTipsAt', () => {
  it('accepts up to the limit and not 1 ms past it, as the server does', () => {
    expect(
      [-1, 0, 1].map((ms) => acceptsTabTipsAt(terms(), T0 + LIMIT + ms))
    ).toEqual([true, true, false])
    expect(acceptsTabTipsAt(terms(), T0 + 7 * 24 * 60 * 60_000)).toBe(false)
  })

  it('accepts nothing while settlement is off or the deployment is not ready, whatever the clock', () => {
    expect(acceptsTabTipsAt(terms({ enabled: false }), T0)).toBe(false)
    expect(acceptsTabTipsAt(terms({ tabReady: false }), T0)).toBe(false)
    expect(
      acceptsTabTipsAt(terms({ tabReady: true, tabStateReadAt: null }), T0)
    ).toBe(false)
  })

  it('keeps the meaning of a server that sends no read time: only `enabled` counts', () => {
    expect(acceptsTabTipsAt({ enabled: true }, T0 + 10 * LIMIT)).toBe(true)
    expect(acceptsTabTipsAt({ enabled: false }, T0)).toBe(false)
  })
})

describe('tabTipsStopAt', () => {
  it('is 1 ms past the limit while that is ahead, else never', () => {
    expect(tabTipsStopAt(terms(), T0)).toBe(T0 + LIMIT + 1)
    expect(tabTipsStopAt(terms(), T0 + LIMIT)).toBe(T0 + LIMIT + 1)
    expect(tabTipsStopAt(terms(), T0 + LIMIT + 1)).toBe(Infinity)
    expect(tabTipsStopAt({ enabled: true }, T0)).toBe(Infinity)
    expect(tabTipsStopAt(terms({ tabStateReadAt: null }), T0)).toBe(Infinity)
  })
})

describe('the screens', () => {
  const session = (settlement: object) =>
    ({
      userId: 'u1',
      accountAddress: 'GREADER',
      network: 'testnet',
      wallet: { address: 'GREADER', verifiedAt: 1 },
      prices: [{ token: 'xlm', usd: 0.3, at: T0 }],
      priceMaxAgeMs: 30 * 60_000,
      ledger: { sequence: 100, closedAt: T0 },
      settlement: { expectedWithinMs: 75_000, ...settlement },
      status: 'open',
      tokens: [{ token: 'xlm', confirmed: '0', available: '0' }],
      availableCents: 0,
      pendingCents: 0,
      limits: null,
      devices: [],
      recentRequestIds: [],
      onChain: true,
    }) as unknown as NonNullable<SessionRead>
  const view = (s: NonNullable<SessionRead>, now: number) =>
    balanceViewOf({
      authLoading: false,
      signedIn: true,
      session: s,
      outbox: [],
      device: 'ready',
      online: true,
      now,
    })

  it('the bar stops offering a tip 1 ms past the limit, while settlement itself still counts as on', () => {
    const s = session(terms())
    expect(view(s, T0 + LIMIT).settlement).toMatchObject({
      enabled: true,
      accepting: true,
    })
    // `enabled` stays true: a pending tip is still settling, not paused.
    expect(view(s, T0 + LIMIT + 1).settlement).toMatchObject({
      enabled: true,
      accepting: false,
    })
    expect(
      view(session(terms({ tabReady: false })), T0).settlement
    ).toMatchObject({ accepting: false })
  })

  it('Add money says adding is paused 1 ms past the limit', () => {
    const reading = (now: number) =>
      readingFromSession(
        {
          userId: 'u1',
          status: 'open',
          tokens: [{ confirmed: '0', available: '0' }],
          prices: [{ token: 'xlm', usd: 0.3, at: now }],
          priceMaxAgeMs: 30 * 60_000,
          settlement: terms(),
          ledger: null,
        },
        { address: null, keys: [], device: null, deviceKeyId: null },
        now
      ).accepting
    expect([reading(T0 + LIMIT), reading(T0 + LIMIT + 1)]).toEqual([
      true,
      false,
    ])
  })
})

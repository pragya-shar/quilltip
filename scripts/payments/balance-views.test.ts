/**
 * The tip control's state machine and the view mappers
 * (`lib/payments/tip-machine.ts`, `lib/payments/views.ts`,
 * `lib/payments/money.ts`, `lib/payments/outbox.ts`): "Sent" only after
 * acceptance, one tip in flight, refusals before sending, and the
 * optimistic balance that never counts a tip twice.
 */
import { describe, expect, it } from 'vitest'
import {
  baseUnitsToCents,
  centsToBaseUnits,
  CONVERTED_STYLE,
  formatMoney,
  formatTokenAmount,
  money,
  tipAmount,
} from '../../lib/payments/money'
import { createOutbox, type OutboxEntry } from '../../lib/payments/outbox'
import { onJob, onTap, tipLabel } from '../../lib/payments/tip-machine'
import type { TipPhase } from '../../lib/payments/types'
import {
  balanceViewOf,
  defaultChoice,
  earningsViewOf,
  effectiveChoice,
  readerItemsOf,
  tipChoices,
  type ActivityEntry,
  type SessionRead,
} from '../../lib/payments/views'
import { centsToStroops } from '../../convex/lib/chain/tabLedger'
import { centsFromBaseUnits } from '../../convex/lib/moneyViews'
import { dockAddMoney } from '../../lib/pocket/addMoneyWay'

const NOW = Date.UTC(2026, 10, 27, 18, 0, 0)
const PRICE = 0.3475

function session(
  o: Partial<NonNullable<SessionRead>> = {}
): NonNullable<SessionRead> {
  return {
    userId: 'u1' as never,
    accountAddress: 'GREADER',
    network: 'testnet',
    wallet: { address: 'GREADER', verifiedAt: 1 },
    prices: [{ token: 'xlm', usd: PRICE, at: NOW }],
    ledger: { sequence: 100, closedAt: NOW },
    settlement: { enabled: true, expectedWithinMs: 75_000 },
    status: 'open',
    tokens: [
      {
        token: 'xlm',
        contractId: 'C',
        confirmed: '200000000',
        outstanding: '0',
        available: '200000000',
        availableCents: baseUnitsToCents(BigInt(200_000_000), PRICE),
      },
    ],
    availableCents: baseUnitsToCents(BigInt(200_000_000), PRICE),
    pendingCents: 0,
    limits: {
      perTipCents: 500,
      dailyCents: 2000,
      acceptedDay: '2026-11-27',
      acceptedTodayCents: 0,
      minTipCents: 4,
      quickTipMaxCents: 500,
      defaultTipCents: 100,
    },
    devices: [],
    recentRequestIds: [],
    onChain: true,
    ...o,
  } as NonNullable<SessionRead>
}

function outboxEntry(requestId: string, cents: number): OutboxEntry {
  return {
    requestId,
    userId: 'u1',
    articleId: 'a1',
    passage: { text: 'A line worth a dollar.', startOffset: 1, endOffset: 20 },
    amountCents: cents,
    estimate: centsToBaseUnits(cents, PRICE).toString(),
    createdAt: NOW - 1000,
    meta: { articleTitle: 'On Writing', writerName: 'Ada', href: null },
  }
}

const view = (s: SessionRead | undefined, outbox: OutboxEntry[] = []) =>
  balanceViewOf({
    authLoading: false,
    signedIn: true,
    session: s,
    outbox,
    device: 'ready',
    online: true,
    now: NOW,
  })

it('the other devices that can tip: of an open balance only, and only once known', () => {
  const otherKeys = { readerAddress: 'CREADER', keyIds: [2] }
  const of = (over: Partial<Parameters<typeof balanceViewOf>[0]>) =>
    balanceViewOf({
      authLoading: false,
      signedIn: true,
      session: session({}),
      outbox: [],
      device: 'ready',
      online: true,
      now: NOW,
      otherKeys,
      ...over,
    })
  expect(of({}).otherKeys).toEqual(otherKeys)
  for (const over of [
    { otherKeys: undefined },
    { session: session({ status: 'closing' }) },
    { session: session({ status: 'none' }) },
  ])
    expect(of(over)).not.toHaveProperty('otherKeys')
})

it('a phone whose clock is 40 minutes ahead is offered the same amounts', () => {
  // The server's clock decides whether a price still counts (`limits`). The
  // price's own time is no reason here, or that phone could never tip.
  const at = (now: number) =>
    balanceViewOf({
      authLoading: false,
      signedIn: true,
      session: session({ priceMaxAgeMs: 30 * 60_000 }),
      outbox: [],
      device: 'ready',
      online: true,
      now,
    })
  const ahead = at(NOW + 40 * 60_000)
  expect(ahead.amounts.length).toBeGreaterThan(0)
  expect(ahead.amounts).toEqual(at(NOW).amounts)
  expect(ahead.noAmountReason).toBeNull()
})

describe('tipping stopped by a passkey of the account', () => {
  const backupClosed = { mode: 'act', cause: 'removal' } as const

  it.each(['none', 'open', 'closing'] as const)(
    'a %s balance says so, and says nothing else',
    (status) => {
      const { backupClosed: said, ...rest } = view(
        session({ status, backupClosed })
      )
      expect(said).toEqual(backupClosed)
      expect(rest).toEqual(view(session({ status })))
    }
  )

  it.each(['none', 'open', 'closing'] as const)(
    'an open account leaves the %s view without the field',
    (status) => {
      expect(view(session({ status }))).not.toHaveProperty('backupClosed')
    }
  )

  it('only a session says so: not while loading, signed out or unread', () => {
    const closed = session({ backupClosed })
    const of = (over: Partial<Parameters<typeof balanceViewOf>[0]>) =>
      balanceViewOf({
        authLoading: false,
        signedIn: true,
        session: closed,
        outbox: [],
        device: 'ready',
        online: true,
        now: NOW,
        ...over,
      })
    expect(of({})).toHaveProperty('backupClosed', backupClosed)
    for (const over of [
      { authLoading: true },
      { signedIn: false },
      { session: undefined },
      { session: null },
    ])
      expect(of(over)).not.toHaveProperty('backupClosed')
  })
})

describe('practice grant information', () => {
  const practice = { started: true, grantsOn: true, grantWaiting: true }
  const input = {
    signedIn: true,
    authLoading: false,
    outbox: [],
    device: 'ready' as const,
    practiceKeyHere: true,
    online: true,
    now: NOW,
  }
  it.each(['none', 'closing', 'open'] as const)(
    'keeps the grant state for a %s balance',
    (status) => {
      const result = balanceViewOf({
        ...input,
        session: session({ status, practice }),
      })
      expect(result.practice).toEqual({
        ...practice,
        keyHere: status === 'open',
      })
    }
  )
  // The first practice money goes to the account's address, which may open
  // after it: until then the balance reads as none, with no address.
  it('practice money sent to an account that is not open yet is on its way, never spent', () => {
    const sent = { started: true, grantsOn: true, grantWaiting: false }
    const seen = (over: Parameters<typeof session>[0]) => {
      const balance = balanceViewOf({
        ...input,
        session: session({ practice: sent, ...over }),
      })
      return {
        waiting: balance.practice?.grantWaiting,
        bar: dockAddMoney(balance, true),
      }
    }
    const before = { status: 'none' as const, tokens: [], availableCents: 0 }
    expect({
      notOpen: seen({ ...before, accountAddress: null, wallet: null }),
      // The account is open, and its balance was closed once the gift was
      // spent and the reader's own money withdrawn: not on its way.
      closed: seen(before),
      // No practice money was sent.
      notSent: seen({
        ...before,
        accountAddress: null,
        wallet: null,
        practice: { ...sent, started: false },
      }).waiting,
    }).toEqual({
      notOpen: {
        waiting: true,
        bar: { line: 'Your practice money is on its way.' },
      },
      closed: {
        waiting: false,
        bar: {
          line: 'Your practice money is spent. Adding your own money comes later.',
        },
      },
      notSent: false,
    })
  })
  // The key the server would raise, and the key this browser holds. Id 0 is
  // an account's first key.
  it.each([
    ['the same key', 3, 3, true],
    ['the same key, id 0', 0, 0, true],
    ['another phone’s key', 3, 2, false],
    ['another phone’s key, with id 0 here', 3, 0, false],
    ['id 0 there, another here', 0, 3, false],
    ['a key here whose id is not read', 0, undefined, false],
    ['no key named by the server', undefined, 0, false],
    ['no key named, none read here', undefined, undefined, false],
  ] as const)(
    'offers practice money again only for this phone’s key: %s',
    (_, refillKeyId, practiceKeyId, here) => {
      const offered = {
        started: true,
        grantsOn: true,
        grantWaiting: false,
        giftCents: 500,
        refillFor: 'a.b.3.500',
        ...(refillKeyId === undefined ? {} : { refillKeyId }),
      }
      const view = balanceViewOf({
        ...input,
        practiceKeyId,
        session: session({ practice: offered }),
      })
      expect(view.practice?.refillFor).toBe(here ? 'a.b.3.500' : undefined)
      expect(view.practice).not.toHaveProperty('refillKeyId')
      expect(view.practice).not.toHaveProperty('giftCents')
    }
  )
  it('passes on that the first tip may start again, and with which passkey', () => {
    const practice = { started: false, grantsOn: true, grantWaiting: false }
    const none = (first?: string) =>
      balanceViewOf({
        ...input,
        session: session({
          status: 'none',
          practice: { ...practice, ...(first ? { first } : {}) },
        }),
      }).practice
    expect(none('pass-1')?.first).toBe('pass-1')
    expect(none('pass-1')).not.toHaveProperty('unopened')
    expect(none()).not.toHaveProperty('first')
  })
  it('says that the account did not open, only beside that word', () => {
    const practice = { started: false, grantsOn: true, grantWaiting: false }
    const none = (first?: string) =>
      balanceViewOf({
        ...input,
        session: session({
          status: 'none',
          accountAddress: null,
          wallet: null,
          practice: { ...practice, ...(first ? { first } : {}) },
        }),
      }).practice
    expect(none('pass-1')).toMatchObject({ first: 'pass-1', unopened: true })
    expect(none()).not.toHaveProperty('unopened')
  })
  it('offers none with no live key here, on a balance being withdrawn, or with no offer', () => {
    const offered = {
      started: true,
      grantsOn: true,
      grantWaiting: false,
      refillKeyId: 0,
      refillFor: 'a.b.0.500',
    }
    const { refillFor: _none, ...keyOnly } = offered
    for (const [why, over] of [
      ['no live key', { practiceKeyHere: false }],
      [
        'closing',
        { session: session({ status: 'closing', practice: offered }) },
      ],
      ['none', { session: session({ status: 'none', practice: offered }) }],
      ['no offer', { session: session({ practice: keyOnly }) }],
    ] as const) {
      const view = balanceViewOf({
        ...input,
        practiceKeyId: 0,
        session: session({ practice: offered }),
        ...over,
      })
      expect(view.practice, why).toBeTruthy()
      expect(view.practice, why).not.toHaveProperty('refillFor')
    }
  })
  // The server offers practice money with a new key too: this phone takes it
  // where its own key cannot.
  describe('the offer that comes with a new key', () => {
    const refillNew = { refillFor: 'a.new.500', signedInUntil: NOW + 60_000 }
    const both = {
      started: true,
      grantsOn: true,
      grantWaiting: false,
      refillKeyId: 3,
      refillFor: 'a.b.3.500',
      refillNew,
    }
    const seen = (
      phone: {
        practiceKeyHere?: boolean
        practiceKeyId?: number
        practiceKeyMissing?: boolean
      },
      offered: Partial<typeof both> = both,
      status: 'none' | 'closing' | 'open' = 'open'
    ) => {
      const { practice: p } = balanceViewOf({
        ...input,
        practiceKeyHere: false,
        ...phone,
        session: session({
          status,
          practice: { ...practice, grantWaiting: false, ...offered },
        }),
      })
      return { refillFor: p?.refillFor, refillNew: p?.refillNew }
    }
    const { refillKeyId: _id, refillFor: _for, ...newOnly } = both

    it('never beside the one that raises the key this phone holds', () => {
      expect(seen({ practiceKeyHere: true, practiceKeyId: 3 })).toEqual({
        refillFor: 'a.b.3.500',
        refillNew: undefined,
      })
    })
    it.each([
      ['no key here', { practiceKeyMissing: true }, both],
      ['an older key here', { practiceKeyHere: true, practiceKeyId: 2 }, both],
      ['a full key here', { practiceKeyHere: true, practiceKeyId: 3 }, newOnly],
    ])('on a phone with %s', (_, phone, offered) => {
      expect(seen(phone, offered)).toEqual({ refillFor: undefined, refillNew })
    })
    it.each([
      ['the keys here are not read', {}, both, 'open'],
      [
        'the id of the key here is not read',
        { practiceKeyHere: true },
        both,
        'open',
      ],
      [
        'the server makes none',
        { practiceKeyMissing: true },
        { refillFor: 'x' },
        'open',
      ],
      [
        'the balance is being withdrawn',
        { practiceKeyMissing: true },
        both,
        'closing',
      ],
      ['there is no balance', { practiceKeyMissing: true }, both, 'none'],
    ] as const)('and none while %s', (_, phone, offered, status) => {
      expect(seen(phone, offered, status)).toEqual({
        refillFor: undefined,
        refillNew: undefined,
      })
    })
  })
  it('drops an earlier grant state during authentication and after sign-out', () => {
    const prior = session({ practice })
    expect(
      balanceViewOf({ ...input, authLoading: true, session: prior }).practice
    ).toBeUndefined()
    expect(
      balanceViewOf({ ...input, signedIn: false, session: prior }).practice
    ).toBeUndefined()
  })
})

describe('money arithmetic matches the server', () => {
  it('converts cents and base units exactly as prepare and the session do', () => {
    for (const cents of [1, 4, 99, 100, 101, 333, 500])
      for (const price of [0.3475, 0.1, 1, 0.123456])
        expect(centsToBaseUnits(cents, price)).toBe(
          centsToStroops(cents, price)
        )
    for (const base of [
      BigInt(0),
      BigInt(1),
      BigInt(28_776_978),
      BigInt(10_000_000_000),
    ])
      for (const price of [0.3475, 1])
        expect(baseUnitsToCents(base, price)).toBe(
          centsFromBaseUnits(base, price)
        )
  })

  it('marks converted figures as converted and stored ones as not', () => {
    // Spendable is converted from the token at today's price: the view says
    // so, and its text follows the one style constant.
    const available = view(session()).available!
    expect(available).toMatchObject({ cents: 695, converted: true })
    expect(available.display).toBe(
      formatMoney(695, { converted: true, convertedStyle: CONVERTED_STYLE })
    )
    expect(view(session()).exact).toEqual({
      token: 'XLM',
      available: '200000000',
    })
    // A tip's cents are stored at tip time: exact on the button and rows.
    expect(money(25).display).toBe('$0.25')
    expect(tipLabel({ phase: 'idle' }, money(25), true)).toBe(
      'Tip this line $0.25'
    )
  })

  it('shows exact dollars and the exact token amount', () => {
    expect(formatMoney(97.5)).toBe('$0.975')
    expect(formatMoney(123456)).toBe('$1,234.56')
    expect(formatTokenAmount('28776978')).toBe('2.8776978 XLM')
    expect(formatTokenAmount('10000000')).toBe('1 XLM')
    expect(formatTokenAmount('975')).toBe('0.0000975 XLM')
  })
})

describe('tip control state machine', () => {
  const ready = { online: true, available: money(695), unavailable: null }

  it('sends at once on a tap and says Sent only after acceptance', () => {
    const tap = onTap({ phase: 'idle' }, 100, ready, 'r1')
    expect(tap).toEqual({
      send: true,
      phase: { phase: 'sending', requestId: 'r1', amount: tipAmount(100) },
    })
    expect(tipLabel(tap.phase, money(100), true)).toBe('Sending $1')
    // The runtime has no answer yet: still sending.
    expect(onJob(tap.phase, { status: 'sending' })).toBe(tap.phase)
    const sent = onJob(tap.phase, { status: 'sent' })
    expect(sent).toEqual({
      phase: 'sent',
      requestId: 'r1',
      amount: tipAmount(100),
    })
    expect(tipLabel(sent, money(100), true)).toBe('Sent $1')
  })

  it('ignores a second tap while a tip is in flight (double tap)', () => {
    const sending: TipPhase = {
      phase: 'sending',
      requestId: 'r1',
      amount: money(100),
    }
    expect(onTap(sending, 100, ready, 'r2')).toEqual({
      send: false,
      phase: sending,
    })
  })

  it('refuses offline and over the balance before anything is sent', () => {
    expect(
      onTap({ phase: 'idle' }, 100, { ...ready, online: false }, 'r1')
    ).toEqual({
      send: false,
      phase: { phase: 'offline', amount: tipAmount(100) },
    })
    expect(onTap({ phase: 'idle' }, 800, ready, 'r1')).toEqual({
      send: false,
      phase: {
        phase: 'needs-funds',
        amount: tipAmount(800),
        available: money(695),
      },
    })
    expect(
      onTap({ phase: 'idle' }, 100, { ...ready, unavailable: 'device' }, 'r1')
        .send
    ).toBe(false)
  })

  it('reports a refusal as failed, with nothing charged', () => {
    const sending: TipPhase = {
      phase: 'sending',
      requestId: 'r1',
      amount: money(300),
    }
    const failed = onJob(sending, {
      status: 'failed',
      code: 'TAB_OVER_BALANCE',
    })
    expect(failed).toEqual({
      phase: 'failed',
      code: 'TAB_OVER_BALANCE',
      amount: money(300),
      requestId: 'r1',
    })
    expect(tipLabel(failed, money(300), true)).toBe('Try again')
    // A tap after a failure sends a new tip.
    expect(onTap(failed, 300, ready, 'r2').send).toBe(true)
  })

  it('labels the article and the passage controls', () => {
    expect(tipLabel({ phase: 'idle' }, money(300), false)).toBe('Tip $3')
    expect(tipLabel({ phase: 'idle' }, money(150), true)).toBe(
      'Tip this line $1.50'
    )
  })
})

describe('optimistic balance and reconciliation', () => {
  it('takes a tip off spendable at once, and never twice once the server lists it', () => {
    const before = view(session())
    const tip = outboxEntry('r1', 100)
    const during = view(session(), [tip])
    expect(during.available!.cents).toBe(
      baseUnitsToCents(BigInt(200_000_000) - BigInt(tip.estimate), PRICE)
    )
    expect(during.pending!.cents).toBe(100)
    expect(
      before.available!.cents - during.available!.cents
    ).toBeGreaterThanOrEqual(99)
    // The server accepted: its own figures include the tip, the entry is ignored.
    const accepted = session({
      tokens: [
        {
          token: 'xlm',
          contractId: 'C',
          confirmed: '200000000',
          outstanding: tip.estimate,
          available: (BigInt(200_000_000) - BigInt(tip.estimate)).toString(),
          availableCents: 0,
          gift: '0',
          pots: {
            gift: { available: '0', availableCents: 0, converted: true },
            own: {
              available: (
                BigInt(200_000_000) - BigInt(tip.estimate)
              ).toString(),
              availableCents: 0,
              converted: true,
            },
          },
        },
      ],
      pendingCents: 100,
      recentRequestIds: ['r1'],
    })
    const after = view(accepted, [tip])
    expect(after.available).toEqual(during.available)
    expect(after.pending!.cents).toBe(100)
  })

  it('keeps one entry per request id: one Sending row, one reservation, the signed submit kept', () => {
    const data = new Map<string, string>()
    const outbox = createOutbox(
      {
        getItem: (k) => data.get(k) ?? null,
        setItem: (k, v) => void data.set(k, v),
      },
      () => NOW
    )
    const tip = outboxEntry('r1', 100)
    outbox.put(tip)
    const submit = {
      prepareId: 'p1',
      receipt: {
        amount: tip.estimate,
        articleId: 'a1',
        clientRef: 'r1',
        contentHash: 'cc',
        cumulativeAfter: tip.estimate,
        highlightId: null,
        seq: 1,
      },
      signature: 'sig-1',
    }
    outbox.update('r1', { submit })
    // The same tip put again (a retry of the same tap): still one tip.
    outbox.put(tip)
    const entries = outbox.list('u1')
    expect(entries).toHaveLength(1)
    expect(entries[0]!.submit).toEqual(submit)
    const items = readerItemsOf({
      entries: [],
      outbox: entries,
      session: session(),
      now: NOW,
    })
    expect(items.filter((i) => i.status === 'sending')).toHaveLength(1)
    expect(view(session(), entries).available).toEqual(
      view(session(), [tip]).available
    )
    expect(view(session(), entries).pending!.cents).toBe(100)
  })

  it('a signed submit stays with the press that signed it: a later press of that tip starts with none', () => {
    const data = new Map<string, string>()
    const outbox = createOutbox(
      {
        getItem: (k) => data.get(k) ?? null,
        setItem: (k, v) => void data.set(k, v),
      },
      () => NOW
    )
    const at = { steady: null, wall: NOW }
    const by = (id: string) => ({
      ...outboxEntry('r1', 100),
      press: {
        ...{ id, seen: null, waited: false, down: at },
        ...{ names: [], madeAt: at },
      },
    })
    const submit = { prepareId: 'p1' } as unknown as OutboxEntry['submit']
    outbox.put(by('one'))
    outbox.update('r1', { submit })
    outbox.put(by('one'))
    expect(outbox.list('u1')).toMatchObject([{ submit }])
    outbox.put(by('two'))
    expect(outbox.list('u1')).toEqual([by('two')])
  })

  it('offers ladder amounts within every limit, never the raw ceiling', () => {
    expect(view(session()).amounts.map((m) => m.cents)).toEqual([
      100, 200, 300, 500,
    ])
    const capped = view(
      session({
        limits: {
          perTipCents: 63, // 5 XLM at a low price
          dailyCents: 2000,
          acceptedDay: '2026-11-27',
          acceptedTodayCents: 0,
          minTipCents: 4,
          quickTipMaxCents: 500,
          defaultTipCents: 100,
        },
      })
    )
    expect(capped.amounts.map((m) => m.cents)).toEqual([10, 25, 50])
    expect(capped.noAmountReason).toBeNull()
  })

  it('lists an unanswered tip as Sending, once, until the server lists it', () => {
    const tip = outboxEntry('r1', 100)
    const sending = readerItemsOf({
      entries: [],
      outbox: [tip],
      session: session(),
      now: NOW,
    })
    expect(sending.map((i) => [i.status, i.amount.display])).toEqual([
      ['sending', '$1.00'],
    ])
    const server: ActivityEntry = {
      id: 'receipt-1',
      requestId: 'r1',
      role: 'reader',
      counterparty: { name: 'Ada', username: 'ada' },
      article: {
        id: 'article-1',
        title: 'On Writing',
        slug: 'on-writing',
        authorUsername: 'ada',
      },
      passage: 'A line worth a dollar.',
      amountCents: 100,
      netCents: 97.5,
      paidCents: 0,
      paidNetCents: 0,
      feeCents: 2.5,
      unpaidCents: 100,
      unpaidNetCents: 97.5,
      state: 'accepted',
      notPaidReason: null,
      at: NOW - 500,
      txHash: null,
      baseUnits: { token: 'XLM', gross: tip.estimate, net: '0' },
    }
    const listed = readerItemsOf({
      entries: [server],
      outbox: [tip],
      session: session(),
      now: NOW,
    })
    expect(listed.map((i) => [i.id, i.status])).toEqual([['receipt-1', 'sent']])
  })

  it('never returns a figure that was not read', () => {
    for (const v of [view(undefined), view(null)]) {
      expect(v.available).toBeNull()
      expect(v.pending).toBeNull()
      expect(v.amounts).toEqual([])
    }
    // A confirmed account with no balance is a real zero.
    // No balance is held: an exact zero, not a conversion.
    expect(view(session({ status: 'none' })).available).toMatchObject({
      cents: 0,
      converted: false,
    })
    const loading = earningsViewOf({
      signedIn: true,
      earnings: undefined,
      now: NOW,
    })
    expect(loading).toMatchObject({
      status: 'loading',
      pending: null,
      available: null,
      collected: null,
      counts: null,
    })
  })

  it('is signed out without a session and empty without a balance', () => {
    expect(view(null).status).toBe('signed-out')
    expect(view(undefined).status).toBe('loading')
    expect(view(session({ status: 'none' })).status).toBe('none')
  })
})

describe('the outbox is per user and survives a reload', () => {
  it('lists only the signed-in user’s entries, from the same storage', () => {
    const data = new Map<string, string>()
    const store = {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
    }
    const page1 = createOutbox(store, () => NOW)
    page1.put({ ...outboxEntry('a1', 100), userId: 'user-a' })
    page1.put({ ...outboxEntry('b1', 100), userId: 'user-b' })
    // A reload: a new outbox over the same storage.
    const page2 = createOutbox(store, () => NOW)
    expect(page2.list('user-a').map((e) => e.requestId)).toEqual(['a1'])
    expect(page2.list('user-b').map((e) => e.requestId)).toEqual(['b1'])
    page2.remove('a1')
    expect(createOutbox(store, () => NOW).list('user-a')).toEqual([])
  })

  it('falls back to memory when storage is blocked', () => {
    const blocked = {
      getItem: () => {
        throw new Error('SecurityError')
      },
      setItem: () => {
        throw new Error('SecurityError')
      },
    }
    const outbox = createOutbox(blocked, () => NOW)
    outbox.put(outboxEntry('m1', 100))
    expect(outbox.list('u1').map((e) => e.requestId)).toEqual(['m1'])
  })
})

describe('the tip ladder', () => {
  const bounds = {
    minCents: 4,
    perTipCents: 500,
    dailyLeftCents: 2000,
    spendableCents: 10_000,
  }
  const offered = (o: Partial<typeof bounds>) => tipChoices({ ...bounds, ...o })

  it('offers the largest four that fit every bound, ascending', () => {
    expect(offered({})).toEqual({ amounts: [100, 200, 300, 500], reason: null })
    expect(offered({ perTipCents: 63 }).amounts).toEqual([10, 25, 50])
    expect(offered({ spendableCents: 30 }).amounts).toEqual([10, 25])
    expect(offered({ dailyLeftCents: 12 }).amounts).toEqual([10])
    expect(offered({ minCents: 11, perTipCents: 63 }).amounts).toEqual([25, 50])
  })

  it('says why when nothing fits, with no amount offered', () => {
    expect(offered({ perTipCents: 9 })).toEqual({ amounts: [], reason: 'cap' })
    expect(offered({ minCents: 600 })).toEqual({ amounts: [], reason: 'cap' })
    expect(offered({ dailyLeftCents: 5 })).toEqual({
      amounts: [],
      reason: 'daily',
    })
    expect(offered({ spendableCents: 9 })).toEqual({
      amounts: [],
      reason: 'balance',
    })
  })

  it('defaults to $1 when it fits, else the smallest offered amount', () => {
    expect(defaultChoice([100, 200, 300, 500])).toBe(100)
    expect(defaultChoice([10, 25, 50])).toBe(10)
    expect(defaultChoice([])).toBeNull()
  })

  it('never raises the reader’s choice as the bounds move', () => {
    const chosen = 300
    const steps = [
      { amounts: [100, 200, 300, 500], expect: 300 },
      { amounts: [10, 25, 50], expect: 50 }, // the price rose: cap 63 cents
      { amounts: [10, 25], expect: 25 }, // spendable 30 cents
      { amounts: [10], expect: 10 }, // daily remainder 12 cents
      { amounts: [25, 50], expect: 50 }, // minimum above 10 cents
      { amounts: [], expect: null }, // nothing fits
      { amounts: [100, 200, 300, 500], expect: 300 }, // larger again: stays
    ]
    for (const step of steps) {
      const shown = effectiveChoice(chosen, step.amounts)
      expect(shown).toBe(step.expect)
      if (shown !== null) expect(shown <= chosen).toBe(true)
    }
    // A reader who never chose gets the default, not the largest.
    expect(effectiveChoice(null, [10, 25, 50])).toBe(10)
    // A choice below every offered amount is not raised: none is shown.
    expect(effectiveChoice(10, [25, 50])).toBeNull()
    expect(effectiveChoice(25, [100, 200])).toBeNull()
  })
})

describe('the limit of the day ends by the clock, with no new answer', () => {
  // $19.50 of the $20 went on 27 November. The page keeps the one answer it
  // has, and only the time moves.
  const spent = session({
    limits: { ...session().limits!, acceptedTodayCents: 1950 },
  })
  const at = (now: number) => {
    const v = balanceViewOf({
      authLoading: false,
      signedIn: true,
      session: spent,
      outbox: [],
      device: 'ready',
      online: true,
      now,
    })
    return [v.limits?.dailyLeft.cents, v.amounts.map((a) => a.cents)]
  }
  const MIDNIGHT = Date.UTC(2026, 10, 28)

  it('until 00:00 UTC only the rest of the day is offered', () => {
    expect(at(NOW)).toEqual([50, [10, 25, 50]])
    expect(at(MIDNIGHT - 1)).toEqual([50, [10, 25, 50]])
  })

  it('from 00:00 UTC the whole day is there again', () => {
    expect(at(MIDNIGHT)).toEqual([2000, [100, 200, 300, 500]])
  })

  it('a day whose money is all spent says so, and is over at 00:00 UTC', () => {
    const all = session({
      limits: { ...session().limits!, acceptedTodayCents: 2000 },
    })
    const of = (now: number) =>
      balanceViewOf({
        authLoading: false,
        signedIn: true,
        session: all,
        outbox: [],
        device: 'ready',
        online: true,
        now,
      }).noAmountReason
    expect(of(MIDNIGHT - 1)).toBe('daily')
    expect(of(MIDNIGHT)).toBeNull()
  })
})

describe('the figure while tips are paused by the price', () => {
  it('is drawn at the remembered price, never at one this device refuses to sign at', () => {
    const tripled = session({
      prices: [{ token: 'xlm', usd: PRICE * 3, at: NOW }],
    })
    const at = (usd: number) => baseUnitsToCents(BigInt(200_000_000), usd)
    // Not paused: the session's price, as before.
    expect(view(tripled).available?.cents).toBe(at(PRICE * 3))
    // Paused: the remembered price.
    const paused = balanceViewOf({
      authLoading: false,
      signedIn: true,
      session: tripled,
      outbox: [],
      device: 'ready',
      online: true,
      now: NOW,
      pausedPriceUsd: PRICE,
    })
    expect(paused.available?.cents).toBe(at(PRICE))
  })
})

// @vitest-environment happy-dom
/**
 * A receipt that stays open while its tip moves on: it says what the list
 * under it says now, not what was true when it opened. A list that has no
 * answer for a moment takes nothing back, and another tip changes nothing.
 */
import {
  act,
  createElement as h,
  useSyncExternalStore,
  type ReactNode,
} from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Receipt from '@/components/pocket/sheets/Receipt'
import { formatMoney, formatTokenAmount, money } from '@/lib/payments/money'
import type { OutboxEntry } from '@/lib/payments/outbox'
import type { ActivityItem } from '@/lib/payments/types'
import {
  activityItemOf,
  sendingItemOf,
  type ActivityEntry,
} from '@/lib/payments/views'
import { paymentsStore } from '@/lib/payments/store'
import { shellRuntime } from '@/lib/payments/runtime'
import {
  PocketSourceContext,
  unwiredSource,
  type PocketSource,
} from '@/lib/pocket/source'
import { SheetLayer } from '@/shell/SheetLayer'
import { sheetStack } from '@/shell/sheetStack'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('convex/react', () => ({}))
vi.mock('@/components/pocket/pocket.css', () => ({}))
vi.mock('@/components/payments/supporter.css', () => ({}))
vi.mock('@/lib/pocket/liveSource', () => ({ liveSource: {} }))

const NOW = 1_800_000_000_000
type Role = 'reader' | 'writer'

/** A $1.00 tip on one side, accepted or arrived. */
function tip(
  role: Role,
  state: ActivityEntry['state'],
  id = 'receipt-1',
  requestId = 'r1'
): ActivityItem {
  const arrived = state === 'on-chain'
  return activityItemOf(
    {
      id,
      requestId,
      role,
      counterparty:
        role === 'writer'
          ? { name: 'A reader', username: null }
          : { name: 'Theo Park', username: 'theo' },
      article: {
        id: 'article-1',
        title: 'Leave It Overnight',
        slug: 'l',
        authorUsername: 'theo',
      },
      passage: 'It came with the house.',
      amountCents: 100,
      netCents: 97.5,
      paidCents: arrived ? 100 : 0,
      paidNetCents: arrived ? 97.5 : 0,
      feeCents: 2.5,
      unpaidCents: arrived ? 0 : 100,
      unpaidNetCents: arrived ? 0 : 97.5,
      state,
      notPaidReason: null,
      at: NOW - 1_000,
      txHash: arrived ? 'f'.repeat(64) : null,
      baseUnits: { token: 'XLM', gross: '10000000', net: '9750000' },
    },
    NOW
  )
}

/** The same tip before the server answered: another id, the same request. */
const sending = (waiting = false) =>
  sendingItemOf(
    {
      requestId: 'r1',
      articleId: 'article-1',
      passage: { text: 'It came with the house.' },
      amountCents: 100,
      createdAt: NOW - 2_000,
      meta: {
        articleTitle: 'Leave It Overnight',
        writerName: 'Theo Park',
        href: '/theo/l',
      },
      ...(waiting ? { waiting: true } : {}),
    } as unknown as OutboxEntry,
    NOW
  )

/** What each list holds now. */
let lists: Record<Role, ActivityItem[]>
const listeners = new Set<() => void>()
const subscribe = (changed: () => void) => {
  listeners.add(changed)
  return () => listeners.delete(changed)
}
/** A balance that a tip can go out from. */
const balance = {
  ...unwiredSource.useBalance(),
  status: 'ready' as const,
  device: 'ready' as const,
  deviceReady: true,
  limits: {
    perTip: money(500),
    dailyLeft: money(2_000),
    minTip: money(4),
    defaultTip: money(100),
  },
  settlement: { enabled: true, expectedWithinMs: 60_000 },
}
const source = {
  ...unwiredSource,
  useBalance: () => balance,
  format: {
    money: (cents: number) => formatMoney(cents),
    token: (base: string) => formatTokenAmount(base),
  },
  useActivity: (role: Role) => ({
    status: 'ready' as const,
    items: useSyncExternalStore(subscribe, () => lists[role]),
    canLoadMore: false,
    loadMore: () => {},
  }),
}

let host: HTMLElement
let unmount = () => {}
beforeEach(() => {
  lists = { reader: [], writer: [] }
  host = document.body.appendChild(document.createElement('div'))
})
afterEach(() => {
  act(() => unmount())
  host.remove()
})

/** Draws `children` with the balance's answers from `answers`. */
function draw(children: ReactNode, answers: PocketSource = source) {
  const root = createRoot(host)
  unmount = () => root.unmount()
  const show = (next: ReactNode) =>
    act(() =>
      root.render(h(PocketSourceContext.Provider, { value: answers }, next))
    )
  show(children)
  return show
}
const receipt = (item: ActivityItem) =>
  h(Receipt, { props: { item }, close: () => {} })
/** Opens the receipt from a row that shows `item`, as the row does. */
function open(item: ActivityItem) {
  lists = { ...lists, [item.role]: [item] }
  return draw(receipt(item))
}
const listed = (role: Role, items: ActivityItem[]) =>
  act(() => {
    lists = { ...lists, [role]: items }
    listeners.forEach((changed) => changed())
  })
const fact = (label: string) =>
  [...host.querySelectorAll('dt')].find((dt) => dt.textContent === label)
    ?.nextElementSibling?.textContent ?? null
const said = () => host.textContent ?? ''

describe('a receipt left open', () => {
  for (const role of ['reader', 'writer'] as const) {
    it(`says that the tip arrived when it does, on the ${role}’s side`, () => {
      open(tip(role, 'accepted'))
      expect(fact('Status')).toBe('On its way')
      listed(role, [tip(role, 'on-chain')])
      expect(fact('Status')).toBe('Arrived')
      expect(said()).toContain(
        role === 'reader' ? 'It reached the writer.' : 'Arrived in your'
      )
      expect(said()).not.toContain('on its way')
      // The public record is the reader's own, once there is one.
      expect(fact('Public record') !== null).toBe(role === 'reader')
    })
  }

  it('goes from sending to accepted, although the server’s row has its own id', () => {
    open(sending())
    expect(fact('Status')).toBe('Sending')
    expect(fact('Writer’s share')).toBeNull()
    listed('reader', [tip('reader', 'accepted')])
    expect(fact('Status')).toBe('On its way')
    expect(fact('Writer’s share')).toBe('$0.975, after Quilltip’s $0.025')
    listed('reader', [tip('reader', 'on-chain')])
    expect(fact('Status')).toBe('Arrived')
  })

  it('no longer offers to send a tip that went meanwhile', () => {
    open(sending(true))
    expect(host.querySelector('button')?.textContent).toBe('Send $1')
    listed('reader', [tip('reader', 'accepted')])
    expect(host.querySelector('button')).toBeNull()
  })

  it('takes nothing back while the list has no answer', () => {
    open(tip('reader', 'accepted'))
    listed('reader', [tip('reader', 'on-chain')])
    listed('reader', [])
    expect(fact('Status')).toBe('Arrived')
  })

  it('is not changed by another tip, or by the other side’s list', () => {
    open(tip('reader', 'accepted'))
    listed('reader', [
      tip('reader', 'on-chain', 'receipt-2', 'r2'),
      tip('reader', 'accepted'),
    ])
    listed('writer', [tip('writer', 'on-chain')])
    expect(fact('Status')).toBe('On its way')
  })

  it('does not take one writer’s tip for another when neither names its request', () => {
    open(tip('writer', 'accepted'))
    listed('writer', [tip('writer', 'on-chain', 'receipt-2')])
    expect(fact('Status')).toBe('On its way')
  })
})

describe('one receipt after another', () => {
  const later = () => tip('reader', 'accepted', 'receipt-2', 'r2')

  it('shows the tip it is given next, before any list holds that one', () => {
    const show = open(tip('reader', 'accepted'))
    listed('reader', [tip('reader', 'on-chain')])
    listed('reader', [])
    expect(fact('Status')).toBe('Arrived')
    show(receipt(later()))
    expect(fact('Status')).toBe('On its way')
    listed('reader', [tip('reader', 'on-chain', 'receipt-2', 'r2')])
    expect(fact('Status')).toBe('Arrived')
    // And back: the first one starts from what it is opened with.
    listed('reader', [])
    show(receipt(tip('reader', 'accepted')))
    expect(fact('Status')).toBe('On its way')
  })

  it('keeps the two sides of one tip apart', () => {
    const show = open(tip('reader', 'accepted'))
    listed('reader', [tip('reader', 'on-chain')])
    listed('reader', [])
    show(receipt(tip('writer', 'accepted')))
    expect(fact('Status')).toBe('On its way')
    expect(said()).not.toContain('Theo Park')
  })

  it('opens as a sheet of its own each time, also while the last one leaves', async () => {
    const show = draw(null)
    const layer = () =>
      show(h(SheetLayer, { entries: sheetStack.get(), wide: false }))
    const stop = sheetStack.subscribe(layer)
    const statuses = () =>
      [...host.ownerDocument.querySelectorAll('dt')]
        .filter((dt) => dt.textContent === 'Status')
        .map((dt) => dt.nextElementSibling?.textContent)
    try {
      act(
        () =>
          void sheetStack.open('pocket-receipt', {
            item: tip('reader', 'on-chain'),
          })
      )
      await vi.waitFor(() => expect(statuses()).toEqual(['Arrived']), 5_000)
      act(() => sheetStack.close('pocket-receipt'))
      act(() => void sheetStack.open('pocket-receipt', { item: later() }))
      await vi.waitFor(() => expect(statuses().at(-1)).toBe('On its way'))
      expect(new Set(sheetStack.get().map((entry) => entry.key)).size).toBe(2)
      await vi.waitFor(() => expect(statuses()).toEqual(['On its way']))
    } finally {
      stop()
      act(() => sheetStack.closeAll())
    }
  })
})

describe('the words a receipt quotes', () => {
  for (const role of ['reader', 'writer'] as const)
    it(`are all of them, where the list shortens them, on the ${role}’s side`, () => {
      const passage = 'It came with the…'
      open({ ...tip(role, 'on-chain'), passage })
      expect(host.querySelector('blockquote')?.textContent).toBe(passage)
      listed(role, [
        {
          ...tip(role, 'on-chain'),
          passage,
          passageWhole: 'It came with the house.',
        },
      ])
      expect(host.querySelector('blockquote')?.textContent).toBe(
        'It came with the house.'
      )
    })
})

describe('the writer’s list under a receipt', () => {
  const watching = () => paymentsStore.get().watches.writer
  const live = { ...source, useActivity: shellRuntime.useActivity }

  it('is read while a writer’s receipt is open, and given back when it closes', () => {
    expect(watching()).toBe(0)
    const show = draw(receipt(tip('writer', 'accepted')), live)
    expect(watching()).toBe(1)
    show(null)
    expect(watching()).toBe(0)
  })

  it('is not read for a tip the person sent, nor kept from the receipt before', () => {
    const show = draw(receipt(tip('writer', 'accepted')), live)
    show(receipt(tip('reader', 'accepted')))
    expect(watching()).toBe(0)
  })
})

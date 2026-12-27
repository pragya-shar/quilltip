// @vitest-environment happy-dom
/**
 * A receipt that stays open while its tip moves on: it says what the list
 * under it says now, not what was true when it opened. A list that has no
 * answer for a moment takes nothing back, and another tip changes nothing.
 */
import { act, createElement as h, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Receipt from '@/components/pocket/sheets/Receipt'
import { formatMoney, formatTokenAmount } from '@/lib/payments/money'
import type { OutboxEntry } from '@/lib/payments/outbox'
import type { ActivityItem } from '@/lib/payments/types'
import {
  activityItemOf,
  sendingItemOf,
  type ActivityEntry,
} from '@/lib/payments/views'
import { PocketSourceContext, unwiredSource } from '@/lib/pocket/source'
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
const source = {
  ...unwiredSource,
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

/** Opens the receipt from a row that shows `item`, as the row does. */
function open(item: ActivityItem) {
  lists = { ...lists, [item.role]: [item] }
  const root = createRoot(host)
  unmount = () => root.unmount()
  act(() =>
    root.render(
      h(
        PocketSourceContext.Provider,
        { value: source },
        h(Receipt, { props: { item }, close: () => {} })
      )
    )
  )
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

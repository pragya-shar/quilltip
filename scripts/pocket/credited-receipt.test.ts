// @vitest-environment happy-dom
// The receipt and the row of a tip on a text that Quilltip put up itself:
// who is paid (Quilltip) stands apart from who wrote it, no share of it is
// called a writer's, and the exact amount and the public record stay. With no
// credit both read as they always did.
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import Receipt from '@/components/pocket/sheets/Receipt'
import { PocketActivityRow } from '@/components/pocket/PocketActivityRow'
import { rowWords } from '@/components/pocket/copy'
import { PocketSourceContext, unwiredSource } from '@/lib/pocket/source'
import { activityItemOf, type ActivityEntry } from '@/lib/payments/views'
import type { ActivityItem } from '@/lib/pocket/types'
import { formatMoney } from '@/lib/payments/money'

vi.mock('convex/react', () => ({}))
vi.mock('@/components/pocket/pocket.css', () => ({}))
vi.mock('@/components/payments/supporter.css', () => ({}))
vi.mock('@/lib/pocket/liveSource', () => ({ liveSource: {} }))

const NOW = 1_800_000_000_000
const HASH = 'ab'.repeat(32)
const LIBRARY = { kind: 'library', author: 'Joseph Conrad' } as const
const SAMPLE = { kind: 'sample' } as const

const entry = (over: Partial<ActivityEntry> = {}): ActivityEntry => ({
  id: 'receipt-1',
  requestId: 'r1',
  role: 'reader',
  counterparty: { name: 'Camila Nakamura', username: 'camila' },
  article: {
    id: 'article-1',
    title: 'Landfalls',
    slug: 'landfalls',
    authorUsername: 'camila',
  },
  passage: 'The sea is the same.',
  amountCents: 100,
  netCents: 97.5,
  paidCents: 100,
  paidNetCents: 97.5,
  feeCents: 2.5,
  unpaidCents: 0,
  unpaidNetCents: 0,
  state: 'on-chain',
  notPaidReason: null,
  at: NOW - 1_000,
  txHash: HASH,
  baseUnits: { token: 'XLM', gross: '10000000', net: '9750000' },
  ...over,
})
/** As the server lists a tip on a credited text. */
const credited = (
  credit: NonNullable<ActivityEntry['credit']>,
  over: Partial<ActivityEntry> = {}
) =>
  entry({
    counterparty: { name: 'Quilltip', username: null },
    credit,
    ...over,
  })

/** Which tips a supporter number was asked for. */
const asked: (string | null)[] = []
const source = {
  ...unwiredSource,
  format: { ...unwiredSource.format, money: (n: number) => formatMoney(n) },
  useSupporterNumber: (requestId: string | null) => {
    asked.push(requestId)
    return requestId ? 5 : null
  },
}
function drawn(item: ActivityItem) {
  asked.length = 0
  const host = document.createElement('div')
  const draw = (node: ReturnType<typeof h>) => {
    host.innerHTML = renderToStaticMarkup(
      h(PocketSourceContext.Provider, { value: source }, node)
    )
    return host.textContent!.replace(/\s+/g, ' ')
  }
  const receipt = draw(h(Receipt, { props: { item }, close: () => {} }))
  const link = host.querySelector(`a[href$="${HASH}"]`)
  const facts = [...host.querySelectorAll('dt')].map((dt) => dt.textContent)
  return {
    receipt,
    facts,
    record: link !== null,
    row: draw(h(PocketActivityRow, { item, now: NOW })),
  }
}
const of = (given: ActivityEntry) => drawn(activityItemOf(given, NOW))

describe('a tip on a text Quilltip put up itself', () => {
  it('a library text: Quilltip is paid, for a line by its author', () => {
    const { receipt, row, facts, record } = of(credited(LIBRARY))
    expect(receipt).toContain('to Quilltip for a line by Joseph Conrad')
    expect(receipt).toContain('It reached Quilltip.')
    expect(receipt).toContain(
      'This text is in the public domain. Tips go to Quilltip, not to the author.'
    )
    expect(receipt.match(/Joseph Conrad/g)).toHaveLength(1)
    expect(row).toContain('Quilltip')
    expect(row).not.toContain('Conrad')
    // The exact amount and the public record stay; the shares go.
    expect(facts).toEqual([
      'Status',
      'When',
      'From',
      'Exact amount',
      'Public record',
    ])
    expect(record).toBe(true)
  })

  it('the whole of a library text', () => {
    expect(of(credited(LIBRARY, { passage: null })).receipt).toContain(
      'to Quilltip for the article by Joseph Conrad'
    )
  })

  it('a sample names nobody but Quilltip', () => {
    const line = of(credited(SAMPLE)).receipt
    expect(line).toContain('to Quilltip for this line')
    expect(line).toContain('Tips go to Quilltip.')
    expect(line).not.toContain('public domain')
    expect(of(credited(SAMPLE, { passage: null })).receipt).toContain(
      'to Quilltip for the article'
    )
  })

  it('has no writer to support, and no number is asked for', () => {
    expect(of(credited(LIBRARY)).receipt).not.toMatch(/supporter/i)
    expect(asked).toEqual([null])
    expect(of(entry()).receipt).toMatch(/supporter 5/)
    expect(asked).toEqual(['r1'])
  })

  // Every state a tip can be in, on its row and its receipt.
  const states: [string, Partial<ActivityEntry>][] = [
    ['on its way', { state: 'accepted', txHash: null, at: NOW - 1_000 }],
    ['late', { state: 'accepted', txHash: null, at: NOW - 9 * 86_400_000 }],
    ['arrived', {}],
    [
      'waiting for the balance',
      { state: 'not-paid', notPaidReason: 'shortfall', paidCents: 0 },
    ],
    [
      'paid in part, the rest waits',
      {
        state: 'not-paid',
        notPaidReason: 'shortfall',
        paidCents: 40,
        unpaidCents: 60,
      },
    ],
    [
      'paid in part, the rest is back',
      {
        state: 'not-paid',
        notPaidReason: 'expired',
        paidCents: 40,
        unpaidCents: 60,
      },
    ],
    [
      'did not complete',
      { state: 'not-paid', notPaidReason: 'rejected', paidCents: 0 },
    ],
  ]
  for (const [state, over] of states)
    it(`never speaks of a writer: ${state}`, () => {
      for (const credit of [LIBRARY, SAMPLE]) {
        const item = activityItemOf(credited(credit, over), NOW)
        const { receipt, row } = drawn(item)
        for (const words of [receipt, row, rowWords(item).long])
          expect(words).not.toMatch(/writer|2\.5%|97\.5|Camila/i)
        expect(receipt).toContain('Tips go to Quilltip')
      }
    })
})

describe('a tip on its writer’s own article', () => {
  it('reads as it did', () => {
    const { receipt, facts, record } = of(entry())
    expect(receipt).toContain('to Camila Nakamura for this line')
    expect(receipt).toContain('It reached the writer.')
    expect(receipt).not.toMatch(/public domain|Tips go to/)
    expect(facts).toEqual([
      'Status',
      'When',
      'From',
      'Writer’s share',
      'Exact amount',
      'Public record',
    ])
    expect(record).toBe(true)
    expect(of(entry({ passage: null })).receipt).toContain(
      'to Camila Nakamura for the article'
    )
  })
  it('and its item holds no credit at all', () => {
    expect(activityItemOf(entry(), NOW)).not.toHaveProperty('credit')
  })
})

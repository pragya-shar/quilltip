// @vitest-environment happy-dom
// Balance's receipt (components/pocket/sheets/Receipt.tsx): its Status says
// what the tip's row says. "Arrived" is only for a tip that reached the
// writer, never for a part whose writer share reads $0.00.
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import Receipt from '@/components/pocket/sheets/Receipt'
import { PocketSourceContext, unwiredSource } from '@/lib/pocket/source'
import { activityItemOf, type ActivityEntry } from '@/lib/payments/views'

vi.mock('convex/react', () => ({}))
vi.mock('@/components/pocket/pocket.css', () => ({}))
vi.mock('@/components/payments/supporter.css', () => ({}))
vi.mock('@/lib/pocket/liveSource', () => ({ liveSource: {} }))

const NOW = 1_800_000_000_000

/** A writer's $1.00 tip, 10,000,000 base units, as the account reads it. */
function entry(over: Partial<ActivityEntry>): ActivityEntry {
  return {
    id: 'receipt-1',
    requestId: 'r1',
    role: 'writer',
    counterparty: { name: 'A reader', username: null },
    article: {
      id: 'article-1',
      title: 'Leave It Overnight',
      slug: 'l',
      authorUsername: 'theo',
    },
    passage: null,
    amountCents: 100,
    netCents: 97.5,
    paidCents: 0,
    paidNetCents: 0,
    feeCents: 2.5,
    unpaidCents: 100,
    unpaidNetCents: 97.5,
    state: 'not-paid',
    notPaidReason: 'expired',
    at: NOW - 1_000,
    txHash: null,
    baseUnits: { token: 'XLM', gross: '10000000', net: '9750000' },
    ...over,
  }
}

function receipt(over: Partial<ActivityEntry>) {
  const host = document.createElement('div')
  host.innerHTML = renderToStaticMarkup(
    h(
      PocketSourceContext.Provider,
      { value: unwiredSource },
      h(Receipt, {
        props: { item: activityItemOf(entry(over), NOW) },
        close: () => {},
      })
    )
  )
  const fact = (label: string) =>
    [...host.querySelectorAll('dt')].find((dt) => dt.textContent === label)
      ?.nextElementSibling?.textContent ?? null
  return { fact, text: host.textContent ?? '' }
}

describe('the receipt’s Status', () => {
  it('a part paid whose writer share reads $0.00: Paid in part, with no $0 said as arrived', () => {
    // Six base units of ten million paid, then expired.
    const shown = receipt({
      paidCents: 0.0001,
      paidNetCents: 0,
      unpaidCents: 99.9999,
      unpaidNetCents: 97.5,
    })
    expect(shown.fact('Status')).toBe('Paid in part')
    expect(shown.fact('Arrived so far')).toBeNull()
    expect(shown.text).not.toMatch(/Arrived(?! so far)/)
    expect(shown.text).not.toMatch(/\$0\.00 arrived|plus \$0/)
  })

  it('says what each row says, and Arrived only once it reached the writer', () => {
    expect(receipt({}).fact('Status')).toBe('Did not complete')
    expect(
      receipt({
        paidCents: 0.0001,
        paidNetCents: 0,
        unpaidCents: 99.9999,
        unpaidNetCents: 97.5,
        notPaidReason: 'shortfall',
      }).fact('Status')
    ).toBe('Paid in part, the rest is waiting')
    const half = receipt({
      paidCents: 50,
      paidNetCents: 48.75,
      unpaidCents: 50,
      unpaidNetCents: 48.75,
    })
    expect(half.fact('Status')).toBe('Paid in part')
    expect(half.fact('Arrived so far')).toMatch(/arrived;.*did not complete/)
    expect(
      receipt({
        state: 'on-chain',
        notPaidReason: null,
        paidCents: 100,
        paidNetCents: 97.5,
        unpaidCents: 0,
        unpaidNetCents: 0,
      }).fact('Status')
    ).toBe('Arrived')
  })
})

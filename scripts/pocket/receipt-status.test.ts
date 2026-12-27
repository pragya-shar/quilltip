// @vitest-environment happy-dom
// A writer's tip row and its receipt, rendered together with the money
// layer's own formatters: the receipt's Status says what the row says, and
// a part paid whose writer share reads $0.00 draws no figure and speaks no
// amount. "Arrived" is only for a tip that reached the writer.
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import Receipt from '@/components/pocket/sheets/Receipt'
import { PocketActivityRow } from '@/components/pocket/PocketActivityRow'
import { PocketSourceContext, unwiredSource } from '@/lib/pocket/source'
import { activityItemOf, type ActivityEntry } from '@/lib/payments/views'
import { formatMoney, formatTokenAmount } from '@/lib/payments/money'
import { NO_ASSET_NAME } from '@/lib/tokens/exact'
import { roundCents, tabShareCents } from '@/convex/lib/authorEarnings'
import { unpaidCents } from '@/convex/lib/chain/balanceFigures'

vi.mock('convex/react', () => ({}))
vi.mock('@/components/pocket/pocket.css', () => ({}))
vi.mock('@/components/payments/supporter.css', () => ({}))
vi.mock('@/lib/pocket/liveSource', () => ({ liveSource: {} }))

const NOW = 1_800_000_000_000
const GROSS = BigInt(10_000_000)

const source = {
  ...unwiredSource,
  format: {
    money: (cents: number) => formatMoney(cents),
    token: (base: string) => formatTokenAmount(base),
  },
}

/** A $1.00 tip of 10,000,000 base units, `units` of them paid, on the
 * writer's side or the reader's. */
function entry(
  units: bigint,
  reason: 'expired' | 'shortfall' | null,
  role: 'writer' | 'reader' = 'writer',
  token: ActivityEntry['baseUnits']['token'] = 'XLM'
) {
  const paidCents = roundCents(100 - unpaidCents(100, GROSS, units))
  const paidNetCents = tabShareCents(100, units, GROSS)
  const value: ActivityEntry = {
    id: 'receipt-1',
    requestId: 'r1',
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
    passage: null,
    amountCents: 100,
    netCents: 97.5,
    paidCents,
    paidNetCents,
    feeCents: 2.5,
    unpaidCents: 100 - paidCents,
    unpaidNetCents: 97.5 - paidNetCents,
    state: reason ? 'not-paid' : 'on-chain',
    notPaidReason: reason,
    at: NOW - 1_000,
    txHash: null,
    baseUnits: { token, gross: '10000000', net: '9750000' },
  }
  return value
}

function shown(
  units: bigint,
  reason: 'expired' | 'shortfall' | null,
  role: 'writer' | 'reader' = 'writer',
  token?: ActivityEntry['baseUnits']['token']
) {
  const item = activityItemOf(entry(units, reason, role, token), NOW)
  const host = document.createElement('div')
  host.innerHTML = renderToStaticMarkup(
    h(
      PocketSourceContext.Provider,
      { value: source },
      h(
        'div',
        { 'data-part': 'row' },
        h(PocketActivityRow, { item, now: NOW })
      ),
      h(Receipt, { props: { item }, close: () => {} })
    )
  )
  const row = host.querySelector('[data-part="row"]')!
  const receipt = host.querySelector('.qt-pocket__receipt')!
  const fact = (label: string) =>
    [...receipt.querySelectorAll('dt')].find((dt) => dt.textContent === label)
      ?.nextElementSibling?.textContent ?? null
  return {
    fact,
    rowFigure: row.querySelector('.qt-money__digits')?.textContent ?? null,
    rowStatus: row.querySelector('.qt-activity__status')?.textContent ?? null,
    rowLabel:
      row.querySelector('.qt-activity__link')?.getAttribute('aria-label') ?? '',
    receiptFigure:
      receipt.querySelector('.qt-money__digits')?.textContent ?? null,
    receiptText: receipt.textContent ?? '',
  }
}

/** The whole tip's share and token amount, labelled as such on a writer's
 * tip that did not arrive in full; settled tips keep their plain labels. */
function sharesIfPaidInFull(tip: ReturnType<typeof shown>) {
  expect(tip.fact('Your share if paid in full')).toBe(
    '$0.975, after Quilltip’s $0.025'
  )
  expect(tip.fact('Your share in tokens if paid in full')).toMatch(/^0\.975\b/)
  expect(tip.fact('Your share')).toBeNull()
  expect(tip.fact('Exact amount')).toBeNull()
}

describe('a writer’s tip, its row and its receipt', () => {
  for (const reason of ['expired', 'shortfall'] as const) {
    it(`six units of ten million paid, ${reason}: no $0.00 drawn or spoken, the tip as sent kept`, () => {
      const said =
        reason === 'shortfall'
          ? 'Paid in part, the rest is waiting'
          : 'Paid in part'
      const tip = shown(BigInt(6), reason)
      expect(tip.fact('Status')).toBe(said)
      expect(tip.rowStatus).toBe(said)
      expect(tip.rowFigure).toBeNull()
      expect(tip.rowLabel).toBe(`A reader, ${said}, open receipt`)
      expect(tip.receiptFigure).toBeNull()
      expect(tip.fact('Arrived so far')).toBeNull()
      expect(tip.fact('Tip as sent')).toBe('$1.00')
      expect(tip.receiptText).not.toMatch(/\$0\.00|plus \$?0\b|0 cents/)
      expect(tip.receiptText).not.toMatch(/Arrived(?! so far)/)
      sharesIfPaidInFull(tip)
    })
  }

  it('nothing paid: Did not complete, the share drawn muted as before', () => {
    const tip = shown(BigInt(0), 'expired')
    expect(tip.fact('Status')).toBe('Did not complete')
    expect(tip.rowStatus).toBe('Did not complete')
    // Its control says so too, before the figure it shows.
    expect(tip.rowLabel).toMatch(
      /^A reader, Did not complete, .*cents, open receipt$/
    )
    expect(tip.receiptFigure).not.toBeNull()
    // No share is stated for a tip that did not complete; its token
    // amount still says it is the whole tip's.
    expect(tip.fact('Your share if paid in full')).toBeNull()
    expect(tip.fact('Your share')).toBeNull()
    expect(tip.fact('Your share in tokens if paid in full')).toMatch(
      /^0\.975\b/
    )
    expect(tip.fact('Exact amount')).toBeNull()
  })

  it('half paid, expired: Paid in part, with the part that arrived drawn and spoken', () => {
    const tip = shown(BigInt(5_000_000), 'expired')
    expect(tip.fact('Status')).toBe('Paid in part')
    expect(tip.rowFigure).toMatch(/^\+\$0\.48/)
    expect(tip.rowLabel).toMatch(
      /^A reader, Paid in part, plus .*cents, open receipt$/
    )
    expect(tip.receiptFigure).toMatch(/^\$0\.48/)
    expect(tip.fact('Arrived so far')).toMatch(/arrived;.*did not complete/)
    expect(tip.fact('Tip as sent')).toBe('$1.00')
    sharesIfPaidInFull(tip)
  })

  it('half paid, waiting: its control names the status before the part that arrived, and the share is the whole tip’s', () => {
    const tip = shown(BigInt(5_000_000), 'shortfall')
    expect(tip.fact('Status')).toBe('Paid in part, the rest is waiting')
    expect(tip.rowStatus).toBe('Paid in part, the rest is waiting')
    expect(tip.rowLabel).toMatch(
      /^A reader, Paid in part, the rest is waiting, plus .*cents, open receipt$/
    )
    expect(tip.fact('Arrived so far')).toMatch(/arrived;.*is waiting$/)
    sharesIfPaidInFull(tip)
  })

  it('paid in full: Arrived, with the share', () => {
    const tip = shown(GROSS, null)
    expect(tip.fact('Status')).toBe('Arrived')
    expect(tip.rowFigure).toBe('+$0.975')
    expect(tip.receiptFigure).toBe('$0.975')
    expect(tip.fact('Tip as sent')).toBeNull()
    expect(tip.fact('Your share')).toBe('$0.975, after Quilltip’s $0.025')
    expect(tip.fact('Exact amount')).toMatch(/^0\.975\b/)
    expect(tip.fact('Your share if paid in full')).toBeNull()
    expect(tip.fact('Your share in tokens if paid in full')).toBeNull()
  })
})

/** The writer's share and the tip's token amount, labelled as the whole
 * tip's on a reader's tip that did not arrive in full. */
function readerSharesIfPaidInFull(tip: ReturnType<typeof shown>) {
  expect(tip.fact('Writer’s share if paid in full')).toBe(
    '$0.975, after Quilltip’s $0.025'
  )
  expect(tip.fact('Writer’s share')).toBeNull()
  expect(tip.fact('Tip as sent, in tokens')).toMatch(/^1\b/)
  expect(tip.fact('Exact amount')).toBeNull()
}

describe('a reader’s tip, its row and its receipt', () => {
  it('half paid, expired: the share is the whole tip’s, and says so beside what was paid', () => {
    const tip = shown(BigInt(5_000_000), 'expired', 'reader')
    expect(tip.fact('Status')).toBe('Paid in part')
    expect(tip.fact('Paid so far')).toMatch(/reached the writer;/)
    expect(tip.rowLabel).toMatch(
      /^Theo Park, Paid in part, minus .*cents, open receipt$/
    )
    readerSharesIfPaidInFull(tip)
  })

  it('half paid, waiting: its control names the status before what was paid, and the share is the whole tip’s', () => {
    const tip = shown(BigInt(5_000_000), 'shortfall', 'reader')
    expect(tip.fact('Status')).toBe('Paid in part, the rest is waiting')
    expect(tip.rowStatus).toBe('Paid in part, the rest is waiting')
    expect(tip.rowLabel).toMatch(
      /^Theo Park, Paid in part, the rest is waiting, minus .*cents, open receipt$/
    )
    expect(tip.fact('Paid so far')).toMatch(/reached the writer;.*is waiting$/)
    readerSharesIfPaidInFull(tip)
  })

  it('waiting for balance: the share is the whole tip’s', () => {
    const tip = shown(BigInt(0), 'shortfall', 'reader')
    expect(tip.fact('Status')).toBe('Waiting for balance')
    expect(tip.rowLabel).toBe('Theo Park, waiting for balance, open receipt')
    readerSharesIfPaidInFull(tip)
  })

  it('nothing paid: its control says Did not complete, and no share is stated', () => {
    const tip = shown(BigInt(0), 'expired', 'reader')
    expect(tip.rowStatus).toBe('Did not complete')
    expect(tip.rowLabel).toMatch(
      /^Theo Park, Did not complete, .*open receipt$/
    )
    expect(tip.fact('Writer’s share if paid in full')).toBeNull()
    expect(tip.fact('Writer’s share')).toBeNull()
    // Its token amount still says it is the whole tip as sent.
    expect(tip.fact('Tip as sent, in tokens')).toMatch(/^1\b/)
    expect(tip.fact('Exact amount')).toBeNull()
  })

  it('paid in full: the plain labels', () => {
    const tip = shown(GROSS, null, 'reader')
    expect(tip.fact('Writer’s share')).toBe('$0.975, after Quilltip’s $0.025')
    expect(tip.fact('Exact amount')).toMatch(/^1\b/)
    expect(tip.fact('Writer’s share if paid in full')).toBeNull()
    expect(tip.fact('Tip as sent, in tokens')).toBeNull()
    expect(tip.rowLabel).toMatch(/^Theo Park, minus .*, open receipt$/)
  })
})

describe('the exact amount of a receipt', () => {
  const exact = (
    role: 'writer' | 'reader',
    token?: ActivityEntry['baseUnits']['token']
  ) => shown(GROSS, null, role, token)

  it('names the asset the server names, on both sides', () => {
    expect(exact('reader').fact('Exact amount')).toBe('1 XLM')
    expect(exact('writer').fact('Exact amount')).toBe('0.975 XLM')
    expect(exact('reader', 'USDC').fact('Exact amount')).toBe('1 USDC')
    expect(exact('writer', 'USDC').fact('Exact amount')).toBe('0.975 USDC')
    for (const role of ['reader', 'writer'] as const)
      expect(exact(role, 'USDC').receiptText).not.toContain('XLM')
    // Also where the tip was paid in part and the label is another one.
    const part = shown(BigInt(5_000_000), 'expired', 'writer', 'USDC')
    expect(part.fact('Your share in tokens if paid in full')).toBe('0.975 USDC')
  })

  it('has no figure for an asset the server does not know, and keeps the rest', () => {
    for (const role of ['reader', 'writer'] as const) {
      const known = exact(role)
      const unknown = exact(role, null)
      expect(unknown.fact('Exact amount')).toBe(NO_ASSET_NAME)
      expect(unknown.receiptText).not.toMatch(/XLM|USDC/)
      // Only that one line differs: the dollars, share and status stay.
      expect(unknown.receiptText).toBe(
        known.receiptText.replace(known.fact('Exact amount')!, NO_ASSET_NAME)
      )
      expect(unknown.rowLabel).toBe(known.rowLabel)
    }
  })
})

// @vitest-environment node
/**
 * What the Shelf says about a tip that was not paid in full is the money
 * layer's own sentence (`statusCopy`): waiting for the balance, paid in
 * part, or back in the balance. And a Shelf that lists tip amounts says
 * once that they are testnet money.
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, test } from 'vitest'
import { TESTNET_NOTE } from '../../system/components/TestnetNote'
import { TipsSection } from '../../components/shelf/TipsSection'
import { shelfTipsOf } from '../../hooks/shelf/tips'
import { statusCopy } from '../../lib/payments/copy'
import type { ActivityItem } from '../../lib/payments/types'

const m = (cents: number) => ({
  cents,
  display: `$${(cents / 100).toFixed(2)}`,
})

/** A reader's $1.00 tip that was not paid in full, as the layer gives it. */
function notPaid(
  reason: ActivityItem['reason'],
  paidCents: number
): ActivityItem {
  return {
    id: `tip-${reason}-${paidCents}`,
    requestId: null,
    role: 'reader',
    counterparty: { name: 'Jun Park', username: 'jun' },
    article: { id: null, title: 'Against the infinite scroll', href: null },
    passage: null,
    amount: m(100),
    net: m(98),
    paid: m(paidCents),
    paidNet: m(Math.floor(paidCents * 0.975)),
    fee: m(2),
    unpaid: m(100 - paidCents),
    unpaidNet: m(98 - Math.floor(paidCents * 0.975)),
    status: 'not-paid',
    reason,
    at: Date.UTC(2026, 10, 28),
    lagging: false,
    txHash: null,
    exact: null,
  } as ActivityItem
}

const render = (items: ActivityItem[]) =>
  renderToStaticMarkup(
    createElement(TipsSection, {
      view: {
        status: 'ready',
        items: shelfTipsOf(items, statusCopy),
        receiptProps: () => null,
      },
      now: Date.UTC(2026, 10, 28),
    })
  )

describe('a tip that was not paid in full', () => {
  const cases: [string, ActivityItem, RegExp][] = [
    [
      'short balance, nothing paid yet',
      notPaid('shortfall', 0),
      /Add money and it goes through/,
    ],
    [
      'paid in part, then expired',
      notPaid('expired', 40),
      /\$0\.40 was paid\. \$0\.60 is back in your balance\./,
    ],
    [
      'expired, nothing paid',
      notPaid('expired', 0),
      /Did not complete\. \$1\.00 is back in your balance\./,
    ],
  ]
  for (const [name, item, says] of cases) {
    test(`${name}: the Shelf says what the money layer says`, () => {
      const html = render([item])
      expect(html).toContain(statusCopy(item).detail!)
      expect(html).toMatch(says)
    })
  }

  test('a tip on its way or paid has no note', () => {
    const sent = { ...notPaid('expired', 0), status: 'sent', reason: null }
    expect(shelfTipsOf([sent as ActivityItem], statusCopy)[0]!.note).toBeNull()
  })

  test('a tip the person received as a writer is not listed', () => {
    const received = { ...notPaid('expired', 0), role: 'writer' }
    expect(shelfTipsOf([received as ActivityItem], statusCopy)).toEqual([])
  })
})

test('tip amounts on the Shelf come with the testnet line, once', () => {
  const html = render([notPaid('expired', 0), notPaid('shortfall', 0)])
  expect(html).toContain('$1.00')
  expect(html.split(TESTNET_NOTE)).toHaveLength(2)
})

test('a stored name or title is isolated from the words around it', () => {
  const tip = {
    ...notPaid('expired', 0),
    counterparty: { name: '\u202EJun Park', username: 'jun' },
    article: { id: null, title: '\u2067A title', href: null },
  } as ActivityItem
  const html = render([tip])
  expect(html).toContain('<bdi>\u202EJun Park</bdi>')
  expect(html).toContain('<bdi>\u2067A title</bdi>')
})

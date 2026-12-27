// @vitest-environment happy-dom
// A tip in the list of /dashboard/balance and /dashboard/earnings, opened:
// its exact amount names the asset the server names, as the receipt does.
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ActivityRow } from '../../components/payments/ActivityRow'
import type { ActivityItem } from '../../lib/payments/types'
import { activityItemOf, type ActivityEntry } from '../../lib/payments/views'
import { NO_ASSET_NAME } from '../../lib/tokens/exact'

const NOW = 1_800_000_000_000

function item(
  role: 'writer' | 'reader',
  token: ActivityEntry['baseUnits']['token']
): ActivityItem {
  return activityItemOf(
    {
      id: 'tip-1',
      requestId: 'r1',
      role,
      counterparty: { name: 'Theo Park', username: 'theo' },
      article: {
        id: 'article-1',
        title: 'Leave It Overnight',
        slug: 'l',
        authorUsername: 'theo',
      },
      passage: null,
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
      txHash: null,
      baseUnits: { token, gross: '10000000', net: '9750000' },
    },
    NOW
  )
}

let host: HTMLElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.body.appendChild(document.createElement('ul'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

/** The row's facts, opened by a press. */
function facts(tip: ActivityItem) {
  act(() => root.render(h(ActivityRow, { key: tip.role, item: tip, now: NOW })))
  const row = host.querySelector('button')!
  if (row.getAttribute('aria-expanded') !== 'true') act(() => row.click())
  return Object.fromEntries(
    [...host.querySelectorAll('dt')].map((dt) => [
      dt.textContent,
      dt.nextElementSibling?.textContent,
    ])
  )
}

describe('the exact amount in the old activity list', () => {
  it('names the asset the server names, on both sides', () => {
    expect(facts(item('reader', 'XLM'))['Exact amount']).toBe('1 XLM')
    expect(facts(item('reader', 'USDC'))['Exact amount']).toBe('1 USDC')
    expect(facts(item('writer', 'XLM'))['Exact amount']).toBe('0.975 XLM')
    expect(facts(item('writer', 'USDC'))['Exact amount']).toBe('0.975 USDC')
  })

  it('changes only that line for an asset the server does not know', () => {
    const known = facts(item('writer', 'XLM'))
    expect(facts(item('writer', null))).toEqual({
      ...known,
      'Exact amount': NO_ASSET_NAME,
    })
  })
})

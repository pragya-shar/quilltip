// @vitest-environment happy-dom
/**
 * Money in and out besides tips, below the tips: what each line says, what
 * it never says, and where it comes from (`earnings.mine`, through
 * `earningsViewOf`), for a writer and for a reader who never wrote.
 */
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MoneyMovesList } from '@/components/pocket/MoneyMovesList'
import { formatMoney, formatTokenAmount } from '@/lib/payments/money'
import { earningsViewOf, type EarningsRead } from '@/lib/payments/views'
import type { MoneyMove, MoneyMoves } from '@/lib/pocket/moves'
import { PocketSourceContext, unwiredSource } from '@/lib/pocket/source'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('convex/react', () => ({}))
vi.mock('@/lib/pocket/liveSource', () => ({ liveSource: {} }))

const NOW = 1_800_000_000_000
const practice: MoneyMove = {
  id: 'p1',
  kind: 'practice',
  baseUnits: '392700000',
  token: 'XLM',
  cents: 500,
  at: NOW - 120_000,
  txHash: 'a'.repeat(64),
}
const earnings: MoneyMove = {
  id: 'e1',
  kind: 'earnings',
  baseUnits: '252992664',
  token: 'XLM',
  cents: null,
  at: null,
  txHash: 'b'.repeat(64),
}

let host: HTMLElement
let unmount = () => {}
beforeEach(() => {
  host = document.body.appendChild(document.createElement('div'))
})
afterEach(() => {
  act(() => unmount())
  host.remove()
})
function draw(moves: MoneyMoves | null | undefined) {
  const root = createRoot(host)
  unmount = () => root.unmount()
  const source = {
    ...unwiredSource,
    format: {
      money: (cents: number) => formatMoney(cents),
      token: (base: string) => formatTokenAmount(base),
    },
  }
  act(() =>
    root.render(
      h(
        PocketSourceContext.Provider,
        { value: source },
        h(MoneyMovesList, { moves, level: 3, now: NOW })
      )
    )
  )
  return [...host.querySelectorAll('li')].map((li) => li.textContent ?? '')
}

describe('money in and out besides tips', () => {
  it('says what came, exactly, when, and in the dollars it was given in', () => {
    const [line] = draw({ newest: [practice], more: false })
    expect(line).toContain('Practice money')
    expect(line).toContain('39.27 XLM')
    expect(line).toContain('$5')
    expect(line).toContain('2 min ago')
    expect(host.querySelector('a')?.href).toBe(
      `https://stellar.expert/explorer/testnet/tx/${practice.txHash}`
    )
  })

  it('states a withdrawal in its own asset, with no dollars and no day it does not know', () => {
    const [line] = draw({ newest: [earnings], more: false })
    expect(line).toContain('Earnings withdrawn')
    expect(line).toContain('25.2992664 XLM to your wallet')
    expect(line).not.toContain('$')
    expect(host.querySelector('.qt-activity__time')).toBeNull()
    draw({ newest: [{ ...earnings, token: 'USDC' }], more: false })
    expect(host.textContent).toContain('25.2992664 USDC to your wallet')
  })

  it('says no amount for an asset nobody here knows', () => {
    const [line] = draw({ newest: [{ ...earnings, token: null }], more: false })
    expect(line).toContain('Quilltip does not know this asset.')
    expect(line).not.toMatch(/XLM|to your wallet/)
  })

  it('says when older ones are left out, and only then', () => {
    draw({ newest: [practice], more: false })
    expect(host.textContent).not.toContain('Older ones')
    act(() => unmount())
    draw({ newest: [practice], more: true })
    expect(host.textContent).toContain('Older ones are not listed here.')
  })

  it('draws nothing at all for no money, no answer, or only kinds it has no words for', () => {
    for (const moves of [
      null,
      undefined,
      { newest: [], more: false },
      { newest: [{ ...practice, kind: 'toString' }], more: false },
    ]) {
      expect(draw(moves)).toEqual([])
      expect(host.textContent).toBe('')
      act(() => unmount())
    }
  })
})

describe('where the list comes from', () => {
  const moves = { newest: [practice], more: false }
  const view = (answer: object | null | undefined) =>
    earningsViewOf({
      signedIn: true,
      earnings: answer as EarningsRead | undefined,
      entries: [],
      now: NOW,
    }).moves

  it('reaches a reader who never wrote as well as a writer', () => {
    expect(view({ isWriter: false, moves })).toBe(moves)
    expect(
      view({ isWriter: true, moves, baseUnits: {}, oldestPendingAt: null })
    ).toBe(moves)
  })

  it('is null from a server that does not list it, and absent while there is no answer', () => {
    expect(view({ isWriter: false })).toBeNull()
    expect(view(undefined)).toBeUndefined()
    expect(view(null)).toBeUndefined()
  })
})

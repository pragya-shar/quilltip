// @vitest-environment happy-dom
/**
 * Money in and out besides tips, below the tips: what each line says, what
 * it never says, and where it comes from (`earnings.mine`, through
 * `earningsViewOf`), for a writer and for a reader who never wrote.
 */
import { act, createElement as h, type ReactElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MoneyMovesList } from '@/components/pocket/MoneyMovesList'
import { MoneyNotListed } from '@/components/pocket/MoneyNotListed'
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
/** Drawn for a passkey account, unless the test says another (null: not
 * known yet). */
function draw(
  moves: MoneyMoves | null | undefined,
  passkey: boolean | null = true
) {
  show(h(MoneyMovesList, { moves, level: 3, now: NOW }), passkey)
  return [...host.querySelectorAll('li')].map((li) => li.textContent ?? '')
}
function show(what: ReactElement, passkey: boolean | null) {
  const root = createRoot(host)
  unmount = () => root.unmount()
  const source = {
    ...unwiredSource,
    usePasskeyAccount: () => passkey,
    format: {
      money: (cents: number) => formatMoney(cents),
      token: (base: string) => formatTokenAmount(base),
    },
  }
  act(() =>
    root.render(h(PocketSourceContext.Provider, { value: source }, what))
  )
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

describe('the money that no record lists yet', () => {
  const LINE =
    'Money you add from your wallet, or withdraw from your balance, is not listed here yet.'
  const none: MoneyMoves = { newest: [], more: false }

  it('is said to an account a wallet funds: alone with no rows, under the rows otherwise', () => {
    for (const moves of [none, null]) {
      expect(draw(moves, false)).toEqual([])
      expect(host.textContent).toBe(LINE)
      expect(host.querySelectorAll('h3, svg, a, button')).toHaveLength(0)
      act(() => unmount())
    }
    expect(
      draw({ newest: [practice, earnings], more: true }, false)
    ).toHaveLength(2)
    const fine = [...host.querySelectorAll('section > p')]
    expect(fine.map((p) => p.textContent)).toEqual([
      'Older ones are not listed here.',
      LINE,
    ])
    expect(fine[1]!.children).toHaveLength(0)
  })

  it('is not said to a passkey account, nor before the account or the money is known', () => {
    for (const [moves, passkey] of [
      [none, true],
      [{ newest: [practice], more: false }, true],
      [none, null],
      [undefined, false],
    ] as const) {
      draw(moves as MoneyMoves | undefined, passkey)
      expect(host.textContent).not.toContain('not listed')
      act(() => unmount())
    }
  })

  it('and a row of that same money never stand together', () => {
    // A list that draws neither kind has the line; one that draws either
    // has none.
    for (const [drawn, says] of [
      [[], LINE],
      [['practice', 'earnings'], LINE],
      [['practice', 'earnings', 'added'], ''],
      [['practice', 'earnings', 'withdrawn'], ''],
    ] as const) {
      show(h(MoneyNotListed, { drawn }), false)
      expect(host.textContent).toBe(says)
      act(() => unmount())
    }
    // On the screen, for whatever this page draws of a server's rows.
    for (const kind of ['added', 'withdrawn']) {
      const rows = draw(
        { newest: [{ ...earnings, id: kind, kind }], more: false },
        false
      )
      const both = rows.length > 0 && host.textContent!.includes(LINE)
      expect(both).toBe(false)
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

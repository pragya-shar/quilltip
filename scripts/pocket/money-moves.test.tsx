// @vitest-environment happy-dom
/**
 * Money in and out besides tips, below the tips: what each line says, what
 * it never says, and where it comes from (`earnings.mine`, through
 * `earningsViewOf`), for a writer and for a reader who never wrote.
 */
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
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
const toWallet: MoneyMove = { ...earnings, id: 'e2', to: 'wallet' }
const toPasskey: MoneyMove = { ...earnings, id: 'e3', to: 'passkey' }

let host: HTMLElement
let root: Root | null = null
const unmount = () => {
  root?.unmount()
  root = null
}
beforeEach(() => {
  host = document.body.appendChild(document.createElement('div'))
})
afterEach(() => {
  act(unmount)
  host.remove()
})
/** Draws the list, or draws it again with other moves while it is open. */
function draw(moves: MoneyMoves | null | undefined) {
  const source = {
    ...unwiredSource,
    // Never asked: each payment says itself where it went.
    usePasskeyAccount: () => {
      throw new Error('asked for the account of now')
    },
    format: {
      money: (cents: number) => formatMoney(cents),
      token: (base: string) => formatTokenAmount(base),
    },
  }
  root ??= createRoot(host)
  act(() =>
    root!.render(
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
    const [line] = draw({ newest: [toWallet], more: false })
    expect(line).toContain('Earnings withdrawn')
    expect(line).toContain('25.2992664 XLM to your wallet')
    expect(line).not.toContain('$')
    expect(host.querySelector('.qt-activity__time')).toBeNull()
    draw({ newest: [{ ...toWallet, token: 'USDC' }], more: false })
    expect(host.textContent).toContain('25.2992664 USDC to your wallet')
  })

  it('says for each payment of earnings what it did and where that one went', () => {
    const says = [
      [toPasskey, 'Earnings paid', 'to your passkey account'],
      [toWallet, 'Earnings withdrawn', 'to your wallet'],
      // A record or a server that does not say: no kind is named.
      [earnings, 'Earnings paid', 'to you'],
    ] as const
    const rows = draw({
      newest: [...says.map(([move]) => move), practice],
      more: false,
    })
    for (const [n, [, name, way]] of says.entries()) {
      expect(rows[n]).toContain(name)
      expect(rows[n]).toContain(
        `25.2992664 XLM ${way}Public record of ${name.toLowerCase()}, 25.2992664 XLM`
      )
    }
    expect(rows[3]).toContain('Practice money')
  })

  it('says no amount for an asset nobody here knows', () => {
    const [line] = draw({ newest: [{ ...toWallet, token: null }], more: false })
    expect(line).toContain('Quilltip does not know this asset.')
    expect(line).not.toMatch(/XLM|to your wallet/)
  })

  it('says when older ones are left out, and only then', () => {
    draw({ newest: [practice], more: false })
    expect(host.textContent).not.toContain('Older ones')
    act(unmount)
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
      act(unmount)
    }
  })
})

describe('a person’s own money in and out', () => {
  const added = { ...earnings, id: 'a1', kind: 'added', at: NOW - 120_000 }
  const withdrawn = { ...added, id: 'w1', kind: 'withdrawn' }

  it('says the way it went, exactly, when, with its public record and no dollars', () => {
    const rows = draw({ newest: [withdrawn, added], more: false })
    expect(rows).toHaveLength(2)
    expect(rows[0]).toContain('Balance withdrawn')
    expect(rows[0]).toContain('25.2992664 XLM to your wallet')
    expect(rows[1]).toContain('Money added')
    expect(rows[1]).toContain('25.2992664 XLM from your wallet')
    for (const row of rows) {
      expect(row).toContain('2 min ago')
      expect(row).not.toContain('$')
    }
    expect([...host.querySelectorAll('a')].map((a) => a.textContent)).toEqual([
      'Public record of balance withdrawn, 25.2992664 XLM (opens another site)',
      'Public record of money added, 25.2992664 XLM (opens another site)',
    ])
  })

  it('names no way for an asset nobody here knows', () => {
    const [row] = draw({ newest: [{ ...added, token: null }], more: false })
    expect(row).toContain('Quilltip does not know this asset.')
    expect(row).not.toMatch(/XLM|from your wallet/)
  })

  const LINE = 'Some money that came into your balance is not listed here.'

  it('says that some is not listed only where the server says so: under the rows, or alone', () => {
    for (const moves of [
      null,
      undefined,
      { newest: [added], more: true },
      { newest: [added], more: false, unlisted: false },
      { newest: [], more: false, unlisted: false },
    ]) {
      draw(moves)
      expect(host.textContent).not.toContain(LINE)
      act(unmount)
    }
    draw({ newest: [added], more: true, unlisted: true })
    const fine = [...host.querySelectorAll('section > p')]
    expect(fine.map((p) => p.textContent)).toEqual([
      'Older ones are not listed here.',
      LINE,
    ])
    expect(fine[1]!.children).toHaveLength(0)
    act(unmount)
    expect(draw({ newest: [], more: false, unlisted: true })).toEqual([])
    expect(host.textContent).toBe(LINE)
    expect(host.querySelectorAll('h3, svg, a, button')).toHaveLength(0)
  })

  it('keeps that line as it was while the server cannot tell, and adds none to an open list', () => {
    const says = (unlisted: boolean | null | undefined) => {
      draw({ newest: [added], more: false, unlisted })
      return host.textContent!.includes(LINE)
    }
    // Cannot be told yet, then told; then not for a moment, as after a tip.
    expect([null, true, null, undefined, true].map(says)).toEqual([
      false,
      true,
      true,
      true,
      true,
    ])
    // Its record came: it goes, and does not come back in the same list.
    expect([false, null, true].map(says)).toEqual([false, false, false])
    // Another list, as after another sign-in, starts from nothing.
    draw(undefined)
    expect([null, true].map(says)).toEqual([false, true])
  })
})

describe('where the list comes from', () => {
  const moves = { newest: [practice], more: false }
  const view = (answer: object | null | undefined) =>
    earningsViewOf({
      signedIn: true,
      earnings: answer as EarningsRead | undefined,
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

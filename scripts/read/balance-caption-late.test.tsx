// @vitest-environment happy-dom
/**
 * The bar's balance line takes its figure after the page
 * (components/read/BalanceCaption.tsx loads shell/balanceFigure.ts). Until
 * the figure's code is here, and for good if it does not load, the amount
 * shows as plain text with the figure's "≈" for a converted value, and the
 * button opens the balance. Once the full line is drawn it never goes back
 * to the plain one.
 */
import { act, type ComponentType } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MoneyValue } from '@/system/money/figure'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('@/components/read/balanceCaption.css', () => ({}))
const open = vi.fn()
vi.mock('@/shell/sheetStack', () => ({ sheetStack: { open } }))

type Caption = ComponentType<{ available: MoneyValue | null }>

/** The figure's code, held until the test lets it arrive, or refused. */
function figureCode() {
  let arrive!: () => void
  let refuse!: () => void
  const gate = new Promise<void>((resolve, reject) => {
    arrive = resolve
    refuse = () => reject(new Error('chunk did not load'))
  })
  vi.doMock('@/shell/balanceFigure', async () => {
    await gate
    return vi.importActual('@/shell/balanceFigure')
  })
  return { arrive, refuse }
}

/** A fresh caption module: no figure code kept from an earlier test. */
async function freshCaption(): Promise<Caption> {
  vi.resetModules()
  return (await import('@/components/read/BalanceCaption')).BalanceCaption
}

const exact: MoneyValue = {
  cents: 1840,
  display: '$18.40',
  spoken: '18 dollars 40',
}
const converted: MoneyValue = {
  cents: 1840,
  display: '$18.40',
  converted: true,
  spoken: 'about 18 dollars 40',
}

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  open.mockClear()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.doUnmock('@/shell/balanceFigure')
})

const button = () =>
  host.querySelector<HTMLButtonElement>('.qt-balance-caption__open')!
/** The plain line's amount, or null once the figure is drawn. */
const plain = () =>
  host.querySelector('.qt-balance-caption__plain .qt-money__figure')
    ?.textContent ?? null
/** The plain line's words beside the amount. */
const plainWords = () =>
  host.querySelector('.qt-balance-caption__plain .qt-money__label')
    ?.textContent ?? null
/** The figure itself, drawn by its loaded code. */
const full = () =>
  host.querySelector('.qt-money:not(.qt-balance-caption__plain)')

/** Lets settled imports and their state updates through. */
async function settle() {
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)))
}

/** Waits for the figure's code to be drawn. React applies the update when
 * an act scope ends, so each look ends one. */
async function drawn() {
  await vi.waitFor(
    async () => {
      await settle()
      if (!full()) throw new Error('the full line is not drawn yet')
    },
    { timeout: 2000 }
  )
}

describe('before the figure is here', () => {
  it('shows the amount as plain text, with the "≈" for a converted value, and "Balance" with none', async () => {
    figureCode()
    const BalanceCaption = await freshCaption()
    const seen: Record<string, string | null> = {}
    for (const [name, value] of [
      ['exact', exact],
      ['converted', converted],
      ['marked by the money layer', { ...exact, display: '≈ $18.40' }],
      ['none', null],
    ] as const) {
      act(() => root.render(<BalanceCaption available={value} />))
      seen[name] = plain()
      expect(full(), name).toBeNull()
    }
    expect(seen).toEqual({
      exact: '$18.40',
      converted: '≈$18.40',
      'marked by the money layer': '≈$18.40',
      none: 'Balance',
    })
  })

  it('draws the figure\'s words beside a value, and none beside "Balance"', async () => {
    figureCode()
    const BalanceCaption = await freshCaption()
    const words: Record<string, string | null> = {}
    for (const [name, value] of [
      ['exact', exact],
      ['converted', converted],
      ['none', null],
    ] as const) {
      act(() => root.render(<BalanceCaption available={value} />))
      words[name] = plainWords()
    }
    expect(words).toEqual({
      exact: 'ready to tip',
      converted: 'ready to tip',
      none: null,
    })
  })

  it('keeps the spoken label and opens the balance', async () => {
    figureCode()
    const BalanceCaption = await freshCaption()
    act(() => root.render(<BalanceCaption available={converted} />))
    expect(button().getAttribute('aria-label')).toBe(
      'about 18 dollars 40 ready to tip. Open balance'
    )
    act(() => button().click())
    expect(open).toHaveBeenCalledWith('pocket')
  })
})

describe('when the figure arrives', () => {
  it('draws the full line in place of the plain amount, the same "≈" in it', async () => {
    const code = figureCode()
    const BalanceCaption = await freshCaption()
    act(() => root.render(<BalanceCaption available={converted} />))
    expect({ plain: plain(), words: plainWords() }).toEqual({
      plain: '≈$18.40',
      words: 'ready to tip',
    })
    code.arrive()
    await drawn()
    expect({
      plain: plain(),
      figure: full()?.querySelector('.qt-money__digits')?.textContent,
      words: full()?.querySelector('.qt-money__label')?.textContent,
    }).toEqual({ plain: null, figure: '≈$18.40', words: 'ready to tip' })
  })
})

/** A node's structure as drawn, every child node in its place: an element
 * by tag and attributes (classes without the plain line's own marker), a
 * text node by its text, any other node by its type. `hidden` keeps the
 * visually hidden words out: the figure has them and the plain line does
 * not (the button's label names it in both states). */
type Shape =
  | { tag: string; attrs: string[]; kids: Shape[] }
  | { text: string }
  | { node: number }
function shape(node: Node, hidden: 'keep' | 'drop'): Shape {
  if (node.nodeType === Node.TEXT_NODE) return { text: node.nodeValue ?? '' }
  if (!(node instanceof Element)) return { node: node.nodeType }
  const kids = [...node.childNodes]
    .filter(
      (kid) =>
        hidden === 'keep' ||
        !(
          kid instanceof Element && kid.classList.contains('qt-visually-hidden')
        )
    )
    .map((kid) => shape(kid, hidden))
  const attrs = [...node.attributes]
    .map((a) =>
      a.name === 'class'
        ? `class=${a.value.replace(/\s*qt-balance-caption__plain/, '')}`
        : `${a.name}=${a.value}`
    )
    .sort()
  return { tag: node.tagName, attrs, kids }
}

describe("the plain line is the figure's markup", () => {
  it('draws the same nodes, classes, attributes and text as the figure for the same value', async () => {
    const cases = [
      ['exact', exact],
      ['converted', converted],
      ['under a dollar', { cents: 50, display: '$0.50' }],
      ['whole dollars', { cents: 500, display: '$5' }],
      ['signed', { cents: -240, display: '−$2.40' }],
      ['a display the figure cannot read', { cents: 1, display: 'abc' }],
      ['none', null],
    ] as const
    const differ: string[] = []
    for (const [name, value] of cases) {
      const code = figureCode()
      const BalanceCaption = await freshCaption()
      act(() => root.render(<BalanceCaption available={value} />))
      const before = shape(
        host.querySelector('.qt-balance-caption__plain')!,
        'keep'
      )
      code.arrive()
      await drawn()
      const after = shape(full()!, 'drop')
      if (JSON.stringify(before) !== JSON.stringify(after))
        differ.push(
          `${name}: ${JSON.stringify(before)} != ${JSON.stringify(after)}`
        )
      act(() => root.unmount())
      root = createRoot(host)
      vi.doUnmock('@/shell/balanceFigure')
    }
    expect(differ).toEqual([])
  })
})

describe('when the figure does not load', () => {
  it('keeps the plain amount, and the button still opens the balance', async () => {
    const code = figureCode()
    const BalanceCaption = await freshCaption()
    act(() => root.render(<BalanceCaption available={exact} />))
    // The caption takes the refusal: nothing is left unhandled.
    const unhandled: unknown[] = []
    const take = (reason: unknown) => unhandled.push(reason)
    process.on('unhandledRejection', take)
    code.refuse()
    await settle()
    process.off('unhandledRejection', take)
    expect({ plain: plain(), full: full(), unhandled }).toEqual({
      plain: '$18.40',
      full: null,
      unhandled: [],
    })
    act(() => button().click())
    expect(open).toHaveBeenCalledWith('pocket')
    expect(button().getAttribute('aria-label')).toBe(
      '18 dollars 40 ready to tip. Open balance'
    )
  })
})

describe('once the full line is drawn', () => {
  it('never goes back to the plain amount: a new value, no value, or a caption drawn again', async () => {
    const code = figureCode()
    const BalanceCaption = await freshCaption()
    act(() => root.render(<BalanceCaption available={converted} />))
    code.arrive()
    await drawn()
    const states: string[] = []
    const look = (step: string) =>
      states.push(`${step}: ${plain() === null && full() ? 'full' : 'plain'}`)
    act(() => root.render(<BalanceCaption available={converted} />))
    look('again')
    act(() =>
      root.render(
        <BalanceCaption available={{ ...exact, display: '$17.40' }} />
      )
    )
    look('new value')
    act(() => root.render(<BalanceCaption available={null} />))
    look('no value')
    // A caption drawn again in the same page: the full line at its first
    // draw, before any import could answer.
    act(() => root.unmount())
    root = createRoot(host)
    act(() => root.render(<BalanceCaption available={converted} />))
    look('drawn again')
    expect(states).toEqual([
      'again: full',
      'new value: full',
      'no value: full',
      'drawn again: full',
    ])
  })
})

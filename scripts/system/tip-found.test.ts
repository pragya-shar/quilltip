// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TipControl } from '@/system/components/TipControl'
import {
  TIP_UNCONFIRMED_WORDS,
  buttonAmount,
  pressHoldAfter,
  tipNote,
  type TipControlPhase,
} from '@/system/money/tip'
import { phaseAfterReceipt } from '@/system/money/tipReceipt'
import { phaseAfterFailure } from '@/system/money/tipOutcome'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

// A receipt found for a tip's reference that is not the tip chosen: on Jo's
// article, a receipt for $2 to Mara. Nothing may say it was sent to Jo.
const three = { cents: 300, display: '$3.00', short: '$3' }
const two = { cents: 200, display: '$2.00', short: '$2' }
const intent = { cents: 300, writer: 'w-jo', target: 'a-jo' }
const mara = {
  amount: two,
  writer: 'w-mara',
  target: 'a-twenty-grams',
  writerName: 'Mara',
  targetLabel: '“Twenty grams”',
}
let root: Root
let host: HTMLDivElement
let sent: number

beforeEach(() => {
  vi.useFakeTimers()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  sent = 0
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})

let balanceOpened = 0
const render = (state: TipControlPhase) =>
  act(() =>
    root.render(
      createElement(TipControl, {
        state,
        amount: three,
        amounts: [three],
        onAmountChange: () => {},
        onTip: () => {
          sent++
        },
        onOpenBalance: () => {
          balanceOpened++
        },
        recipient: 'Jo Bell',
      })
    )
  )
// Everything a screen reader can read, hidden text included.
const allText = () => host.textContent ?? ''

describe('a previous tip found for this reference', () => {
  it('only a matching receipt is Sent; another is its own phase', () => {
    expect(
      phaseAfterReceipt(intent, {
        ...mara,
        amount: three,
        writer: 'w-jo',
        target: 'a-jo',
      }).phase
    ).toBe('sent')
    expect(phaseAfterReceipt(intent, mara).phase).toBe('found')
    // Another line of the same article is another target: not Sent here.
    expect(
      phaseAfterReceipt(intent, {
        ...mara,
        amount: three,
        writer: 'w-jo',
        target: 'a-jo-line-4',
      }).phase
    ).toBe('found')
  })

  it('says what the receipt is, from its own facts, and never Sent to this writer', () => {
    render({ phase: 'idle' })
    render(phaseAfterReceipt(intent, mara))
    const note = host.querySelector('.qt-tip__note')!
    expect(note.textContent).toBe(
      'Previous tip found: $2 to Mara, for “Twenty grams”. Nothing more was sent.'
    )
    expect(note.textContent).not.toContain('Jo')
    expect(allText()).not.toMatch(/Sent/)
    expect(allText()).not.toMatch(/\$2 to Jo/)
    // No success check: the nib is the tip's, not Sent's.
    expect(host.querySelector('[data-status]')).toBeNull()
  })

  it('a new tip takes a fresh press, after the hold', () => {
    render({ phase: 'checking', amount: three })
    render(phaseAfterReceipt(intent, mara))
    const button = () =>
      [...host.querySelectorAll('button')].find((b) =>
        /^Tip/.test(b.textContent ?? '')
      )!
    // The tap that was already on its way does nothing.
    act(() => button().click())
    expect(sent).toBe(0)
    act(() => vi.advanceTimersByTime(600))
    act(() => button().click())
    expect(sent).toBe(1)
  })
})

describe('a tip that is not known', () => {
  it('stays inert, says nothing about money, and a new tip takes a fresh press', () => {
    render({ phase: 'idle' })
    render(phaseAfterFailure('ERROR', three))
    expect(allText()).toContain('Checking your tip')
    expect(allText()).not.toMatch(/not charged|back in your balance/)
    const button = () =>
      [...host.querySelectorAll('button, [data-status]')].find((b) =>
        /Checking|^Tip/.test(b.textContent ?? '')
      ) as HTMLElement
    act(() => button().click())
    expect(sent).toBe(0)
    // The page forgets it (a reload): the usual button, with no promise.
    render({ phase: 'idle' })
    expect(allText()).not.toMatch(/not charged|back in your balance/)
    // The tap that was on its way does nothing; a fresh one tips.
    act(() => button().click())
    expect(sent).toBe(0)
    act(() => vi.advanceTimersByTime(600))
    act(() => button().click())
    expect(sent).toBe(1)
  })
})

describe('a tip that could not be confirmed here', () => {
  const unconfirmed: TipControlPhase = { phase: 'unconfirmed', amount: three }

  it('has its note and the usual amount, with no word about money', () => {
    expect(tipNote(unconfirmed)).toBe(TIP_UNCONFIRMED_WORDS)
    expect(TIP_UNCONFIRMED_WORDS).not.toMatch(/charged|Sent|back in your/)
    expect(buttonAmount(unconfirmed, two)).toBe(two)
    expect(pressHoldAfter('unconfirmed')).toBe(500)
  })

  it('opens Balance from the main button, never a tip; "Tip $3 again" is the separate choice', () => {
    balanceOpened = 0
    let again = 0
    act(() =>
      root.render(
        createElement(TipControl, {
          state: { phase: 'checking', amount: three },
          amount: three,
          amounts: [three],
          onAmountChange: () => {},
          onTip: () => {
            sent++
          },
          onShowBalance: () => {
            balanceOpened++
          },
          onTipAgain: () => {
            again++
          },
          recipient: 'Jo Bell',
        })
      )
    )
    act(() =>
      root.render(
        createElement(TipControl, {
          state: unconfirmed,
          amount: three,
          amounts: [three],
          onAmountChange: () => {},
          onTip: () => {
            sent++
          },
          onShowBalance: () => {
            balanceOpened++
          },
          onTipAgain: () => {
            again++
          },
          recipient: 'Jo Bell',
        })
      )
    )
    const note = host.querySelector('.qt-tip__note') as HTMLElement
    expect(note.textContent).toBe(TIP_UNCONFIRMED_WORDS)
    expect(document.activeElement).toBe(note)
    expect(allText()).not.toMatch(/not charged|Sent/)
    const byText = (t: RegExp) =>
      [...host.querySelectorAll('button')].find((b) =>
        t.test(b.textContent ?? '')
      )!
    // A tap already on its way when the state came does nothing.
    act(() => byText(/^Open Balance/).click())
    expect(balanceOpened).toBe(0)
    act(() => vi.advanceTimersByTime(600))
    act(() => byText(/^Open Balance/).click())
    expect(balanceOpened).toBe(1)
    expect(sent).toBe(0)
    act(() => byText(/^Tip \$3 again$/).click())
    expect(again).toBe(1)
    expect(sent).toBe(0)
  })
})

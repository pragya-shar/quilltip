// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TipControl } from '@/system/components/TipControl'
import { phaseAfterReceipt, type TipControlPhase } from '@/system/money/tip'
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

// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TipControl } from '@/system/components/TipControl'
import { phaseUntilKnown, type TipControlPhase } from '@/system/money/tip'
import { phaseShown } from '@/system/money/tipNote'
import { TIP_OUTCOMES, tipOutcome } from '@/system/money/tipOutcome'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

// The documented wiring passes the money layer's phase as is
// (`state={controller.state}`). Its `failed` phase carries a code, and
// only a confirmed refusal may say the reader was not charged.
const three = { cents: 300, display: '$3.00', short: '$3' }
const NOT_CHARGED = 'You were not charged.'
let root: Root
let host: HTMLDivElement
let pressed: number

beforeEach(() => {
  vi.useFakeTimers()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  pressed = 0
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})

// The control loads the outcome table with the first coded failure.
const render = async (state: TipControlPhase) => {
  draw(state)
  await act(async () => {
    await vi.dynamicImportSettled()
  })
}
const draw = (state: TipControlPhase) =>
  act(() =>
    root.render(
      createElement(TipControl, {
        state,
        amount: three,
        amounts: [three],
        onAmountChange: () => {},
        onTip: () => {
          pressed++
        },
        recipient: 'Jo Bell',
      })
    )
  )
const allText = () => host.textContent ?? ''

describe("the money layer's failed phase, passed as is", () => {
  it.each(['UNCONFIRMED', 'ERROR', 'EXPIRED', 'UNAUTHENTICATED', 'NO_ROW'])(
    '%s reads as checking: no "not charged", no Try again',
    async (code) => {
      await render({ phase: 'failed', code, amount: three })
      expect(allText()).not.toContain(NOT_CHARGED)
      expect(allText()).not.toContain('Try again')
      expect(allText()).toContain('Checking this tip')
      expect(host.querySelector('.qt-tip')?.getAttribute('data-phase')).toBe(
        'checking'
      )
      // Nothing it draws sends a new tip.
      for (const button of host.querySelectorAll('button'))
        act(() => button.click())
      expect(pressed).toBe(0)
    }
  )

  it('a confirmed refusal says not charged and offers Try again', async () => {
    await render({ phase: 'failed', code: 'TAB_SELF_TIP', amount: three })
    expect(allText()).toContain(NOT_CHARGED)
    // Drawn short for a phone, and heard in full.
    expect(allText()).toContain('Try again $3')
    expect(
      host.querySelector('.qt-tip__button')?.getAttribute('aria-label')
    ).toBe('Try again: tip $3')
  })

  it('a refusal that makes no promise about a charge: did not complete, never "not charged", and Try again', async () => {
    await render({ phase: 'failed', code: 'TAB_NOT_ACCEPTED', amount: three })
    expect(allText()).toContain('That tip did not complete.')
    expect(allText()).not.toContain('charged')
    expect(allText()).toContain('Try again $3')
  })

  it('one that nobody can tell the end of: only that, and a new press is free', async () => {
    await render({ phase: 'failed', code: 'OUTCOME_LOST', amount: three })
    expect(allText()).toContain('We can’t tell whether this tip was sent.')
    expect(allText()).not.toMatch(/charged|not sent|did not/)
    act(() => vi.advanceTimersByTime(2_000))
    act(() => host.querySelector<HTMLButtonElement>('.qt-tip__button')!.click())
    expect(pressed).toBe(1)
  })

  it('a failure with no code is the caller’s refusal, as before', async () => {
    await render({ phase: 'failed', amount: three })
    expect(allText()).toContain(NOT_CHARGED)
  })
})

describe('phaseShown', () => {
  it('maps every coded failure through its outcome and leaves the rest', () => {
    for (const [code, outcome] of Object.entries(TIP_OUTCOMES)) {
      const shown = phaseShown(
        { phase: 'failed', code, amount: three },
        tipOutcome
      )
      expect(shown.phase, code).toBe(
        outcome === 'refused'
          ? 'failed'
          : outcome === 'sent'
            ? 'sent'
            : 'checking'
      )
    }
    const idle: TipControlPhase = { phase: 'idle' }
    expect(phaseShown(idle, tipOutcome)).toBe(idle)
    // Before the table loads, a coded failure is not known.
    expect(phaseUntilKnown(idle, three)).toBe(idle)
    expect(
      phaseUntilKnown(
        { phase: 'failed', code: 'TAB_SELF_TIP', amount: three },
        three
      )
    ).toEqual({ phase: 'checking', amount: three })
  })

  it('maps once: a mapped refusal is drawn as is', () => {
    const once = phaseShown(
      {
        phase: 'failed',
        code: 'TAB_SELF_TIP',
        amount: three,
      },
      tipOutcome
    )
    expect(phaseShown(once, tipOutcome)).toEqual(once)
  })
})

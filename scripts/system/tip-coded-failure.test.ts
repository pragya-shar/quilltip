// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TipControl } from '@/system/components/TipControl'
import { phaseShown, type TipControlPhase } from '@/system/money/tip'
import { TIP_OUTCOMES } from '@/system/money/tipOutcome'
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

const render = (state: TipControlPhase) =>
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
        onNotNow: () => {},
        recipient: 'Jo Bell',
      })
    )
  )
const allText = () => host.textContent ?? ''

describe("the money layer's failed phase, passed as is", () => {
  it.each(['UNCONFIRMED', 'ERROR', 'EXPIRED', 'UNAUTHENTICATED', 'NO_ROW'])(
    '%s reads as checking: no "not charged", no Try again',
    (code) => {
      render({ phase: 'failed', code, amount: three })
      expect(allText()).not.toContain(NOT_CHARGED)
      expect(allText()).not.toContain('Try again')
      expect(allText()).toContain('Checking your tip')
      expect(host.querySelector('.qt-tip')?.getAttribute('data-phase')).toBe(
        'checking'
      )
      // Nothing it draws sends a new tip.
      for (const button of host.querySelectorAll('button'))
        act(() => button.click())
      expect(pressed).toBe(0)
    }
  )

  it('a confirmed refusal says not charged and offers Try again', () => {
    render({ phase: 'failed', code: 'TAB_SELF_TIP', amount: three })
    expect(allText()).toContain(NOT_CHARGED)
    expect(allText()).toContain('Try again: tip')
  })

  it('a failure with no code is the caller’s refusal, as before', () => {
    render({ phase: 'failed', amount: three })
    expect(allText()).toContain(NOT_CHARGED)
  })
})

describe('phaseShown', () => {
  it('maps every coded failure through its outcome and leaves the rest', () => {
    for (const [code, outcome] of Object.entries(TIP_OUTCOMES)) {
      const shown = phaseShown({ phase: 'failed', code, amount: three })
      expect(shown.phase, code).toBe(
        outcome === 'refused'
          ? 'failed'
          : outcome === 'sent'
            ? 'sent'
            : 'checking'
      )
    }
    const idle: TipControlPhase = { phase: 'idle' }
    expect(phaseShown(idle)).toBe(idle)
  })

  it('maps once: a mapped refusal is drawn as is', () => {
    const once = phaseShown({
      phase: 'failed',
      code: 'TAB_SELF_TIP',
      amount: three,
    })
    expect(phaseShown(once)).toEqual(once)
  })
})

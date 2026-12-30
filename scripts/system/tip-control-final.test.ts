// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TipControl } from '@/system/components/TipControl'
import { TIP_FINAL_REFUSAL_WORDS } from '@/system/money/tipNote'
// The payment code brings the words with it.
import '@/system/money/tipOutcome'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

// A refusal no retry can change (system/money/tip.ts `final`): one way on,
// Keep reading, and the reason said once.
const one = { cents: 100, display: '$1' }

let root: Root
let host: HTMLDivElement
beforeEach(() => {
  vi.useFakeTimers()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})

function draw(
  final: boolean,
  handlers: { onTip: () => void; onLeave: () => void }
) {
  act(() =>
    root.render(
      createElement(TipControl, {
        state: final
          ? { phase: 'failed', amount: one, final: 'mismatch' }
          : { phase: 'failed', amount: one },
        amount: one,
        amounts: [one],
        onAmountChange: () => {},
        recipient: 'Mara',
        ...handlers,
      } as never)
    )
  )
  act(() => vi.advanceTimersByTime(600))
}

const buttons = () =>
  [...host.querySelectorAll('button')].map((b) => b.textContent?.trim())

describe('a refusal no retry can change', () => {
  it('offers only Keep reading, which leaves it and sends nothing', () => {
    const onTip = vi.fn()
    const onLeave = vi.fn()
    draw(true, { onTip, onLeave })
    expect(buttons()).toEqual(['Keep reading'])
    act(() => host.querySelector<HTMLButtonElement>('button')!.click())
    expect(onLeave).toHaveBeenCalledTimes(1)
    expect(onTip).not.toHaveBeenCalled()
  })

  it('says why once: in the polite status, not again as the button’s description', () => {
    draw(true, { onTip: () => {}, onLeave: () => {} })
    expect(host.querySelector('[role="status"]')?.textContent).toBe(
      TIP_FINAL_REFUSAL_WORDS
    )
    expect(host.querySelector('button')?.hasAttribute('aria-describedby')).toBe(
      false
    )
    expect(host.querySelector('.qt-tip__note')?.textContent).toBe(
      TIP_FINAL_REFUSAL_WORDS
    )
  })

  it('an ordinary refusal has one action too: Try again', () => {
    const onTip = vi.fn()
    draw(false, { onTip, onLeave: () => {} })
    expect(buttons()).toHaveLength(1)
    expect(buttons()[0]).toMatch(/^Try again/)
    expect(host.querySelector('[role="status"]')?.textContent).toBe('')
  })
})

describe('the idle button, disabled for the rest of the page view', () => {
  it('keeps its label, takes no press, and offers no amount control', () => {
    const onTip = vi.fn()
    const two = { cents: 200, display: '$2' }
    act(() =>
      root.render(
        createElement(TipControl, {
          state: { phase: 'idle' },
          amount: one,
          amounts: [one, two],
          onAmountChange: () => {},
          recipient: 'Mara Quinn',
          onTip,
          disabled: true,
        } as never)
      )
    )
    const button = host.querySelector<HTMLButtonElement>('.qt-tip__button')!
    expect(button.textContent).toContain('Tip')
    expect(button.textContent).toContain('$1')
    expect(button.getAttribute('aria-disabled')).toBe('true')
    act(() => button.click())
    expect(onTip).not.toHaveBeenCalled()
    expect(host.querySelector('input')).toBeNull()
  })
})

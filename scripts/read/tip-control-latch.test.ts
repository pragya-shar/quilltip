// @vitest-environment happy-dom
// The system's tip control on its own: one tip per press, held for 1000 ms,
// whatever the host does with the press.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TipControl } from '@/system/components/TipControl'

let root: Root
let host: HTMLElement
beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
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

describe('the control latches a press for 1000 ms', () => {
  it('two presses 50 ms apart call onTip once; a press after the latch calls it again', () => {
    const onTip = vi.fn()
    act(() =>
      root.render(
        createElement(TipControl, {
          state: { phase: 'idle' },
          amount: { cents: 100, display: '$1' },
          amounts: [{ cents: 100, display: '$1' }],
          onAmountChange: () => {},
          onTip,
          recipient: 'Tomás Reyes',
        } as never)
      )
    )
    const button = () =>
      host.querySelector<HTMLButtonElement>('button.qt-tip__button')!
    act(() => button().click())
    act(() => vi.advanceTimersByTime(50))
    act(() => button().click())
    expect(onTip).toHaveBeenCalledTimes(1)
    act(() => vi.advanceTimersByTime(1000))
    act(() => button().click())
    expect(onTip).toHaveBeenCalledTimes(2)
  })
})

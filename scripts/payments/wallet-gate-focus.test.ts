// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WalletGateState } from '../../components/payments/payment-types'

// The wallet gate's action button focuses itself on a click, before it runs
// its handler: Safari can focus the surrounding group on a pointer click, and
// the wallet picker returns focus to the element that had it when it opened.
// A click while the wallet prompt is open (busy) does nothing (#876).

vi.mock('../../components/payments/payments.css', () => ({}))

const { WalletGate } = await import('../../components/payments/WalletGate')

const DISCONNECTED: WalletGateState = { kind: 'disconnected' }

let root: Root
let host: HTMLDivElement

beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

async function renderGate(busy: boolean, onConnect: () => void) {
  await act(async () => {
    root.render(
      createElement(WalletGate, {
        state: DISCONNECTED,
        busy,
        onConnect,
        children: null,
      })
    )
  })
  const button = host.querySelector<HTMLButtonElement>('button.pay-action')
  expect(button).not.toBeNull()
  return button!
}

/** Records each focus call on `button` and lets it go through. */
function watchFocus(button: HTMLButtonElement, steps: string[]) {
  const focus = HTMLElement.prototype.focus
  return vi.spyOn(button, 'focus').mockImplementation(function (
    this: HTMLElement,
    options?: FocusOptions
  ) {
    steps.push(`focus ${JSON.stringify(options ?? {})}`)
    focus.call(this, options)
  })
}

describe('the wallet gate focuses its button on a click (#876)', () => {
  it('an active click focuses the button without scrolling, then runs the handler once', async () => {
    const steps: string[] = []
    let button: HTMLButtonElement | null = null
    const onConnect = vi.fn(() => {
      steps.push(
        `handler (button focused: ${document.activeElement === button})`
      )
    })
    button = await renderGate(false, onConnect)
    const focus = watchFocus(button, steps)

    await act(async () => button!.click())

    expect(focus).toHaveBeenCalledTimes(1)
    expect(focus).toHaveBeenCalledWith({ preventScroll: true })
    expect(onConnect).toHaveBeenCalledTimes(1)
    // Focus first: the picker the handler opens records the button as the
    // element to return focus to.
    expect(steps).toEqual([
      'focus {"preventScroll":true}',
      'handler (button focused: true)',
    ])
    expect(document.activeElement).toBe(button)
  })

  it('a click while busy neither focuses the button nor runs the handler', async () => {
    const steps: string[] = []
    const onConnect = vi.fn()
    const button = await renderGate(true, onConnect)
    expect(button.getAttribute('aria-disabled')).toBe('true')
    const focus = watchFocus(button, steps)

    await act(async () => button.click())

    expect(focus).not.toHaveBeenCalled()
    expect(onConnect).not.toHaveBeenCalled()
    expect(steps).toEqual([])
  })
})

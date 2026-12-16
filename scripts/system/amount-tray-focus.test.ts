// @vitest-environment happy-dom
import { act, createElement, useLayoutEffect, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AmountTray } from '@/system/components/AmountTray'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const money = (cents: number) => ({ cents, display: `$${cents / 100}` })

let root: Root
let host: HTMLDivElement
/** What had focus when the tray's commit ended, before any paint. */
let focusAtCommit: string | null

/** Mounted after the tray: its layout effect runs after the tray's own, in
 * the same commit and before the browser paints. */
function AtCommit() {
  useLayoutEffect(() => {
    focusAtCommit = document.activeElement?.getAttribute('role') ?? null
  }, [])
  return null
}

function Opened() {
  const anchor = useRef<HTMLElement | null>(null)
  return createElement(
    'div',
    null,
    createElement(AmountTray, {
      id: 'tray',
      amounts: [100, 200, 300].map(money) as never,
      value: money(100) as never,
      allowOther: false,
      onChange: () => {},
      onClose: () => {},
      anchor,
    }),
    createElement(AtCommit)
  )
}

beforeEach(() => {
  focusAtCommit = null
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  document.body.replaceChildren()
})

describe('the amount tray on open', () => {
  // A tray opened after its code arrived is drawn by an effect, not by the
  // press, so its own passive effects can run after it is painted. A key
  // pressed in that gap went to the amount button.
  it('has focus on the chosen amount before it is painted', () => {
    act(() => root.render(createElement(Opened)))
    expect(focusAtCommit).toBe('radio')
    expect(document.activeElement?.getAttribute('aria-checked')).toBe('true')
  })
})

// @vitest-environment happy-dom
/**
 * Where the focus is when the working part of the Withdraw sheet is drawn
 * (components/pocket/MoneyActPanel). A first open whose code comes late
 * shows the sheet with its title focused and a placeholder; the panel that
 * then arrives leaves the focus there. Focus on the button would scroll a
 * short sheet past the amount to it, before the reader has pressed
 * anything.
 */
import { StrictMode, act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { MoneyActPanel } from '@/components/pocket/MoneyActPanel'
import { Sheet } from '@/system/components/Sheet'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
beforeEach(() => {
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  document.body.replaceChildren()
})

/** The sheet as LazySheet draws it: its placeholder, or its body with this
 * action (null: a status and no button). */
function draw(body: { action: string | null } | 'loading', strict = false) {
  const sheet = createElement(
    Sheet,
    { open: true, onClose: () => {}, title: 'Withdraw' },
    body === 'loading'
      ? createElement('div', { 'aria-busy': true })
      : createElement(MoneyActPanel, {
          action: body.action,
          message: body.action ? 'Ready to withdraw' : 'Sending…',
          busy: !body.action,
          failed: false,
          onAction: () => {},
        })
  )
  act(() =>
    root.render(strict ? createElement(StrictMode, null, sheet) : sheet)
  )
}
const title = () => document.querySelector('[data-modal-title]')
const button = () => document.querySelector('.qt-pocket__act button')
const status = () => document.querySelector('[aria-label="Withdrawal status"]')

for (const strict of [false, true])
  for (const action of ['Withdraw', null])
    it(`code that comes after the sheet opened leaves the focus on the title${action ? '' : ', also with no button yet'}${strict ? ', in development too' : ''}`, () => {
      draw('loading', strict)
      expect(document.activeElement).toBe(title())
      draw({ action }, strict)
      expect(action ? button() : status()).not.toBeNull()
      expect(document.activeElement).toBe(title())
    })

it('code that is there as the sheet opens gives the button the focus', () => {
  draw({ action: 'Withdraw' })
  expect(button()).not.toBeNull()
  expect(document.activeElement).toBe(button())
})

it('with the focus nowhere, the panel that arrives takes it', () => {
  draw('loading')
  act(() => (document.activeElement as HTMLElement).blur())
  expect(document.activeElement).toBe(document.body)
  draw({ action: 'Withdraw' })
  expect(document.activeElement).toBe(button())
})

// Safari does not focus a pressed button: the title still has the focus
// when the press gives the button way to its status.
it('after a press that left the focus on the title, the status takes it', () => {
  draw('loading')
  draw({ action: 'Withdraw' })
  expect(document.activeElement).toBe(title())
  draw({ action: null })
  expect(document.activeElement).toBe(status())
  draw({ action: 'Done' })
  expect(document.activeElement).toBe(button())
})

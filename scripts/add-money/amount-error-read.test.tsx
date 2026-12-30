// @vitest-environment happy-dom
// The amount step of Add money: a typed amount that cannot be added is
// refused at the field, and a screen reader hears it. The keyboard's place
// stays where the press was, so a live region has to say the error, and that
// region has to be there before its first words.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AmountStep } from '@/components/pocket/money/AmountStep'

let root: Root
let host: HTMLElement
const onReview = vi.fn()
beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  onReview.mockReset()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  act(() =>
    root.render(
      createElement(AmountStep, {
        offer: {
          kind: 'amounts',
          segments: [],
          other: true,
          chosen: null,
          minCents: 100,
          maxCents: 2_000,
          maxStroops: '200000000',
          walletLimited: false,
        },
        priceUsd: 1,
        priceAt: null,
        lead: 'You have nothing ready to tip.',
        note: null,
        walletLine: null,
        onReview,
      })
    )
  )
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const field = () => host.querySelector<HTMLInputElement>('.qt-field__input')!
const live = () => host.querySelector('.qt-field [aria-live="polite"]')
const review = () =>
  [...host.querySelectorAll('button')].find((button) =>
    button.textContent?.startsWith('Review')
  )!
const type = (text: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      'value'
    )!.set!.call(field(), text)
    field().dispatchEvent(new Event('input', { bubbles: true }))
  })

it.each([
  ['Enter in the field', () => field()],
  ['a press on Review', () => review()],
])('an amount under the smallest is said after %s', (how, from) => {
  const before = live()
  expect(before?.textContent).toBe('')
  type('0.5')
  expect(live()?.textContent).toBe('')
  from().focus()
  act(() => {
    if (how.startsWith('Enter'))
      field().dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
      )
    else review().click()
  })
  expect(live()).toBe(before)
  expect(before?.textContent).toBe('The smallest you can add is $1.')
  // Focus did not move, so nothing but the live region can say it.
  expect(document.activeElement).toBe(from())
  expect(field().getAttribute('aria-invalid')).toBe('true')
  expect(onReview).not.toHaveBeenCalled()

  // A good amount takes the words away, and Review takes it.
  type('5')
  expect(live()?.textContent).toBe('')
  act(() => review().click())
  expect(onReview).toHaveBeenCalledWith(500)
})

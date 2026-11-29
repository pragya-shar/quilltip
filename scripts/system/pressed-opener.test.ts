// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { holdPressedLook } from '@/shell/sheets/pressedOpener'

// The opener's pressed look through a first open: the shell holds it while
// the sheet layer loads, the sheet while its body loads. The mark stays
// from the first hold to the last release, set once and removed once.
describe("the opener's pressed look", () => {
  it('stays across overlapping holds, and goes with the last', () => {
    const button = document.createElement('button')
    let changes = 0
    new MutationObserver((records) => {
      changes += records.length
    }).observe(button, { attributes: true, attributeFilter: ['data-opening'] })
    const layer = holdPressedLook(button)
    const sheet = holdPressedLook(button)
    layer()
    expect(button.hasAttribute('data-opening')).toBe(true)
    layer()
    expect(button.hasAttribute('data-opening')).toBe(true)
    sheet()
    expect(button.hasAttribute('data-opening')).toBe(false)
    return Promise.resolve().then(() => {
      // Set once, removed once: no flicker at the hand-over.
      expect(changes).toBe(2)
    })
  })

  it('a new hold after the last release sets it again', () => {
    const button = document.createElement('button')
    holdPressedLook(button)()
    const again = holdPressedLook(button)
    expect(button.hasAttribute('data-opening')).toBe(true)
    again()
    expect(button.hasAttribute('data-opening')).toBe(false)
  })
})

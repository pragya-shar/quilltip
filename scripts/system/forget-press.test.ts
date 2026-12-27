// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import {
  forgetPress,
  recentlyPressed,
  watchInputModality,
} from '@/system/inputModality'

// A modal that opens by itself forgets the last press, so focus returns from
// it to what had focus; the next press is a modal's opener again.
it('forgets the last press, and remembers the next one', () => {
  watchInputModality()
  const press = () => {
    const button = document.body.appendChild(document.createElement('button'))
    button.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    return button
  }
  const first = press()
  expect(recentlyPressed()).toBe(first)
  forgetPress()
  expect(recentlyPressed()).toBeNull()
  const next = press()
  expect(recentlyPressed()).toBe(next)
})

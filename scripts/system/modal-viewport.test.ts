// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import {
  crowded,
  fieldOf,
  keepInViewDelta,
  needsWholeArea,
} from '@/system/components/modalViewport'

// The sheet's body above a keyboard, and a field with its keep block (the
// password and both buttons), as client rectangles.
const span = (top: number, height: number) => ({
  top,
  height,
  bottom: top + height,
})

describe('a field and its keep block above a keyboard', () => {
  it('shows a block that fits whole, even with less than 16 px to spare', () => {
    const body = span(100, 278)
    // 223 px block: 27.5 px spare on each side would be room enough; 250
    // px leaves 14 px, still whole.
    const block = span(400, 250)
    const field = span(400, 60)
    const delta = keepInViewDelta(body, field, block)
    expect(block.top - delta).toBeGreaterThanOrEqual(body.top)
    expect(block.bottom - delta).toBeLessThanOrEqual(body.bottom)
  })

  it('shows a block taller than the body from the field down', () => {
    const body = span(100, 200)
    const block = span(400, 300)
    const field = span(400, 60)
    const delta = keepInViewDelta(body, field, block)
    // The field sits 16 px below the body's top, so what follows it shows.
    expect(field.top - delta).toBe(body.top + 16)
  })

  it('brings a field without a block into view with 16 px of room', () => {
    const body = span(100, 200)
    expect(keepInViewDelta(body, span(320, 40), null)).toBe(320 + 40 + 16 - 300)
    expect(keepInViewDelta(body, span(150, 40), null)).toBe(0)
    expect(keepInViewDelta(body, span(90, 40), null)).toBe(90 - 16 - 100)
  })
})

describe('the field a focused control belongs to', () => {
  it('is the whole field, label to error, so the label stays in view', () => {
    document.body.innerHTML =
      '<div class="qt-field"><label for="e">Email</label><div class="qt-field__control"><input id="e"></div><p>We never share it.</p></div>'
    const input = document.querySelector('input')!
    expect(fieldOf(input)).toBe(document.querySelector('.qt-field'))
  })

  it('is the control itself outside a field', () => {
    document.body.innerHTML = '<button>Go</button>'
    const button = document.querySelector('button')!
    expect(fieldOf(button)).toBe(button)
  })

  it('a taller field is shown from its label, not its input', () => {
    // The body 100..328; the label at 87 above the input at 117.
    const box = { top: 100, bottom: 328, height: 228 }
    const field = { top: 87, bottom: 163, height: 76 }
    const block = { top: 87, bottom: 335, height: 248 }
    // From 16 px above the label: up by 29.
    expect(keepInViewDelta(box, field, block)).toBe(-29)
  })
})

describe('when a sheet takes the whole visible area', () => {
  it('keeps its usual size while its body holds the field with room', () => {
    // A phone upright, keyboard up: 300 px of body for a 52 px field.
    expect(needsWholeArea(300, 52)).toBe(false)
    // Exactly the field and 16 px above and below.
    expect(needsWholeArea(84, 52)).toBe(false)
  })

  it('takes the whole area when the body cannot hold the field', () => {
    // A phone on its side, keyboard up: the head fills the strip.
    expect(needsWholeArea(0, 52)).toBe(true)
    expect(needsWholeArea(83, 52)).toBe(true)
  })
})

describe('when a sheet cannot hold its parts', () => {
  it('keeps its usual size when its body scrolls inside', () => {
    // A phone upright: a long body, 280 px of it in view.
    expect(
      crowded({ content: 700, room: 700 }, { content: 900, room: 280 })
    ).toBe(false)
    // A short body shown whole.
    expect(
      crowded({ content: 300, room: 300 }, { content: 40, room: 40 })
    ).toBe(false)
  })

  it('scrolls as one when the actions spill below the panel', () => {
    // Page Zoom at 200%: the head and the actions are taller than the
    // panel, and the body has no room at all.
    expect(
      crowded({ content: 520, room: 317 }, { content: 120, room: 0 })
    ).toBe(true)
  })

  it('scrolls as one when the body shows less than a few lines', () => {
    expect(
      crowded({ content: 317, room: 317 }, { content: 120, room: 20 })
    ).toBe(true)
  })

  it('allows a pixel of rounding', () => {
    expect(
      crowded({ content: 300.6, room: 300 }, { content: 64, room: 63.2 })
    ).toBe(false)
  })
})

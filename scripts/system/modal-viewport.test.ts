import { describe, expect, it } from 'vitest'
import { keepInViewDelta } from '@/system/components/modalViewport'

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

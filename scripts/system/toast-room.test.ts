// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import {
  footCovered,
  pinchZoomed,
  toastPlace,
  typingAt,
} from '@/system/toastRoom'

// A phone upright: the visible area is 0..796; the toasts are 72 px tall,
// at the foot (top edge 600) or at the top (top edge 12).
const upright = { top: 0, bottom: 796 }

describe('where toasts show', () => {
  it('shows them at the foot when nothing is typed', () => {
    expect(toastPlace(72, 600, 12, upright, null, false)).toBe('foot')
  })

  it('keeps the foot when the field is elsewhere', () => {
    expect(
      toastPlace(72, 600, 12, upright, { top: 380, bottom: 432 }, true)
    ).toBe('foot')
  })

  it('moves them to the top when the foot covers the field', () => {
    // A sheet over the keyboard: its field sits where the foot toast is.
    expect(
      toastPlace(72, 340, 12, upright, { top: 382, bottom: 432 }, true)
    ).toBe('top')
  })

  it('moves them to the top when the foot is out of view', () => {
    // The keyboard is up: the visible area ends at 447.
    expect(toastPlace(72, 600, 12, { top: 0, bottom: 447 }, null, true)).toBe(
      'top'
    )
  })

  it('makes them wait when neither place fits', () => {
    // A phone on its side, keyboard up: a 38 px strip.
    const strip = { top: 0, bottom: 38 }
    expect(toastPlace(72, 300, 12, strip, { top: 0, bottom: 30 }, true)).toBe(
      'wait'
    )
  })

  it('keeps the foot when neither place fits and nothing is typed', () => {
    // Safari at 200%: a toast with a description and an action is taller
    // than the 357 px screen. No keyboard will close to make room.
    expect(toastPlace(348, 0, 12, { top: 0, bottom: 357 }, null, false)).toBe(
      'foot'
    )
  })

  it('makes them wait when both places cover the field', () => {
    const field = { top: 0, bottom: 796 }
    expect(toastPlace(72, 600, 12, upright, field, true)).toBe('wait')
  })

  it('keeps the foot when neither place fits and no on-screen keyboard is up', () => {
    // A hardware keyboard, a phone on its side at 150 percent: no keyboard
    // will close to make room, so the toast shows rather than wait for the
    // whole focus (33 s measured).
    const strip = { top: 0, bottom: 38 }
    expect(toastPlace(72, 300, 12, strip, { top: 0, bottom: 30 }, false)).toBe(
      'foot'
    )
    const field = { top: 0, bottom: 796 }
    expect(toastPlace(72, 600, 12, upright, field, false)).toBe('foot')
  })

  it('allows a pixel of rounding at the edges', () => {
    expect(toastPlace(72, 724.5, 12, upright, null, false)).toBe('foot')
  })
})

describe('pinch zoom', () => {
  it('is a visible area narrower than the layout', () => {
    // Pinched to 2x on a 402 px page.
    expect(pinchZoomed(201, 402)).toBe(true)
  })

  it('is not Page Zoom, where the visible area is as wide as the layout', () => {
    // Safari at 200%: scale 2, and 201 px wide both ways; with the
    // keyboard up, 238 px both ways.
    expect(pinchZoomed(201, 201)).toBe(false)
    expect(pinchZoomed(238, 238)).toBe(false)
  })

  it('allows a pixel of rounding', () => {
    expect(pinchZoomed(400.4, 401)).toBe(false)
  })
})

describe('where the reader is typing', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('is nowhere when focus is not on a text field', () => {
    document.body.innerHTML = '<button>Go</button>'
    document.querySelector('button')!.focus()
    expect(typingAt(null)).toBeNull()
  })

  it('is the text field that has focus', () => {
    document.body.innerHTML = '<input type="url">'
    const input = document.querySelector('input')!
    input.focus()
    expect(typingAt(null)).not.toBeNull()
  })

  it('is not a field inside the toasts themselves', () => {
    document.body.innerHTML = '<div id="toasts"><input type="text"></div>'
    document.querySelector('input')!.focus()
    expect(typingAt(document.getElementById('toasts'))).toBeNull()
  })

  it('is nowhere for a checkbox', () => {
    document.body.innerHTML = '<input type="checkbox">'
    document.querySelector('input')!.focus()
    expect(typingAt(null)).toBeNull()
  })
})

// Measured in the iOS Simulator (iPhone 18 Pro), in CSS px: on its side the
// layout is 874 by 292; with the keyboard up the visible area is 874 wide,
// -32 tall, 115 down. Upright the layout is 402 by 714; with the keyboard
// up the visible area is 384 tall.
describe('whether a keyboard covers the foot of the screen', () => {
  const side = { width: 874, height: 292 }
  const view = (height: number, offsetTop = 0, width = 874, scale = 1) => ({
    width,
    height,
    offsetTop,
    scale,
  })

  it('is so when the visible area ends more than a keyboard above the foot', () => {
    expect(footCovered(side, view(-32, 115))).toBe(true)
    expect(footCovered({ width: 402, height: 714 }, view(384, 0, 402))).toBe(
      true
    )
  })

  it('is not so with no keyboard, or a gap of a keyboard or less', () => {
    expect(footCovered(side, view(292))).toBe(false)
    expect(footCovered(side, view(132))).toBe(false)
    expect(footCovered(side, view(131))).toBe(true)
  })

  it('counts the gap in points: 120 CSS px at 150 percent is 180 pt', () => {
    expect(
      footCovered({ width: 268, height: 476 }, view(356, 0, 268, 1.5))
    ).toBe(true)
    expect(
      footCovered({ width: 268, height: 476 }, view(370, 0, 268, 1.5))
    ).toBe(false)
  })

  it('is not so while the visible area and the layout are not as wide', () => {
    // A pinch springing back: the visible area is wider than the layout.
    expect(footCovered(side, view(-32, 115, 876))).toBe(false)
    expect(footCovered(side, view(-32, 115, 872))).toBe(false)
    expect(footCovered(side, view(-32, 115, 875))).toBe(true)
  })
})

/**
 * The editor's bars with the on-screen keyboard up: the toolbar directly
 * above it, the top bar at the top of what is visible, and the caret kept
 * between them. The readings are the ones iOS Safari gives on a 402-point
 * phone (client coordinates follow the visual viewport), and the ones a
 * browser gives whose client coordinates follow the layout viewport.
 */
import { describe, expect, it } from 'vitest'
import {
  CARET_GAP_PX,
  LINES_IN_VIEW,
  caretScroll,
  fitBars,
  toolbarFits,
  topBarPins,
  visibleBand,
} from '@/components/write/editor/viewportFit'

// The layout viewport is 714 tall; the keyboard leaves 384 visible.
const LAYOUT = 714
const VISIBLE = 384

describe('the bars with the keyboard up', () => {
  it('the visible part moved 95 down the page: the toolbar rises 235 to the keyboard, the top bar comes down 79', () => {
    // Client coordinates follow the visual viewport: the layout viewport's
    // top reads -95, its foot 619.
    const reading = { layoutTop: -95, offsetTop: 95, height: VISIBLE, scale: 1 }
    expect(visibleBand(reading)).toEqual({ top: 0, bottom: VISIBLE })
    expect(
      fitBars(reading, { barTop: -79, toolbarBottom: 619, layoutBottom: 619 })
    ).toEqual({ shift: 79, lift: 235, keyboard: true })
  })

  it('the visible part at the layout viewport’s foot: the toolbar is already there, the top bar comes down', () => {
    const reading = {
      layoutTop: -330,
      offsetTop: 330,
      height: VISIBLE,
      scale: 1,
    }
    expect(
      fitBars(reading, { barTop: -330, toolbarBottom: 384, layoutBottom: 384 })
    ).toEqual({ shift: 330, lift: 0, keyboard: true })
  })

  it('the same page where client coordinates follow the layout viewport gives the same fit', () => {
    const reading = { layoutTop: 0, offsetTop: 95, height: VISIBLE, scale: 1 }
    expect(visibleBand(reading)).toEqual({ top: 95, bottom: 95 + VISIBLE })
    expect(
      fitBars(reading, {
        barTop: 16,
        toolbarBottom: LAYOUT,
        layoutBottom: LAYOUT,
      })
    ).toEqual({ shift: 79, lift: 235, keyboard: true })
  })

  it('a top bar already in view stays where it is', () => {
    const reading = { layoutTop: 0, offsetTop: 0, height: VISIBLE, scale: 1 }
    expect(
      fitBars(reading, {
        barTop: 16,
        toolbarBottom: LAYOUT,
        layoutBottom: LAYOUT,
      })
    ).toEqual({ shift: 0, lift: LAYOUT - VISIBLE, keyboard: true })
  })
})

describe('no keyboard: the bars stay where the styles put them', () => {
  it('the visible part is the layout viewport (a desktop, Android resizing the page)', () => {
    const reading = { layoutTop: 0, offsetTop: 0, height: LAYOUT, scale: 1 }
    expect(
      fitBars(reading, {
        barTop: -60,
        toolbarBottom: 680,
        layoutBottom: LAYOUT,
      })
    ).toEqual({ shift: 0, lift: 0, keyboard: false })
  })

  it('the browser’s own bars change the visible part a little: no keyboard', () => {
    const reading = {
      layoutTop: 0,
      offsetTop: 0,
      height: LAYOUT - 60,
      scale: 1,
    }
    expect(
      fitBars(reading, {
        barTop: 0,
        toolbarBottom: LAYOUT,
        layoutBottom: LAYOUT,
      })
    ).toEqual({ shift: 0, lift: 0, keyboard: false })
  })

  it('a zoomed page is left as the browser lays it out', () => {
    const reading = { layoutTop: 0, offsetTop: 200, height: 300, scale: 2 }
    expect(
      fitBars(reading, {
        barTop: 0,
        toolbarBottom: LAYOUT,
        layoutBottom: LAYOUT,
      })
    ).toEqual({ shift: 0, lift: 0, keyboard: false })
  })
})

describe('the toolbar only where the text keeps two lines', () => {
  // The top bar 60, the toolbar 56, a line of the text 30.
  const room = { bar: 60, toolbar: 56, line: 30 }
  const least = 60 + 56 + LINES_IN_VIEW * 30 + 2 * CARET_GAP_PX

  it('a phone upright with the keyboard up: room for both bars and the text', () => {
    expect(toolbarFits(VISIBLE, room)).toBe(true)
  })

  it('a phone on its side with the keyboard up, 118 visible: the toolbar goes', () => {
    expect(toolbarFits(118, room)).toBe(false)
  })

  it('exactly the room for two lines keeps it; a pixel less does not', () => {
    expect(toolbarFits(least, room)).toBe(true)
    expect(toolbarFits(least - 1, room)).toBe(false)
  })
})

describe('the top bar pinned only where two lines of the text fit under it', () => {
  const room = { bar: 60, toolbar: 56, line: 30 }
  const least = 60 + LINES_IN_VIEW * 30 + 2 * CARET_GAP_PX

  it('a phone upright with the keyboard up: pinned, with the toolbar', () => {
    expect(topBarPins(VISIBLE, room, true)).toBe(true)
  })

  it('on its side with the keyboard and Safari’s bars, 65 visible: not pinned', () => {
    expect(topBarPins(65, room, false)).toBe(false)
  })

  it('on its side with the keyboard down, 287 visible: pinned', () => {
    expect(topBarPins(287, room, true)).toBe(true)
  })

  it('exactly the room for the bar and two lines keeps it; a pixel less does not', () => {
    expect(topBarPins(least, room, false)).toBe(true)
    expect(topBarPins(least - 1, room, false)).toBe(false)
  })

  it('a drawn toolbar takes its room from the text too', () => {
    expect(topBarPins(least, room, true)).toBe(false)
    expect(topBarPins(least + 56, room, true)).toBe(true)
  })
})

describe('no keyboard, the visible part below the layout viewport’s top', () => {
  it('the stuck top bar moves down into the visible part; the toolbar stays', () => {
    // Safari's bars over the page's top: the visible part starts 44 lower.
    const reading = {
      layoutTop: -44,
      offsetTop: 44,
      height: LAYOUT - 44 - 50,
      scale: 1,
    }
    expect(
      fitBars(reading, {
        barTop: -44,
        toolbarBottom: LAYOUT - 44,
        layoutBottom: LAYOUT - 44,
      })
    ).toEqual({ shift: 44, lift: 0, keyboard: false })
  })
})

describe('the caret between the bars', () => {
  const visible = { top: 0, bottom: VISIBLE }
  const barBottom = 60
  const toolbarTop = VISIBLE - 56

  it('a caret under the toolbar: the page scrolls it above, with room', () => {
    const caret = { top: 330, bottom: 360 }
    expect(caretScroll(caret, visible, barBottom, toolbarTop)).toBe(
      360 - (toolbarTop - CARET_GAP_PX)
    )
  })

  it('a caret under the top bar: the page scrolls it below', () => {
    const caret = { top: 40, bottom: 70 }
    expect(caretScroll(caret, visible, barBottom, toolbarTop)).toBe(
      40 - (barBottom + CARET_GAP_PX)
    )
  })

  it('a caret between them: no scroll', () => {
    expect(
      caretScroll({ top: 200, bottom: 230 }, visible, barBottom, toolbarTop)
    ).toBe(0)
  })

  it('below the visible part with no toolbar drawn: up to the visible foot', () => {
    expect(
      caretScroll({ top: 400, bottom: 430 }, visible, barBottom, null)
    ).toBe(430 - (VISIBLE - CARET_GAP_PX))
  })

  it('a band too small for the caret: its top is kept in view', () => {
    expect(caretScroll({ top: 100, bottom: 200 }, visible, 150, 220)).toBe(
      100 - (150 + CARET_GAP_PX)
    )
  })
})

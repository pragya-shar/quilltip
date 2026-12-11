// @vitest-environment happy-dom
/**
 * The band the caret is kept in, read from the page: a toolbar the editor
 * has hidden (no room for it) and a top bar it has unpinned do not narrow
 * it, though their boxes are still where they were.
 */
import { afterEach, describe, expect, it } from 'vitest'
import {
  CARET_GAP_PX,
  clearBandScroll,
  layoutViewportBox,
  pinched,
} from '@/components/write/editor/viewportFit'

const rect = (top: number, bottom: number, width = 390) =>
  ({
    top,
    bottom,
    height: bottom - top,
    left: 0,
    right: width,
    width,
    x: 0,
    y: top,
    toJSON: () => ({}),
  }) as DOMRect

function page(rootAttrs: string[]) {
  Object.defineProperty(window, 'visualViewport', {
    configurable: true,
    value: { width: 390, height: 400, offsetTop: 0, scale: 1 },
  })
  layoutViewportBox().getBoundingClientRect = () => rect(0, 714)
  const root = document.createElement('div')
  for (const name of rootAttrs) root.setAttribute(name, '')
  const bar = document.createElement('div')
  bar.className = 'qt-write__top'
  bar.getBoundingClientRect = () => rect(0, 56)
  // The toolbar's box sits across the caret's line.
  const toolbar = document.createElement('div')
  toolbar.className = 'qt-write__toolbar'
  toolbar.getBoundingClientRect = () => rect(200, 248)
  root.append(bar, toolbar)
  document.body.append(root)
  return root
}

afterEach(() => {
  document.body.replaceChildren()
})

describe('the clear band read from the page', () => {
  const caret = { top: 210, bottom: 230 }

  it('a drawn toolbar across the caret scrolls the caret above it', () => {
    expect(clearBandScroll(page([]), caret)).toBe(230 - (200 - CARET_GAP_PX))
  })

  it('a hidden toolbar across the caret does not narrow the band: no scroll', () => {
    expect(clearBandScroll(page(['data-no-tools']), caret)).toBe(0)
  })

  it('an unpinned top bar over the caret does not narrow the band: no scroll', () => {
    expect(
      clearBandScroll(page(['data-unpinned', 'data-no-tools']), {
        top: 20,
        bottom: 40,
      })
    ).toBe(0)
  })
})

describe('a pinch', () => {
  const at = { layoutTop: 0, offsetTop: 0, height: 714, layoutWidth: 390 }
  it('is a scale over the limit, or a visible part narrower than the layout viewport by more than 1 px', () => {
    expect(pinched({ ...at, scale: 1.02, width: 390 })).toBe(true)
    expect(pinched({ ...at, scale: 1, width: 388.5 })).toBe(true)
    expect(pinched({ ...at, scale: 1, width: 389.5 })).toBe(false)
    expect(pinched({ ...at, scale: 1.01, width: 390 })).toBe(false)
  })
})

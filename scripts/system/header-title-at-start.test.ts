// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { watchHeader } from '@/shell/headerOnScroll'

// A page can open down at a line (a shared line, an address that names a
// sentence): the header above it names the article at once, with no scroll.

let stop: () => void = () => {}
afterEach(() => stop())

/** The titles reported with the page at `y`, its own title ending at
 * `titleEnds` on the screen. */
function titledAt(y: number, titleEnds = 0) {
  Object.defineProperty(window, 'scrollY', {
    configurable: true,
    get: () => y,
  })
  document.body.innerHTML =
    '<main><header><p>Title</p></header><h1>Title</h1></main>'
  document.querySelector('h1')!.getBoundingClientRect = () =>
    ({ bottom: titleEnds }) as DOMRect
  const titled: boolean[] = []
  stop = watchHeader(document.querySelector('header')!, {
    shown: () => {},
    titled: (on) => titled.push(on),
  })
  return titled
}

describe('the pushed header as its watch starts', () => {
  it('carries the title on a page that opened down at a line', () => {
    expect(titledAt(900)).toEqual([true])
  })

  it('carries none while the page’s own title is still in view', () => {
    expect(titledAt(200, 120)).toEqual([false])
  })

  it('carries none at the top, where the title is on the page', () => {
    expect(titledAt(0, 300)).toEqual([false])
  })
})

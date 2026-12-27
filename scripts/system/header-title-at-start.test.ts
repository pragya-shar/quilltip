// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { watchHeader } from '@/shell/headerOnScroll'

// A page can open down at a line (a shared line, an address that names a
// sentence): the header above it names the article at once, with no scroll.

let stop: () => void = () => {}
afterEach(() => stop())

function titledAt(y: number) {
  Object.defineProperty(window, 'scrollY', {
    configurable: true,
    get: () => y,
  })
  document.body.innerHTML = '<header><p>Title</p></header>'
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

  it('carries none at the top, where the title is on the page', () => {
    expect(titledAt(0)).toEqual([false])
  })
})

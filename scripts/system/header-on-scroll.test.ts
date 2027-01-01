import { describe, expect, it } from 'vitest'
import { createHeaderOnScroll } from '@/shell/headerOnScroll'

const page = { max: 4000, height: 56 }

/** The model on a page the reader has touched, at `y`. */
function onPage(y = 0) {
  const h = createHeaderOnScroll(y)
  h.interrupt()
  return h
}

describe('the pushed header on scroll', () => {
  it('stays over a page that opens down at a line, until the reader’s own scroll down', () => {
    const h = createHeaderOnScroll()
    // The page's own scrolls: to the line, and again once the fonts are in.
    expect(h.scroll({ ...page, y: 900 })).toBe(true)
    expect(h.scroll({ ...page, y: 944 })).toBe(true)
    h.input(1)
    expect(h.scroll({ ...page, y: 1000 })).toBe(false)
  })

  it('leaves for a script’s scroll down once the reader has pressed or used a key', () => {
    const h = createHeaderOnScroll()
    h.scroll({ ...page, y: 900 })
    h.interrupt()
    expect(h.scroll({ ...page, y: 1300 })).toBe(false)
  })

  it('hides on a scroll down and shows on the reader’s scroll up', () => {
    const h = onPage()
    expect(h.scroll({ ...page, y: 600 })).toBe(false)
    h.input(-1)
    expect(h.scroll({ ...page, y: 590 })).toBe(true)
  })

  it('shows however late the scroll event comes, while the gesture lasts', () => {
    // A busy page: the wheel, then its scroll event long after.
    const h = onPage()
    h.scroll({ ...page, y: 1200 })
    h.input(-1)
    // No time in the model: only whether the reader's gesture is on.
    expect(h.scroll({ ...page, y: 1100 })).toBe(true)
  })

  it('a late end of the earlier scroll does not end a gesture whose scroll has not come', () => {
    const h = onPage()
    h.input(1)
    expect(h.scroll({ ...page, y: 900 })).toBe(false)
    // The reader wheels up; the down scroll's `scrollend` comes after.
    h.input(-1)
    expect(h.settled()).toBe(false)
    expect(h.gesturing()).toBe(true)
    expect(h.scroll({ ...page, y: 780 })).toBe(true)
    // Its own scroll has come: now its end ends it.
    expect(h.settled()).toBe(true)
    expect(h.gesturing()).toBe(false)
  })

  it('a late scroll the earlier way is not the scroll the gesture waits for', () => {
    const h = onPage()
    h.input(1)
    h.scroll({ ...page, y: 900 })
    h.input(-1)
    // The down scroll still arriving after the reader's wheel up.
    h.scroll({ ...page, y: 950 })
    expect(h.settled()).toBe(false)
    expect(h.scroll({ ...page, y: 830 })).toBe(true)
  })

  it('a key scroll up reveals at its first step, even when the scroll down ended in small steps', () => {
    // A scroll down that eases out in steps under DOWN_PX (WebKit's key
    // animation): the page is a few pixels past the last counted place.
    const h = onPage()
    h.input(1)
    expect(h.scroll({ ...page, y: 900 })).toBe(false)
    h.scroll({ ...page, y: 903 })
    h.scroll({ ...page, y: 906 })
    h.settled()
    // PageUp: its first step, and WebKit's scroll end in the same frame.
    h.input(-1)
    expect(h.scroll({ ...page, y: 904 })).toBe(true)
    expect(h.settled()).toBe(true)
    expect(h.scroll({ ...page, y: 820 })).toBe(true)
  })

  it('a touch waits for a scroll either way', () => {
    const h = onPage()
    h.scroll({ ...page, y: 1200 })
    h.input(0)
    expect(h.settled()).toBe(false)
    h.scroll({ ...page, y: 1300 })
    expect(h.settled()).toBe(true)
  })

  it('never shows for a scroll up with no gesture of the reader’s (a restore, an anchor)', () => {
    const h = onPage()
    h.scroll({ ...page, y: 1200 })
    expect(h.scroll({ ...page, y: 800 })).toBe(false)
    // A gesture that a press ended does not count either.
    h.input(-1)
    h.interrupt()
    expect(h.scroll({ ...page, y: 700 })).toBe(false)
    // Nor one that ended with its scroll.
    h.input(-1)
    h.scroll({ ...page, y: 650 })
    h.settled()
    expect(h.scroll({ ...page, y: 640 })).toBe(true)
    h.scroll({ ...page, y: 1000 })
    expect(h.scroll({ ...page, y: 600 })).toBe(false)
  })

  it('starts from where the page is', () => {
    // A restored place: the first scroll is measured from there.
    const h = onPage(1200)
    expect(h.scroll({ ...page, y: 1205 })).toBe(true)
    expect(h.scroll({ ...page, y: 1300 })).toBe(false)
  })

  it('shows at the top and at the end', () => {
    const h = onPage()
    h.scroll({ ...page, y: 1200 })
    expect(h.scroll({ ...page, y: 4000 })).toBe(true)
    h.scroll({ ...page, y: 1200 })
    expect(h.scroll({ ...page, y: 0 })).toBe(true)
  })

  it('stays as the on-screen keyboard goes, through the page’s own scroll down, until the reader’s', () => {
    const h = onPage()
    h.input(1)
    expect(h.scroll({ ...page, y: 900 })).toBe(false)
    h.settled()
    h.stay()
    expect(h.shown()).toBe(true)
    expect(h.scroll({ ...page, y: 1100 })).toBe(true)
    // A tap is no scroll: the page's own scroll after it hides nothing.
    h.interrupt()
    expect(h.scroll({ ...page, y: 1300 })).toBe(true)
    h.input(1)
    expect(h.scroll({ ...page, y: 1340 })).toBe(false)
  })

  it('does not stay for a flick that still glides down as the keyboard goes', () => {
    const h = onPage()
    h.input(0)
    expect(h.scroll({ ...page, y: 900 })).toBe(false)
    h.stay()
    expect(h.shown()).toBe(true)
    expect(h.scroll({ ...page, y: 940 })).toBe(false)
  })

  it('stays as the keyboard goes after a finger that shook and scrolled nothing', () => {
    const h = onPage()
    h.scroll({ ...page, y: 900 })
    h.input(0)
    h.stay()
    expect(h.scroll({ ...page, y: 1100 })).toBe(true)
  })

  it('ignores a small scroll down, and stays while near the top', () => {
    const h = onPage()
    expect(h.scroll({ ...page, y: 5 })).toBe(true)
    expect(h.scroll({ ...page, y: 40 })).toBe(true) // within its height
  })

  it('does not show while a selection is being dragged', () => {
    const h = onPage()
    h.scroll({ ...page, y: 1200 })
    h.selecting(true)
    h.input(-1)
    expect(h.scroll({ ...page, y: 1100 })).toBe(false)
    h.selecting(false)
    expect(h.scroll({ ...page, y: 1000 })).toBe(true)
  })

  it('shows while focus is in it, whatever the scroll', () => {
    const h = onPage()
    h.scroll({ ...page, y: 1200 })
    h.focus(true)
    expect(h.shown()).toBe(true)
    expect(h.scroll({ ...page, y: 1500 })).toBe(true)
    h.focus(false)
    expect(h.shown()).toBe(false)
  })

  it('gives its room to a line that needs it, down in the text and not while focus is in it', () => {
    const h = createHeaderOnScroll()
    expect(h.giveRoom({ y: 40, height: 56 })).toBe(false)
    expect(h.shown()).toBe(true)
    h.focus(true)
    expect(h.giveRoom({ y: 900, height: 56 })).toBe(false)
    h.focus(false)
    expect(h.shown()).toBe(true)
    expect(h.giveRoom({ y: 900, height: 56 })).toBe(true)
    expect(h.shown()).toBe(false)
    // The page's own scroll does not bring it back; the reader's does.
    expect(h.scroll({ ...page, y: 890 })).toBe(false)
    h.input(-1)
    expect(h.scroll({ ...page, y: 850 })).toBe(true)
  })
})

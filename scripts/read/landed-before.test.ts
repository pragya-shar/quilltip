// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  landedAt,
  leftAtTop,
  markLanded,
  markPut,
  markReader,
  movedFromPut,
  placeSinceLanding,
  staysPut,
} from '@/components/read/landedBefore'
import { savePlace } from '@/hooks/read/readingPlace'
import {
  LANDED_FIELD,
  SHARED_LINE_ID,
  SHARED_LINE_PLACE_SCRIPT,
} from '@/lib/share/sharedLinePlace'

const ARTICLE = 'k57rdfxtrartc1e0000000000000000001'
const place = (updatedAt: number) =>
  savePlace({
    articleId: ARTICLE,
    href: '/tomas/what-the-ledger-kept',
    title: 'The ledger',
    sentence: 'A line.',
    percent: 0.4,
    updatedAt,
  })
const at = (y: number) =>
  Object.defineProperty(window, 'scrollY', { value: y, configurable: true })

beforeEach(() => {
  localStorage.clear()
  history.replaceState({ __NA: true }, '')
  at(0)
})

describe('the mark on the history entry', () => {
  it('is not there on a link just opened', () => {
    expect(landedAt()).toBeNull()
    expect(staysPut(ARTICLE)).toBe(false)
  })

  it('is set once, and keeps the state the router put there', () => {
    history.replaceState({ __NA: true, tree: 'x' }, '')
    markLanded(100)
    markLanded(200)
    expect(history.state).toEqual({
      __NA: true,
      tree: 'x',
      [LANDED_FIELD]: 100,
    })
    expect(landedAt()).toBe(100)
  })

  it('leaves an entry the router did not write as it is', () => {
    history.replaceState(null, '')
    markLanded(100)
    expect(history.state).toBeNull()
  })
})

describe('whether the page stays where the reader left it', () => {
  it('does with a place saved since the landing, once the reader read on', () => {
    markLanded(100)
    // The landing's own scroll is saved too: that is no reading on.
    place(101)
    expect(staysPut(ARTICLE)).toBe(false)
    markReader('text')
    expect(placeSinceLanding(ARTICLE)).toBe(true)
    expect(staysPut(ARTICLE)).toBe(true)
  })

  it('does not go by a place from an older visit, or another article', () => {
    place(99)
    markLanded(100)
    markReader('text')
    expect(placeSinceLanding(ARTICLE)).toBe(false)
    expect(staysPut(ARTICLE)).toBe(false)
    place(101)
    expect(staysPut('k57another00000000000000000000000')).toBe(false)
  })

  it('does where the browser put the scroll back', () => {
    markLanded(100)
    at(1818)
    expect(staysPut(ARTICLE)).toBe(true)
  })

  it('does not where nobody took the page since it put itself on its line', () => {
    markPut(861)
    // Nothing on an entry that did not land.
    expect(history.state).toEqual({ __NA: true })
    markLanded(100)
    markPut(861)
    // The browser's own way back: the same scroll, or near the same text.
    for (const y of [861, 827, 0]) {
      at(y)
      expect(staysPut(ARTICLE)).toBe(false)
    }
    markReader('text')
    at(827)
    expect(staysPut(ARTICLE)).toBe(true)
  })

  it('does not on a first visit, wherever the page is', () => {
    at(1818)
    place(101)
    expect(staysPut(ARTICLE)).toBe(false)
  })
})

describe('a scroll no input told of', () => {
  const end = (px: number) =>
    Object.defineProperty(document.documentElement, 'scrollHeight', {
      value: px + window.innerHeight,
      configurable: true,
    })

  it('is one that rests away from where the page put itself', () => {
    end(3000)
    at(900)
    // The page put itself nowhere: not known.
    expect(movedFromPut()).toBe(false)
    markLanded(100)
    expect(movedFromPut()).toBe(false)
    markPut(899.4)
    expect(movedFromPut()).toBe(false)
    at(960)
    expect(movedFromPut()).toBe(true)
  })

  it('is not one while the page is still on its way to that place', () => {
    end(3000)
    markLanded(100)
    at(1321)
    markPut(1413)
    // A busy page can rest before the smooth move has begun, or in it.
    expect(movedFromPut()).toBe(false)
    at(1377)
    expect(movedFromPut()).toBe(false)
    at(1413)
    expect(movedFromPut()).toBe(false)
    at(1300)
    expect(movedFromPut()).toBe(true)
  })

  it('is not one where a short page stops at its end', () => {
    end(827)
    markLanded(100)
    markPut(861)
    at(827)
    expect(movedFromPut()).toBe(false)
  })
})

describe('a reader who went up to the title', () => {
  it('is back at the top, not at the last place below it', () => {
    markLanded(100)
    place(101)
    markReader('top')
    expect(leftAtTop()).toBe(true)
    expect(placeSinceLanding(ARTICLE)).toBe(false)
    expect(staysPut(ARTICLE)).toBe(true)
    markReader('text')
    expect(placeSinceLanding(ARTICLE)).toBe(true)
  })

  it('is written once, beside the router’s state, and never on an entry without one', () => {
    const write = vi.spyOn(history, 'replaceState')
    markReader('top')
    markReader('top')
    expect(write).toHaveBeenCalledTimes(1)
    expect(history.state).toMatchObject({ __NA: true })
    write.mockRestore()
    history.replaceState(null, '')
    markReader('top')
    expect(history.state).toBeNull()
  })
})

describe('the script that places a shared line before paint', () => {
  const run = () => {
    document.body.innerHTML = `<div id="read-body"><mark id="${SHARED_LINE_ID}">A line.</mark></div>`
    document.getElementById(SHARED_LINE_ID)!.getBoundingClientRect = () =>
      ({ top: 900 }) as DOMRect
    const move = vi.spyOn(window, 'scrollBy').mockImplementation(() => {})
    new Function(SHARED_LINE_PLACE_SCRIPT)()
    const calls = move.mock.calls.length
    move.mockRestore()
    return calls
  }

  it('moves a page just opened to its line', () => {
    expect(run()).toBe(1)
  })

  it('leaves a page that landed before to the browser', () => {
    markLanded(100)
    expect(run()).toBe(0)
  })
})

// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useReadingPosition } from '@/hooks/read/useReadingPosition'
import { clearReadingPlaces } from '@/hooks/read/readingPlace'
import { clearVisits, noteVisit } from '@/hooks/read/visit'
import {
  readReadingProgress,
  saveReadingProgress,
} from '@/lib/articles/readingProgress'

const ARTICLE = 'k57rdfxtrartc1e0000000000000000001'
let root: Root | null = null
let moves: number[] = []

const LINE = window.innerHeight / 3
let y = 0

let height = 4000
let shiftedBy = 0
/** What stands above the text and below it. */
let around = 900
let laidOut: () => void = () => {}

/** The article, with the page at `from` and the saved sentence `sentenceAt` px
 * into the text; it began `gap` px below the reading line. Gives what it was
 * told of each scroll: whether the page is at its top, and whether it is at
 * rest. */
async function open(
  from: number,
  sentenceAt: number,
  {
    held = false,
    gap = 0,
    tall = 40,
    row = 0,
    visited,
    onSave,
    observe,
    touched,
  }: {
    onSave?: () => void
    observe?: () => void
    touched?: () => boolean
    held?: boolean
    gap?: number
    /** How tall the saved sentence is. */
    tall?: number
    /** It begins inside a row this tall: the end of the sentence before it
     * stands in the same row, and is the one on the line there. */
    row?: number
    visited?: { ratio: number; offset: number }
  } = {}
) {
  y = from
  const body = document.createElement('div')
  body.getBoundingClientRect = () => ({ top: -y, height }) as DOMRect
  const sentence = document.createRange()
  const box = () => ({ top: sentenceAt + shiftedBy - y, height: tall })
  sentence.getBoundingClientRect = () => box() as DOMRect
  const done = vi.fn()
  const told: [top: boolean, still: boolean][] = []
  function View() {
    useReadingPosition(ARTICLE, {
      body: () => body,
      sentence: () => sentence,
      gap: () => gap,
      there: () =>
        gap
          ? Math.abs(box().top - LINE - gap) <= 2
          : box().top + row <= LINE && box().top + box().height > LINE,
      held: () => held,
      visited: () => visited,
      onSave,
      onRestored: () => {
        done()
        observe?.()
      },
      onScrolled: (top, still) => told.push([top, still]),
      touched,
    })
    return null
  }
  root = createRoot(document.createElement('div'))
  await act(async () => root!.render(createElement(View)))
  if (!held && !observe)
    await vi.waitFor(() => expect(done).toHaveBeenCalledTimes(1))
  return told
}

beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  localStorage.clear()
  height = 4000
  shiftedBy = 0
  around = 900
  // The first observer is the one that lives as long as the page.
  const callbacks: (() => void)[] = []
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        callbacks.push(callback)
      }
      observe() {}
      disconnect() {}
    }
  )
  laidOut = () => callbacks[0]!()
  Object.defineProperty(window, 'scrollY', {
    configurable: true,
    get: () => y,
  })
  Object.defineProperty(document.documentElement, 'scrollHeight', {
    configurable: true,
    get: () => around + height,
  })
  saveReadingProgress({ id: ARTICLE, ratio: 0.5, offset: 0.4 })
  moves = []
  vi.spyOn(window, 'scrollTo').mockImplementation(((to: ScrollToOptions) => {
    y = to.top!
    moves.push(Math.round(y))
  }) as typeof window.scrollTo)
})

afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  delete (document.documentElement as { scrollHeight?: number }).scrollHeight
})

describe('back at a saved place', () => {
  it('ignores an offset outside the 20 places on a fresh open', async () => {
    const restored = vi.fn()
    await open(0, 1900, { onSave: vi.fn(), observe: restored })
    await new Promise((done) =>
      requestAnimationFrame(() => requestAnimationFrame(done))
    )
    expect(moves).toEqual([])
    expect(restored).not.toHaveBeenCalled()
  })

  it('forgets a removed article even with an old offset and a same-tab Back position', async () => {
    const restored = vi.fn()
    localStorage.setItem('quilltip:reading-position:v2', '[]')
    const onSave = vi.fn()
    await open(0, 1900, {
      onSave,
      observe: restored,
      visited: { offset: 0.45, ratio: 0.5 },
    })
    await new Promise((done) =>
      requestAnimationFrame(() => requestAnimationFrame(done))
    )
    expect(moves).toEqual([])
    expect(readReadingProgress()).toEqual([])
    expect(restored).not.toHaveBeenCalled()
    y = 1800
    window.dispatchEvent(new Event('scroll'))
    window.dispatchEvent(new Event('pagehide'))
    expect(onSave).not.toHaveBeenCalled()
  })

  it.each(['clear here', 'clear elsewhere', 'removed elsewhere', 'new'])(
    'on reload a browser scroll does not recreate a place after %s',
    async (scenario) => {
      history.replaceState({ __NA: true }, '')
      const onSave = vi.fn()
      try {
        noteVisit()
        if (scenario === 'removed elsewhere') {
          noteVisit({ place: { ratio: 0.5, offset: 0.45 } })
          localStorage.setItem('quilltip:reading-position:v2', '[]')
        } else if (scenario !== 'new') {
          clearReadingPlaces()
          if (scenario === 'clear here') clearVisits()
        }
        noteVisit()
        await open(0, 1900, { onSave, observe: vi.fn() })
        y = 1400
        window.dispatchEvent(new Event('scroll'))
        window.dispatchEvent(new Event('pagehide'))
        expect(onSave).toHaveBeenCalledTimes(scenario === 'new' ? 1 : 0)
        window.dispatchEvent(new Event('wheel'))
        y = 1800
        window.dispatchEvent(new Event('scroll'))
        window.dispatchEvent(new Event('pagehide'))
        expect(onSave).toHaveBeenCalledTimes(scenario === 'new' ? 2 : 1)
      } finally {
        history.replaceState(null, '')
        clearVisits()
      }
    }
  )
  it('does not publish a restoration if a different tab cleared between two frames', async () => {
    const queue: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) =>
      queue.push(cb)
    )
    const restored = vi.fn()
    await open(0, 1900, { observe: restored })
    queue.shift()!(1)
    expect(moves.length).toBeGreaterThan(0)
    clearReadingPlaces()
    expect(queue.length).toBeGreaterThan(0)
    for (const cb of queue) cb(2)
    expect(restored).not.toHaveBeenCalled()
  })

  it('does not move a page the browser already put back', async () => {
    await open(1590, 1590 + LINE - 10)
    expect(moves).toEqual([])
  })

  it('goes back to the very place, partway through the sentence', async () => {
    // Saved with the page at 1600 px: 0.4 of the text's 4000.
    await open(0, 1600 + LINE - 25)
    expect(moves).toEqual([1600])
  })

  it('brings the sentence to the reading line where the text has moved', async () => {
    await open(0, 2400)
    expect(moves.at(-1)).toBe(Math.round(2400 - LINE))
  })

  it('moves a scrolled page whose text no longer has the sentence there', async () => {
    await open(1500, 2400)
    expect(moves.at(-1)).toBe(Math.round(2400 - LINE))
  })

  it('beside a picture, stays where the browser put it back', async () => {
    await open(1590, 1590 + LINE + 120, { gap: 120 })
    expect(moves).toEqual([])
  })

  it('beside a picture, goes to the same part of it where the text has moved', async () => {
    await open(1500, 2400, { gap: 120 })
    expect(moves.at(-1)).toBe(Math.round(2400 - LINE - 120))
  })
})

describe('where the page is as it scrolls', () => {
  it('is told with each scroll, and once more when it comes to rest: at the top, or below it', async () => {
    const scrolled = await open(900, 0, { held: true })
    y = 0
    window.dispatchEvent(new Event('scroll'))
    expect(scrolled).toEqual([[true, false]])
    await vi.waitFor(() => expect(scrolled.at(-1)).toEqual([true, true]))
    y = 300
    window.dispatchEvent(new Event('scroll'))
    window.dispatchEvent(new Event('scroll'))
    expect(scrolled.slice(2)).toEqual([
      [false, false],
      [false, false],
    ])
    await vi.waitFor(() => expect(scrolled.at(-1)).toEqual([false, true]))
    expect(scrolled).toHaveLength(5)
  })
})

describe('the place saved', () => {
  const place = () => readReadingProgress().find(({ id }) => id === ARTICLE)
  const scrollTo = (to: number) => {
    y = to
    window.dispatchEvent(new Event('scroll'))
  }
  const frame = () => new Promise((done) => requestAnimationFrame(done))

  it('drops a pending save when another tab cleared history before this tab heard about it', async () => {
    const told = await open(900, 0, { held: true })
    laidOut()
    await frame()
    scrollTo(1000)
    const calls = told.length
    clearReadingPlaces()
    scrollTo(1050)
    expect(told).toHaveLength(calls)
    window.dispatchEvent(new Event('pagehide'))
    expect(place()).toBeUndefined()
    window.dispatchEvent(new Event('popstate'))
    scrollTo(1100)
    window.dispatchEvent(new Event('pagehide'))
    expect(place()).toBeUndefined()
    window.dispatchEvent(new Event('wheel'))
    scrollTo(1200)
    window.dispatchEvent(new Event('pagehide'))
    expect(place()?.offset).toBe(0.3)
  })

  it('does not revive a place removed in a second tab during the save delay', async () => {
    const { savePlace, removePlace } = await import('@/hooks/read/readingPlace')
    const onSave = vi.fn()
    savePlace({
      articleId: ARTICLE,
      href: '/writer/title',
      title: 'Title',
      percent: 0.5,
      sentence: 'One.',
      updatedAt: 1,
    })
    await open(900, 0, { held: true, onSave })
    laidOut()
    await frame()
    scrollTo(1000)
    expect(removePlace(ARTICLE)).not.toBeNull()
    window.dispatchEvent(new Event('pagehide'))
    expect(onSave).not.toHaveBeenCalled()
    expect(place()).toBeUndefined()
  })

  it('discards a suspended save and ignores wheel input inside a sheet when Back closes it', async () => {
    await open(900, 0, { held: true })
    laidOut()
    await frame()
    scrollTo(1000)
    clearReadingPlaces()
    window.dispatchEvent(new Event('pageshow'))
    const dialog = document.createElement('dialog')
    dialog.setAttribute('open', '')
    document.body.appendChild(dialog)
    try {
      window.dispatchEvent(new Event('wheel'))
      window.dispatchEvent(new Event('popstate'))
    } finally {
      dialog.remove()
    }
    scrollTo(1050)
    window.dispatchEvent(new Event('pagehide'))
    expect(place()).toBeUndefined()
    window.dispatchEvent(new Event('wheel'))
    scrollTo(1200)
    window.dispatchEvent(new Event('pagehide'))
    expect(place()?.offset).toBe(0.3)
  })

  it('is where the reader scrolled', async () => {
    await open(900, 0, { held: true })
    laidOut()
    await frame()
    scrollTo(1000)
    await vi.waitFor(() => expect(place()?.offset).toBe(0.25))
  })

  it('stays as it was where the text is laid out again and the browser scrolls the page', async () => {
    await open(900, 0, { held: true })
    laidOut()
    await frame()
    scrollTo(1000)
    await vi.waitFor(() => expect(place()?.offset).toBe(0.25))
    const before = place()
    // Said before the observer runs, and with the frame after it.
    height = 5000
    scrollTo(1034)
    laidOut()
    scrollTo(1035)
    window.dispatchEvent(new Event('pagehide'))
    expect(place()).toEqual(before)
    // The reader's next scroll counts, in the new layout.
    await frame()
    scrollTo(1500)
    await vi.waitFor(() => expect(place()?.offset).toBe(0.3))
  })

  // Tab to a link, find in page, a click on the scroll bar's track: one jump,
  // and no input that tells of it.
  it.each([
    ['down', 1000, 2424, 0.6],
    ['up', 3000, 808, 0.2],
  ])(
    'is where one jump %s went, longer than the new room of the text can explain',
    async (_, from, to, offset) => {
      await open(900, 0, { held: true })
      laidOut()
      await frame()
      scrollTo(from)
      await vi.waitFor(() => expect(place()?.offset).toBe(from / 4000))
      height = 4040
      scrollTo(to)
      laidOut()
      await vi.waitFor(() => expect(place()?.offset).toBe(offset))
    }
  )

  // The browser keeps the lines in view where they are, and scrolls no further
  // than the page has changed.
  describe('stays as it was', () => {
    async function staysWhere(after: () => void, touched?: () => boolean) {
      await open(900, 0, { held: true, touched })
      laidOut()
      await frame()
      scrollTo(1000)
      await vi.waitFor(() => expect(place()?.offset).toBe(0.25))
      const before = place()
      after()
      // Longer than a place waits to be saved.
      await new Promise((done) => setTimeout(done, 250))
      window.dispatchEvent(new Event('pagehide'))
      expect(place()).toEqual(before)
    }

    it('where the page scrolled as far as the text grew, twice in a row', () =>
      staysWhere(() => {
        for (const grown of [90, 180]) {
          height = 4000 + grown
          scrollTo(1000 + grown)
          laidOut()
        }
      }))

    it('where the text grew, shrank and grew again before the one scroll for all', () =>
      staysWhere(() => {
        for (const now of [4300, 4010, 4030]) {
          height = now
          laidOut()
        }
        scrollTo(1320)
      }))

    it('where a picture above the text took its room in the same frame', () =>
      staysWhere(() => {
        around += 300
        height = 4040
        scrollTo(1340)
        laidOut()
      }))

    it('where lines moved both ways, a line or two further than the page grew', () =>
      staysWhere(() => {
        height = 4031
        scrollTo(1000 + 31 + 62)
        laidOut()
      }))

    it('where nobody has touched the page: the browser brought that scroll back', () =>
      staysWhere(
        () => {
          height = 4040
          scrollTo(2424)
          laidOut()
        },
        () => false
      ))
  })

  it('is where the reader scrolled as the text was laid out again', async () => {
    await open(900, 0, { held: true })
    laidOut()
    height = 5000
    window.dispatchEvent(new Event('wheel'))
    scrollTo(1500)
    laidOut()
    window.dispatchEvent(new Event('pagehide'))
    expect(place()?.offset).toBe(0.3)
  })
})

// A sheet that was opened and closed has an entry of its own, and the browser
// keeps a scroll for each entry.
describe('the scroll the browser brings back', () => {
  const place = () => readReadingProgress().find(({ id }) => id === ARTICLE)
  const scrollTo = (to: number) => {
    y = to
    window.dispatchEvent(new Event('scroll'))
  }
  const step = () => window.dispatchEvent(new PopStateEvent('popstate'))
  const tick = () => new Promise<void>((done) => queueMicrotask(done))
  beforeEach(() => {
    history.replaceState({ app: true }, '')
    noteVisit()
    // The browser says so before the next frame.
    vi.mocked(window.scrollTo).mockImplementation(((to: ScrollToOptions) => {
      y = to.top!
      queueMicrotask(() => window.dispatchEvent(new Event('scroll')))
    }) as typeof window.scrollTo)
  })
  afterEach(() => {
    clearVisits()
    history.replaceState(null, '')
    document.body.replaceChildren()
  })
  /** The reader scrolled here some time ago. */
  const readOn = async (to: number) => {
    const scrolled = await open(900, 0, { held: true })
    window.dispatchEvent(new Event('wheel'))
    scrollTo(to)
    await vi.waitFor(() => expect(scrolled.at(-1)).toEqual([false, true]))
    scrolled.length = 0
    return scrolled
  }

  it('on a step inside the visit, does not move the reader or their place', async () => {
    const scrolled = await readOn(2000)
    // Saved by a timer of its own, set just after the one that says "at rest".
    await vi.waitFor(() => expect(place()?.offset).toBe(0.5))
    const before = place()
    step()
    scrollTo(700)
    expect(y).toBe(2000)
    await tick()
    // A closed sheet's entry is stepped over: twice.
    y = 710
    step()
    scrollTo(710)
    expect(y).toBe(2000)
    await tick()
    window.dispatchEvent(new Event('pagehide'))
    expect(place()).toEqual(before)
    expect(scrolled).toEqual([])
  })

  it('goes back to where the reader was, where the browser scrolled before it said that there was a step', async () => {
    await readOn(2000)
    y = 710
    step()
    scrollTo(640)
    expect(y).toBe(2000)
  })

  it('goes back there on two steps in a row, before the page has told of its way back', async () => {
    await readOn(2000)
    step()
    scrollTo(700)
    step()
    scrollTo(640)
    expect(y).toBe(2000)
  })

  it('on a step inside the visit, leaves a reader at the title there', async () => {
    await open(0, 0, { held: true })
    step()
    scrollTo(700)
    expect(y).toBe(0)
  })

  it.each(['wheel', 'keydown', 'pointerdown', 'focusin'])(
    'lets the reader go on at once (%s)',
    async (input) => {
      await open(900, 0, { held: true })
      step()
      window.dispatchEvent(new Event(input))
      scrollTo(1000)
      expect(y).toBe(1000)
      await vi.waitFor(() => expect(place()?.offset).toBe(0.25))
    }
  )

  it('undoes one scroll only: a scroll after it is the reader, whatever they scroll with', async () => {
    await readOn(2000)
    step()
    scrollTo(700)
    expect(y).toBe(2000)
    await tick()
    scrollTo(2400)
    expect(y).toBe(2400)
    await vi.waitFor(() => expect(place()?.offset).toBe(0.6))
  })

  it('where Back closed a sheet, holds as the sheet gives its focus back, and ends as focus moves on', async () => {
    document.body.innerHTML = '<dialog open></dialog><button>Share</button>'
    const focus = (relatedTarget: Element | null) =>
      window.dispatchEvent(new FocusEvent('focusin', { relatedTarget }))
    await readOn(2000)
    step()
    focus(document.querySelector('dialog'))
    focus(null)
    scrollTo(700)
    expect(y).toBe(2000)
    await tick()
    step()
    focus(document.querySelector('button'))
    scrollTo(2400)
    expect(y).toBe(2400)
  })

  it('on a step to another visit, stands', async () => {
    await open(900, 0, { held: true })
    history.replaceState({ app: true }, '')
    noteVisit()
    step()
    scrollTo(700)
    expect(y).toBe(700)
  })

  describe('a moment after the page loaded and went to their place', () => {
    const loaded = () =>
      open(0, 1600 + LINE - 25, { visited: { ratio: 0.5, offset: 0.4 } })
    const frames = async () => {
      for (let i = 0; i < 3; i++)
        await new Promise((done) => requestAnimationFrame(done))
    }

    describe('a change in the text after returning to a sentence', () => {
      const gap = 46
      const readAgain = async () => {
        await open(0, 1600 + LINE + gap, {
          gap,
          visited: { ratio: 0.5, offset: 0.4 },
        })
        laidOut()
        expect(y).toBe(1600)
      }
      const grow = (above: number) => {
        height += 60
        shiftedBy += above
        // WebKit can lay out the text again without a scroll event.
        laidOut()
      }

      // Reflow can land after scrollTo, but before the next animation
      // frame tells the rest of the reader that the place is back.
      const betweenFrames = async (
        input?: string,
        observe = true,
        { brought, taller = 60 }: { brought?: number; taller?: number } = {}
      ) => {
        const scroll = vi.mocked(window.scrollTo)
        const original = scroll.getMockImplementation()! as (
          o: ScrollToOptions
        ) => void
        scroll.mockImplementationOnce(((to: ScrollToOptions) => {
          original(to)
          queueMicrotask(() => {
            if (input) window.dispatchEvent(new Event(input))
            height += taller
            shiftedBy += 60
            if (brought !== undefined) y = brought
            if (observe) laidOut()
          })
        }) as typeof window.scrollTo)
        await open(0, 1600 + LINE + gap, {
          gap,
          visited: { ratio: 0.5, offset: 0.4 },
        })
        await frames()
        expect(shiftedBy).toBe(60)
      }

      it.each([true, false])(
        'checks the gap before announcing the return (resize reported: %s)',
        async (observe) => {
          const before = place()
          await betweenFrames(undefined, observe)
          expect(y).toBe(1660)
          expect(place()).toEqual(before)
        }
      )

      // A page that loads again gets its old scroll from the browser, which
      // can be there before the next frame and say nothing after it.
      it.each([true, false])(
        'goes to the sentence where the browser also brought its scroll then (resize reported: %s)',
        async (observe) => {
          const before = place()
          await betweenFrames(undefined, observe, { brought: 1500 })
          expect(y).toBe(1660)
          expect(place()).toEqual(before)
        }
      )

      // The reading font can take a sentence to the next row, and the text
      // stays as tall: no resize tells of it.
      describe('where a font moves the sentence and the text stays as tall', () => {
        const fonts = new EventTarget()
        const arrives = async (above: number) => {
          shiftedBy += above
          fonts.dispatchEvent(new Event('loadingdone'))
          await frames()
        }
        beforeEach(() =>
          Object.defineProperty(document, 'fonts', {
            configurable: true,
            value: fonts,
          })
        )
        afterEach(() => void Reflect.deleteProperty(document, 'fonts'))

        it('goes to it between the frames of the return', async () => {
          await betweenFrames(undefined, false, { taller: 0 })
          expect(y).toBe(1660)
        })

        it('goes to it after the page has come back, twice', async () => {
          const before = place()
          await readAgain()
          await arrives(30)
          expect(y).toBe(1630)
          await arrives(-30)
          expect(y).toBe(1600)
          expect(place()).toEqual(before)
        })

        it('goes to it between the frames of a correction', async () => {
          await readAgain()
          grow(60)
          await new Promise((done) => requestAnimationFrame(done))
          expect(y).toBe(1660)
          shiftedBy += 30
          await frames()
          expect(y).toBe(1690)
        })

        it.each(['wheel', 'touchmove', 'keydown', 'pointerdown', 'focusin'])(
          'leaves the page alone after %s',
          async (input) => {
            await readAgain()
            window.dispatchEvent(new Event(input))
            await arrives(30)
            expect(y).toBe(1600)
          }
        )

        it('leaves the page alone once the hold ends', async () => {
          await readAgain()
          await new Promise((done) => setTimeout(done, 1050))
          await arrives(30)
          expect(y).toBe(1600)
        })

        it('hears no font of an article that was left', async () => {
          await readAgain()
          await act(async () => root!.unmount())
          root = null
          await arrives(30)
          expect(y).toBe(1600)
        })
      })

      it('keeps the gap on the very first resize after the return', async () => {
        await open(0, 1600 + LINE + gap, {
          gap,
          visited: { ratio: 0.5, offset: 0.4 },
        })
        grow(60)
        await frames()
        expect(y).toBe(1660)
      })

      it.each(['focusin', 'keydown'])(
        'does not reapply the gap after %s between frames',
        async (input) => {
          await betweenFrames(input)
          grow(60)
          await frames()
          expect(y).toBe(1600)
        }
      )

      describe('more layout changes during the same return', () => {
        const afterFirst = async () => {
          await readAgain()
          grow(60)
          await frames()
          expect(y).toBe(1660)
        }

        it('keeps the same sentence through a second shift and a smaller font', async () => {
          const before = place()
          await afterFirst()
          grow(60)
          await frames()
          expect(y).toBe(1720)
          height -= 40
          shiftedBy -= 40
          laidOut()
          await frames()
          expect(y).toBe(1680)
          window.dispatchEvent(new Event('pagehide'))
          expect(place()).toEqual(before)
        })

        it('keeps the gap when the next shift lands between correction frames', async () => {
          await readAgain()
          grow(60)
          await new Promise((done) => requestAnimationFrame(done))
          grow(60)
          await frames()
          expect(y).toBe(1720)
        })

        it('does not spend a correction on a picture below the reader', async () => {
          await afterFirst()
          const calls = vi.mocked(window.scrollTo).mock.calls.length
          grow(0)
          await frames()
          expect(window.scrollTo).toHaveBeenCalledTimes(calls)
          grow(60)
          await frames()
          expect(y).toBe(1720)
        })

        it.each(['wheel', 'touchmove', 'keydown', 'pointerdown', 'focusin'])(
          'stops after the first shift on %s',
          async (input) => {
            await afterFirst()
            grow(60)
            window.dispatchEvent(new Event(input))
            await frames()
            expect(y).toBe(1660)
          }
        )

        it.each(['before resize', 'after resize', 'with no scroll event'])(
          'never reverses a scrollbar move %s',
          async (when) => {
            await afterFirst()
            if (when === 'after resize') grow(60)
            if (when === 'with no scroll event') y = 2080
            else scrollTo(2080)
            if (when !== 'after resize') grow(60)
            await frames()
            expect(y).toBe(2080)
          }
        )

        it('does not reverse a silent scrollbar move after the next shift', async () => {
          await afterFirst()
          grow(60)
          y = 2080
          await frames()
          expect(y).toBe(2080)
        })

        it('ends the hold when the reader had moved at the layout, even back by the next frame', async () => {
          await afterFirst()
          y = 2080
          grow(60)
          y = 1660
          await frames()
          expect(y).toBe(1660)
        })

        it('never reverses a scrollbar move between the two frames of a correction', async () => {
          await readAgain()
          grow(60)
          await new Promise((done) => requestAnimationFrame(done))
          expect(y).toBe(1660)
          y = 2080
          height += 60
          shiftedBy += 60
          await frames()
          expect(y).toBe(2080)
        })

        it('keeps the new place of a reader who moved the scrollbar once', async () => {
          const before = place()
          await afterFirst()
          scrollTo(2080)
          await vi.waitFor(() => expect(place()).not.toEqual(before))
          expect(y).toBe(2080)
        })

        it('leaves a place removed between the changes alone', async () => {
          await afterFirst()
          grow(60)
          clearReadingPlaces()
          await frames()
          expect(y).toBe(1660)
        })

        it('does not extend the original deadline on a correction', async () => {
          await readAgain()
          await new Promise((done) => setTimeout(done, 400))
          grow(60)
          await frames()
          expect(y).toBe(1660)
          await new Promise((done) => setTimeout(done, 650))
          grow(60)
          await frames()
          expect(y).toBe(1660)
        })
      })

      describe('well inside a long sentence that begins inside a row', () => {
        const row = 30
        // Browsers scroll to whole pixels, and a sentence begins anywhere.
        const begins = 1600 - 45.4
        const top = () => begins + shiftedBy - y
        const inside = async () => {
          vi.mocked(window.scrollTo).mockImplementation(((
            to: ScrollToOptions
          ) => {
            y = Math.round(to.top!)
          }) as typeof window.scrollTo)
          await open(0, begins + LINE, {
            tall: 120,
            row,
            visited: { ratio: 0.5, offset: 0.4 },
          })
          laidOut()
          expect(y).toBe(1600)
        }
        /** The line is in the sentence, or at its very start. */
        const held = () => {
          expect(top()).toBeGreaterThan(-120)
          expect(top()).toBeLessThanOrEqual(1)
        }

        it('stays in it through three shifts', async () => {
          await inside()
          for (let n = 0; n < 3; n++) {
            grow(60)
            await frames()
            held()
          }
        })

        it('does not scroll again once its start is on the line', async () => {
          await inside()
          grow(60)
          await frames()
          held()
          const calls = vi.mocked(window.scrollTo).mock.calls.length
          window.dispatchEvent(new Event('scroll'))
          laidOut()
          await frames()
          expect(window.scrollTo).toHaveBeenCalledTimes(calls)
        })

        it.each(['wheel', 'keydown', 'a scrollbar'])(
          'lets the reader go on after the first shift (%s)',
          async (input) => {
            await inside()
            grow(60)
            await frames()
            if (input === 'a scrollbar') scrollTo(2080)
            else window.dispatchEvent(new Event(input))
            const left = y
            grow(60)
            await frames()
            expect(y).toBe(left)
          }
        )
      })

      it('keeps the gap when two lines appear above without scrolling', async () => {
        await readAgain()
        const before = place()
        grow(60)
        await frames()
        expect(y).toBe(1660)
        expect(place()).toEqual(before)
        // A new scroll is the reader’s, even if the hold has time left.
        scrollTo(2050)
        await frames()
        expect(y).toBe(2050)
      })

      it('leaves the page alone when the new lines are below', async () => {
        await readAgain()
        const calls = vi.mocked(window.scrollTo).mock.calls.length
        grow(0)
        await frames()
        expect(window.scrollTo).toHaveBeenCalledTimes(calls)
        expect(y).toBe(1600)
      })

      it.each(['wheel', 'touchmove', 'keydown', 'pointerdown', 'focusin'])(
        'respects %s before the new lines appear',
        async (input) => {
          await readAgain()
          window.dispatchEvent(new Event(input))
          grow(60)
          await frames()
          expect(y).toBe(1600)
        }
      )

      it.each(['wheel', 'touchmove', 'keydown', 'pointerdown', 'focusin'])(
        'respects %s before the next frame',
        async (input) => {
          await readAgain()
          grow(60)
          window.dispatchEvent(new Event(input))
          await frames()
          expect(y).toBe(1600)
        }
      )

      it('leaves a forgotten place alone', async () => {
        await readAgain()
        grow(60)
        clearReadingPlaces()
        await frames()
        expect(y).toBe(1600)
      })

      it('stops following the sentence once the hold ends', async () => {
        await readAgain()
        await new Promise((done) => setTimeout(done, 1050))
        grow(60)
        await frames()
        expect(y).toBe(1600)
      })
    })

    it('goes back to it, once', async () => {
      await loaded()
      expect(y).toBe(1600)
      const before = place()
      scrollTo(700)
      await vi.waitFor(() => expect(y).toBe(1600))
      await frames()
      window.dispatchEvent(new Event('pagehide'))
      expect(place()).toEqual(before)
      scrollTo(2400)
      await frames()
      expect(y).toBe(2400)
    })

    it.each(['wheel', 'keydown', 'pointerdown', 'focusin'])(
      'lets the reader go on at once (%s)',
      async (input) => {
        await loaded()
        window.dispatchEvent(new Event(input))
        scrollTo(2400)
        await frames()
        expect(y).toBe(2400)
      }
    )
  })
})

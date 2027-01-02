// @vitest-environment happy-dom
// An article opened again in a new tab goes to the sentence the reader was in.
// Where its text takes other room than before, the start of that sentence is at
// the reading line, and its first row can hold the end of the sentence before.
// The new visit keeps the sentence it went to, and not that other one: the next
// load of this tab returns to what the new visit kept.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LineEngine } from '@/components/read/LineEngine'
import { READ_BODY_ID } from '@/components/read/readIds'
import { stopReadingHere } from '@/hooks/read/clearReading'
import {
  clearReadingPlaces,
  readPlaces,
  savePlace,
} from '@/hooks/read/readingPlace'
import { clearVisits, visit } from '@/hooks/read/visit'
import { saveReadingProgress } from '@/lib/articles/readingProgress'
import { VISIT_FIELD } from '@/system/modalHistory'

vi.mock('@/hooks/read/useResumedIntent', () => ({
  useResumedIntent: () => null,
  useResumedIntentWithAccount: () => null,
}))

const BEFORE =
  'Every evening after the dishes she sat at the table and wrote down what had gone out and what had come in.'
const SAVED =
  'The kitchen smelled of soap and of the oranges she kept in a bowl by the window, and of the lamp.'
const TEXT = `${BEFORE} ${SAVED}`
const AT = TEXT.indexOf(SAVED)
const ARTICLE = { id: 'lamp', href: '/kim/lamp', title: 'The lamp' }
/** One row of the text: how many characters it holds, and how tall it is. */
const COLUMN = 40
const ROW = 30
/** What stands below this paragraph. */
let tail = 4000

let y = 0
/** What stands above this paragraph. */
let room = 1000
let root: Root | null = null
/** What a reader does between the page's own scroll and the next frame. */
let meanwhile: (() => void) | undefined
/** What the page does where its text has taken other room. */
let laidOut: (() => void)[] = []
/** The page's fonts, all there: a case can say that one more has come. */
const fonts = Object.assign(new EventTarget(), {
  ready: Promise.resolve(),
  status: 'loaded',
})
/** One more font begins to load. The answer says that it has come, as Safari's
 * engine does: by `ready` alone, with no event. With `more`, others still load. */
function beginFont() {
  let come = () => {}
  fonts.status = 'loading'
  fonts.ready = new Promise<void>((resolve) => (come = resolve))
  fonts.dispatchEvent(new Event('loading'))
  return async (more = false) => {
    if (!more) fonts.status = 'loaded'
    come()
    await wait(60)
  }
}

const line = () => window.innerHeight / 3
const rowOf = (at: number) => Math.floor(at / COLUMN)
const rows = rowOf(TEXT.length - 1) + 1
const rowsOf = (text: string) => Math.ceil(text.length / COLUMN) + 1
const height = () => room + rows * ROW + tail
const box = (top: number, bottom: number) =>
  ({
    top,
    bottom,
    height: bottom - top,
    left: 0,
    right: 300,
    width: 300,
  }) as DOMRect
/** How far below the reading line the saved sentence begins. */
const start = () => room + rowOf(AT) * ROW - y - line()

/** `from` is where the browser has the page already, `picture` says whether the
 * one picture of the article is there. */
async function load({
  from = 0,
  picture,
}: { from?: number; picture?: () => boolean } = {}) {
  y = from
  document.body.innerHTML = `<div id="${READ_BODY_ID}"><p>${TEXT}</p>${picture ? '<img alt="">' : ''}</div><div id="host"></div>`
  const body = document.getElementById(READ_BODY_ID)!
  if (picture)
    Object.defineProperty(body.querySelector('img')!, 'complete', {
      configurable: true,
      get: picture,
    })
  body.getBoundingClientRect = () => box(-y, height() - y)
  body.querySelector('p')!.getBoundingClientRect = () =>
    box(room - y, room + rows * ROW - y)
  root = createRoot(document.getElementById('host')!)
  await act(async () =>
    root!.render(
      createElement(LineEngine, {
        article: ARTICLE as never,
        locked: false,
        kept: [],
        keptOnServer: undefined,
        tippedHere: [],
        tippedBefore: [],
        onPassage: () => {},
        onKeep: () => {},
        onResumeCeiling: () => {},
        onArrival: () => {},
        api: { current: null },
      })
    )
  )
  await act(async () => vi.advanceTimersByTimeAsync(100))
}
const leave = async () => {
  await act(async () => root?.unmount())
  root = null
}

beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  vi.useFakeTimers()
  sessionStorage.clear()
  clearReadingPlaces()
  clearVisits()
  localStorage.clear()
  history.replaceState({ __NA: true }, '', ARTICLE.href)
  room = 1000
  tail = 4000
  Object.defineProperty(document, 'fonts', { configurable: true, value: fonts })
  meanwhile = undefined
  laidOut = []
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private callback: () => void) {}
      observe(node: Element) {
        if (node.id === READ_BODY_ID) laidOut.push(this.callback)
      }
      unobserve() {}
      disconnect() {
        laidOut = laidOut.filter((callback) => callback !== this.callback)
      }
    }
  )
  Object.defineProperty(window, 'scrollY', { configurable: true, get: () => y })
  vi.spyOn(window, 'scrollTo').mockImplementation(((to: ScrollToOptions) => {
    y = Math.round(to.top!)
    if (meanwhile) requestAnimationFrame(meanwhile)
    meanwhile = undefined
  }) as typeof window.scrollTo)
  vi.spyOn(Range.prototype, 'getBoundingClientRect').mockImplementation(
    function (this: Range) {
      return box(
        room + rowOf(this.startOffset) * ROW - y,
        room +
          (rowOf(Math.max(this.startOffset, this.endOffset - 1)) + 1) * ROW -
          y
      )
    }
  )
  // An earlier visit, in another tab: 45 px into the saved sentence.
  y = room + rowOf(AT) * ROW + 45 - line()
  const offset = y / height()
  const ratio = (y + window.innerHeight) / height()
  savePlace({
    articleId: ARTICLE.id,
    href: ARTICLE.href,
    title: ARTICLE.title,
    sentence: SAVED,
    percent: ratio,
    at: AT,
    gap: 0,
    updatedAt: Date.now(),
    finished: false,
  })
  saveReadingProgress({ id: ARTICLE.id, ratio, offset })
})

afterEach(async () => {
  await leave()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  Reflect.deleteProperty(document, 'fonts')
  fonts.ready = Promise.resolve()
  fonts.status = 'loaded'
})

const wait = (ms: number) =>
  act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
/** The text above takes `px` more room. The page itself scrolls nothing. */
async function grow(px: number) {
  room += px
  for (const callback of [...laidOut]) callback()
  await wait(60)
}

/** A font moves the sentence by a row, and the text stays as tall. */
const moveRow = (by: number) => {
  room += by
  tail -= by
}

/** The reader moves the page by `px`: with an input, or with none at all. */
const reads = (input: string, px: number) =>
  act(async () => {
    if (input !== 'a scrollbar') {
      const event =
        input === 'Tab' || input.startsWith('key')
          ? new KeyboardEvent('keydown', {
              key: input === 'Tab' ? 'Tab' : 'PageDown',
            })
          : new Event(input)
      window.dispatchEvent(event)
    }
    y += px
    window.dispatchEvent(new Event('scroll'))
  })

describe('an article opened again in a new tab', () => {
  it('has the sentence before in the first row of the saved one', () => {
    expect(AT % COLUMN).toBeGreaterThan(0)
    expect(rowOf(AT)).toBeGreaterThan(0)
  })

  it('keeps the saved sentence where the text is as it was', async () => {
    await load()
    expect(Math.round(start())).toBe(-45)
    expect(visit()?.place).toMatchObject({ at: AT, gap: 0 })
  })

  it('keeps the saved sentence where its start is at the line', async () => {
    room += 60
    await load()
    expect(Math.abs(start())).toBeLessThanOrEqual(1)
    expect(visit()?.place?.at).toBe(AT)
  })

  it('is at the start of that sentence after the next load, with other room again', async () => {
    room += 60
    await load()
    await leave()
    room += 70
    await load()
    expect(Math.abs(start())).toBeLessThanOrEqual(1)
    expect(visit()?.place?.at).toBe(AT)
  })

  it('keeps the sentence at the line where the reader scrolled before the page had come back', async () => {
    room += 60
    meanwhile = () => void (y -= 2 * ROW)
    await load()
    expect(Math.round(start())).toBe(2 * ROW)
    expect(visit()?.place?.at).toBe(0)
  })

  it('keeps the sentence the reader goes to afterwards', async () => {
    room += 60
    await load()
    await act(async () => {
      window.dispatchEvent(new Event('wheel'))
      y -= 2 * ROW
      window.dispatchEvent(new Event('scroll'))
      await vi.advanceTimersByTimeAsync(200)
    })
    expect(visit()?.place?.at).toBe(0)
    expect(readPlaces()[0]?.at).toBe(0)
  })

  describe('whose text takes more room after the page has come back', () => {
    it.each([
      ['its start is at the line', 60],
      ['the line is inside it', 0],
    ])('stays at the saved sentence, twice, where %s', async (_, first) => {
      room += first
      await load()
      const kept = readPlaces()
      for (const px of [60, 60]) {
        await grow(px)
        expect(start()).toBeLessThanOrEqual(1)
        expect(start()).toBeGreaterThan(-rowsOf(SAVED) * ROW)
      }
      await wait(1500)
      expect(visit()?.place?.at).toBe(AT)
      expect(readPlaces()).toEqual(kept)
    })

    it.each(['a scrollbar', 'wheel', 'touchmove', 'keydown', 'pointerdown'])(
      'leaves a reader who moved before the first change where they are (%s)',
      async (input) => {
        room += 60
        await load()
        await reads(input, 300)
        const left = y
        await grow(60)
        await grow(60)
        expect(y).toBe(left)
      }
    )

    it.each(['a scrollbar', 'wheel', 'touchmove', 'keydown', 'pointerdown'])(
      'leaves a reader who moved between the two changes where they are (%s)',
      async (input) => {
        room += 60
        await load()
        await grow(60)
        expect(Math.abs(start())).toBeLessThanOrEqual(1)
        await reads(input, 300)
        const left = y
        await grow(60)
        expect(y).toBe(left)
      }
    )

    it('leaves a reader who moved the scrollbar before the page had come back', async () => {
      room += 60
      meanwhile = () => void (y += 400)
      await load()
      const left = y
      await grow(60)
      await grow(60)
      expect(y).toBe(left)
    })

    it('leaves that reader there where the text changed in the same moment', async () => {
      room += 60
      meanwhile = () => {
        y += 400
        room += 60
      }
      await load()
      const left = y
      expect(Math.round(start())).toBe(60 - 400)
      await grow(60)
      expect(y).toBe(left)
    })

    it('goes to the sentence where the text changed in the frame after the scroll', async () => {
      room += 60
      meanwhile = () => void (room += 60)
      await load()
      expect(Math.abs(start())).toBeLessThanOrEqual(1)
    })

    it('goes to the sentence where a font moved it and the text stayed as tall', async () => {
      room += 60
      meanwhile = () => moveRow(ROW)
      await load()
      expect(Math.abs(start())).toBeLessThanOrEqual(1)
      moveRow(-ROW)
      fonts.dispatchEvent(new Event('loadingdone'))
      await wait(60)
      expect(Math.abs(start())).toBeLessThanOrEqual(1)
      expect(visit()?.place?.at).toBe(AT)
    })

    it('leaves a reader who moved the scrollbar before that font came', async () => {
      room += 60
      await load()
      await reads('a scrollbar', 300)
      const left = y
      moveRow(ROW)
      fonts.dispatchEvent(new Event('loadingdone'))
      await wait(60)
      expect(y).toBe(left)
    })

    describe('in an engine that does not say when a font has come', () => {
      it('goes to the sentence once the font is there', async () => {
        room += 60
        await load()
        const fontIsThere = beginFont()
        moveRow(ROW)
        expect(Math.round(start())).toBe(ROW)
        await fontIsThere()
        expect(Math.abs(start())).toBeLessThanOrEqual(1)
        expect(visit()?.place?.at).toBe(AT)
      })

      it('does so for a font that began to load before the page was ready', async () => {
        room += 60
        const fontIsThere = beginFont()
        await load()
        moveRow(ROW)
        await fontIsThere()
        expect(Math.abs(start())).toBeLessThanOrEqual(1)
      })

      it('does so for a second font too', async () => {
        room += 60
        await load()
        for (const by of [ROW, -ROW]) {
          const fontIsThere = beginFont()
          moveRow(by)
          await fontIsThere()
          expect(Math.abs(start())).toBeLessThanOrEqual(1)
        }
      })

      it.each(['a scrollbar', 'wheel', 'touchmove', 'keydown', 'pointerdown'])(
        'leaves a reader who moved while the font was loading (%s)',
        async (input) => {
          room += 60
          await load()
          const fontIsThere = beginFont()
          await reads(input, 300)
          const left = y
          moveRow(ROW)
          await fontIsThere()
          expect(y).toBe(left)
        }
      )

      it('leaves the page where a font came after the one second', async () => {
        room += 60
        await load()
        const fontIsThere = beginFont()
        await wait(1000)
        const left = y
        moveRow(ROW)
        await fontIsThere()
        expect(y).toBe(left)
      })

      it('moves nothing once the account of the page has ended', async () => {
        room += 60
        await load()
        const fontIsThere = beginFont()
        stopReadingHere()
        const left = y
        moveRow(ROW)
        await fontIsThere()
        expect(y).toBe(left)
      })

      it('moves nothing once the reader has left the article', async () => {
        room += 60
        await load()
        const fontIsThere = beginFont()
        await leave()
        const left = y
        moveRow(ROW)
        await fontIsThere()
        expect(y).toBe(left)
      })
    })

    describe('where a font is loading as the page opens', () => {
      /** The font is there: the text is three rows taller. On a page that is
       * scrolled already, Safari's engine scrolls along by one of them. */
      const taller = async (fontIsThere: () => Promise<void>) => {
        room += 3 * ROW
        if (y) y += ROW
        for (const callback of [...laidOut]) callback()
        await fontIsThere()
      }

      it('waits for it, and then goes to the sentence', async () => {
        room += 120
        const fontIsThere = beginFont()
        await load()
        expect(y).toBe(0)
        await taller(fontIsThere)
        expect(Math.abs(start())).toBeLessThanOrEqual(1)
        expect(visit()?.place?.at).toBe(AT)
      })

      it('waits for a second one too', async () => {
        room += 120
        const first = beginFont()
        await load()
        const second = beginFont()
        await first(true)
        expect(y).toBe(0)
        await taller(second)
        expect(Math.abs(start())).toBeLessThanOrEqual(1)
      })

      it('goes there without it after 200 ms', async () => {
        room += 120
        beginFont()
        await load()
        await wait(90)
        expect(y).toBe(0)
        await wait(60)
        expect(Math.abs(start())).toBeLessThanOrEqual(1)
      })

      it('goes there on the next load too, where the browser scrolled in that time', async () => {
        room += 120
        await load()
        await leave()
        const fontIsThere = beginFont()
        await load()
        y = 400
        window.dispatchEvent(new Event('scroll'))
        await taller(fontIsThere)
        expect(Math.abs(start())).toBeLessThanOrEqual(1)
      })

      it('does not wait once the page is back at its place', async () => {
        room += 60
        await load()
        beginFont()
        await grow(60)
        expect(Math.abs(start())).toBeLessThanOrEqual(1)
      })

      it.each(['a scrollbar', 'wheel', 'touchmove', 'keydown', 'pointerdown'])(
        'leaves a reader who moved in that time where they are (%s)',
        async (input) => {
          const fontIsThere = beginFont()
          await load()
          await reads(input, 300)
          await fontIsThere()
          await wait(200)
          expect(y).toBe(300)
        }
      )

      it('leaves a reader whom Tab moved in that time where they are, on the next load too', async () => {
        await load()
        await leave()
        const fontIsThere = beginFont()
        await load()
        await reads('Tab', 300)
        await fontIsThere()
        await wait(200)
        expect(y).toBe(300)
      })

      it('goes to the sentence where it was at a picture that took too long', async () => {
        let there = false
        await load({ picture: () => there })
        await wait(2000)
        room += 120
        const fontIsThere = beginFont()
        await grow(0)
        await taller(fontIsThere)
        there = true
        await grow(0)
        expect(Math.abs(start())).toBeLessThanOrEqual(1)
      })

      describe('on Back to a visit that the tab knows no more', () => {
        beforeEach(() => {
          history.replaceState(
            { __NA: true, [VISIT_FIELD]: 'forgotten' },
            '',
            ARTICLE.href
          )
          vi.spyOn(performance, 'getEntriesByType').mockImplementation(
            (kind) =>
              (kind === 'navigation'
                ? [{ type: 'back_forward', name: location.href }]
                : []) as unknown as PerformanceEntryList
          )
          room += 120
        })

        it('goes to the sentence where the browser scrolled along with the text', async () => {
          const fontIsThere = beginFont()
          await load({ from: 1500 })
          expect(y).toBe(1500)
          await taller(fontIsThere)
          expect(Math.abs(start())).toBeLessThanOrEqual(1)
        })

        it('goes to the sentence where the browser put its own scroll back only then', async () => {
          const fontIsThere = beginFont()
          await load()
          await reads('a scrollbar', 1500)
          await fontIsThere()
          expect(Math.abs(start())).toBeLessThanOrEqual(1)
        })

        it.each(['wheel', 'touchmove', 'keydown', 'pointerdown', 'Tab'])(
          'leaves a reader who moved in that time where they are (%s)',
          async (input) => {
            const fontIsThere = beginFont()
            await load({ from: 1500 })
            await reads(input, 300)
            await fontIsThere()
            await wait(200)
            expect(y).toBe(1800)
          }
        )
      })

      it('moves nothing once the reader has left the article in that time', async () => {
        const fontIsThere = beginFont()
        await load()
        await leave()
        await fontIsThere()
        await wait(200)
        expect(y).toBe(0)
      })

      it('moves nothing once the account of the page has ended in that time', async () => {
        const fontIsThere = beginFont()
        await load()
        stopReadingHere()
        await fontIsThere()
        await wait(200)
        expect(y).toBe(0)
      })
    })

    it('follows it for one second, and a change does not make that longer', async () => {
      room += 60
      await load()
      await wait(600)
      await grow(60)
      expect(Math.abs(start())).toBeLessThanOrEqual(1)
      await wait(400)
      const left = y
      await grow(60)
      expect(y).toBe(left)
    })
  })
})

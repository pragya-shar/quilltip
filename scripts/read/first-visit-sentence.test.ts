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
import {
  clearReadingPlaces,
  readPlaces,
  savePlace,
} from '@/hooks/read/readingPlace'
import { clearVisits, visit } from '@/hooks/read/visit'
import { saveReadingProgress } from '@/lib/articles/readingProgress'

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
const TAIL = 4000

let y = 0
/** What stands above this paragraph. */
let room = 1000
let root: Root | null = null
/** What a reader does between the page's own scroll and the next frame. */
let meanwhile: (() => void) | undefined

const line = () => window.innerHeight / 3
const rowOf = (at: number) => Math.floor(at / COLUMN)
const rows = rowOf(TEXT.length - 1) + 1
const height = () => room + rows * ROW + TAIL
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

async function load() {
  y = 0
  document.body.innerHTML = `<div id="${READ_BODY_ID}"><p>${TEXT}</p></div><div id="host"></div>`
  const body = document.getElementById(READ_BODY_ID)!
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
  meanwhile = undefined
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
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
})

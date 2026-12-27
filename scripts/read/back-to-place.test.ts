// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useReadingPosition } from '@/hooks/read/useReadingPosition'
import { saveReadingProgress } from '@/lib/articles/readingProgress'

const ARTICLE = 'k57rdfxtrartc1e0000000000000000001'
let root: Root | null = null
let moves: number[] = []

const LINE = window.innerHeight / 3
let y = 0

/** The article, with the page at `from` and the saved sentence `sentenceAt` px
 * into the text. Gives what it was told of where the page came to rest. */
async function open(from: number, sentenceAt: number, held = false) {
  y = from
  const body = document.createElement('div')
  body.getBoundingClientRect = () => ({ top: -y, height: 4000 }) as DOMRect
  const sentence = document.createRange()
  const box = () => ({ top: sentenceAt - y, height: 40 })
  sentence.getBoundingClientRect = () => box() as DOMRect
  const done = vi.fn()
  const tops: boolean[] = []
  function View() {
    useReadingPosition(ARTICLE, {
      body: () => body,
      sentence: () => sentence,
      there: () => box().top <= LINE && box().top + box().height > LINE,
      held: () => held,
      onRestored: done,
      onStop: (top) => tops.push(top),
    })
    return null
  }
  root = createRoot(document.createElement('div'))
  await act(async () => root!.render(createElement(View)))
  if (!held) await vi.waitFor(() => expect(done).toHaveBeenCalledTimes(1))
  return tops
}

beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  localStorage.clear()
  Object.defineProperty(window, 'scrollY', {
    configurable: true,
    get: () => y,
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
})

describe('back at a saved place', () => {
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
})

describe('where the page comes to rest', () => {
  it('is told once it stops: at the top, and below it again', async () => {
    const tops = await open(900, 0, true)
    y = 0
    window.dispatchEvent(new Event('scroll'))
    expect(tops).toEqual([])
    await vi.waitFor(() => expect(tops).toEqual([true]))
    y = 300
    window.dispatchEvent(new Event('scroll'))
    await vi.waitFor(() => expect(tops).toEqual([true, false]))
  })
})

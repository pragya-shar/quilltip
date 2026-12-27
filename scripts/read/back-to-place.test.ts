// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useReadingPosition } from '@/hooks/read/useReadingPosition'
import { saveReadingProgress } from '@/lib/articles/readingProgress'

const ARTICLE = 'k57rdfxtrartc1e0000000000000000001'
let root: Root | null = null
let moves: number[] = []

/** The article, with the page at `y` and the saved sentence at the reading
 * line or not. Gives the places the page was moved to. */
async function open(y: number, there: boolean) {
  Object.defineProperty(window, 'scrollY', { value: y, configurable: true })
  const body = document.createElement('div')
  body.getBoundingClientRect = () => ({ top: -y, height: 4000 }) as DOMRect
  const sentence = document.createRange()
  sentence.getBoundingClientRect = () => ({ top: 100, height: 20 }) as DOMRect
  const restored = vi.fn()
  function View() {
    useReadingPosition(ARTICLE, {
      body: () => body,
      sentence: () => sentence,
      there: () => there,
      onRestored: restored,
    })
    return null
  }
  root = createRoot(document.createElement('div'))
  await act(async () => root!.render(createElement(View)))
  await vi.waitFor(() => expect(restored).toHaveBeenCalledTimes(1))
}

beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  localStorage.clear()
  saveReadingProgress({ id: ARTICLE, ratio: 0.5, offset: 0.4 })
  moves = []
  vi.spyOn(window, 'scrollTo').mockImplementation(((to: ScrollToOptions) => {
    moves.push(Math.round(to.top!))
  }) as typeof window.scrollTo)
})

afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  vi.restoreAllMocks()
})

describe('back at a saved place', () => {
  it('does not move a page the browser already put back', async () => {
    await open(1500, true)
    expect(moves).toEqual([])
  })

  it('moves a scrolled page whose text no longer has the sentence there', async () => {
    await open(1500, false)
    expect(moves).toEqual([Math.round(1500 + 100 - window.innerHeight / 3)])
  })

  it('moves a page still at its top', async () => {
    await open(0, true)
    expect(moves).toEqual([Math.round(100 - window.innerHeight / 3)])
  })
})

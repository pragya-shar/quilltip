// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest'
import { READ_ON_PX, readerReadOn } from '@/components/read/readingInput'

type Article = HTMLElement & { qtReadingInputPath?: string }

describe('whether the reader has read on', () => {
  let article: Article
  /** The page stands at `y`; iOS stretches it above its top, below 0. */
  const at = (y: number) =>
    Object.defineProperty(window, 'scrollY', { configurable: true, value: y })

  beforeEach(() => {
    article = document.createElement('div')
    article.qtReadingInputPath = location.pathname
  })

  it('counts from the top of the page', () => {
    at(READ_ON_PX - 1)
    expect(readerReadOn(article)).toBe(false)
    at(READ_ON_PX)
    expect(readerReadOn(article)).toBe(true)
  })

  it('counts from where the page was put, up or down', () => {
    for (const [y, readOn] of [
      [500, false],
      [500 + READ_ON_PX - 1, false],
      [500 + READ_ON_PX, true],
      [500 - READ_ON_PX + 1, false],
      [500 - READ_ON_PX, true],
      [0, true],
    ] as const) {
      at(y)
      expect(readerReadOn(article, 500), `${y}`).toBe(readOn)
    }
  })

  it('takes a page pulled down past its top as at its top', () => {
    at(-2 * READ_ON_PX)
    expect(readerReadOn(article)).toBe(false)
  })

  it('is not so for a reader who has not touched this page', () => {
    at(1000)
    delete article.qtReadingInputPath
    expect(readerReadOn(article)).toBe(false)
    expect(readerReadOn(null)).toBe(false)
  })
})

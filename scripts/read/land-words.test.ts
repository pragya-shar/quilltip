// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { landOnWords } from '@/components/read/landWords'
import { textVersion, wordsAnchor } from '@/lib/passages/textVersion'

vi.mock('@/components/read/landWords.css', () => ({}))

const TEXT = 'A slow river turns. 👩‍🚀 waits by the bank.'

/** The article's text, in two blocks as the page draws them. */
const article = () => {
  document.body.innerHTML = '<div id="read-body"><p></p><p></p></div>'
  const [first, second] = document.querySelectorAll('p')
  first!.textContent = TEXT.slice(0, 19)
  second!.textContent = TEXT.slice(19)
  return document.getElementById('read-body')!
}

/** Opens the page at an address that names a place in one text. */
const open = (startOffset: number, endOffset: number, text = TEXT) =>
  history.replaceState(
    { __NA: true },
    '',
    `#${wordsAnchor({ version: textVersion(text), startOffset, endOffset })}`
  )

const scrolled = vi.spyOn(window, 'scrollBy').mockImplementation(() => {})

beforeEach(() => {
  sessionStorage.clear()
  history.replaceState({ __NA: true }, '', location.pathname)
  scrolled.mockClear()
})

describe('landing on words an address names', () => {
  it('answers yes when the words are in this text', () => {
    open(2, 12)
    expect(landOnWords(article())).toBe(true)
    expect(scrolled).toHaveBeenCalledTimes(1)
  })

  it('answers yes for a reader who has read on, and leaves them there', () => {
    open(2, 12)
    const root = article() as HTMLElement & { qtReadingInputPath?: string }
    root.qtReadingInputPath = location.pathname
    const y = vi.spyOn(window, 'scrollY', 'get').mockReturnValue(900)
    expect(landOnWords(root)).toBe(true)
    y.mockRestore()
    expect(scrolled).not.toHaveBeenCalled()
  })

  it.each([
    ['another version of the text', () => open(2, 12, `${TEXT} More.`)],
    ['a place past the end', () => open(2, TEXT.length + 1)],
    ['half a character at the start', () => open(21, 30)],
    ['half a character at the end', () => open(2, 21)],
    ['no words', () => history.replaceState({ __NA: true }, '', '#s-1-2')],
  ])('answers no, and does not move, for %s', (_, address) => {
    address()
    expect(landOnWords(article())).toBe(false)
    expect(scrolled).not.toHaveBeenCalled()
  })

  it('answers no for a page that has gone', () => {
    open(2, 12)
    const root = article()
    root.remove()
    expect(landOnWords(root)).toBe(false)
    expect(scrolled).not.toHaveBeenCalled()
  })
})

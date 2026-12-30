import { rangeAt, textNodes } from '@/hooks/read/passageOffsets'
import { READING_LINE } from '@/hooks/read/readingPosition'
import { parseWordsAnchor, textVersion } from '@/lib/passages/textVersion'
import { landHere, markLanded } from './landedBefore'
import { readerReadOn } from './readingInput'
import './landWords.css'

/** Its own name: these words are pointed at, not chosen. */
const WORDS = 'qt-read-words'
/** The space kept between the header and the words. */
const BESIDE_PX = 8

/** Takes the mark away, and all that waits to. */
let drop: (() => void) | null = null

/** Whether a character begins at `at`: not inside a pair of units, and not
 * before a mark or a joiner that belongs to the one before it. */
const whole = (text: string, at: number): boolean =>
  !/^[\uDC00-\uDFFF\p{M}\u200D]/u.test(text.slice(at, at + 2)) &&
  text[at - 1] !== '\u200D'

/**
 * Lands on the words the address names (`#w-{version}-{start}-{end}`) and
 * marks them until the next tap, key or selection. Only in the very text the
 * offsets were counted in: for another version, a place outside the text or
 * half a character the page stays where it opened, with nothing marked.
 * Nothing is chosen, so the tip bar does not change. `from`: the scroll the
 * page was at when a link inside it asked for them; none for the address the
 * page opened with. A reader who has read on since is not moved. Answers
 * whether the words are in this text; false for an address that names none.
 */
export function landOnWords(root: HTMLElement, from?: number): boolean {
  drop?.()
  const place = parseWordsAnchor(location.hash)
  if (!place || !root.isConnected) return false
  const { startOffset, endOffset } = place
  const text = textNodes(root)
    .map((node) => node.data)
    .join('')
  if (
    endOffset > text.length ||
    textVersion(text) !== place.version ||
    !whole(text, startOffset) ||
    !whole(text, endOffset)
  )
    return false
  const words = () => rangeAt(root, startOffset, endOffset)
  const stay = readerReadOn(root, from)
  markLanded()
  if (!stay) {
    const header = document.querySelector(
      '.qt-pushed__header:not([data-hidden])'
    )
    const top = Math.max(
      window.innerHeight * READING_LINE,
      (header?.getBoundingClientRect().bottom ?? 0) + BESIDE_PX
    )
    window.scrollBy({
      top: words().getBoundingClientRect().top - top,
      behavior: 'instant',
    })
    landHere()
    if (from !== undefined) focusText(root)
  }
  mark(root, words)
  return true
}

/**
 * The keys go on from the text, not from the button that opened the sheet
 * that named the words. While that sheet leaves, the page under it takes no
 * focus, and as it closes the focus goes back to its button: after that.
 */
function focusText(root: HTMLElement) {
  const focus = () => root.focus({ preventScroll: true })
  const leaving = document.querySelectorAll('dialog[open]')
  if (!leaving.length) focus()
  for (const sheet of leaving)
    sheet.addEventListener('close', focus, { once: true })
}

/** Draws the mark, where the browser can draw one with the text as it is. */
function mark(root: HTMLElement, words: () => Range) {
  const highlights = globalThis.CSS?.highlights
  if (!highlights || typeof Highlight === 'undefined') return
  const draw = () => highlights.set(WORDS, new Highlight(words()))
  draw()
  // Lines drawn later (kept ones, from the server) move the text's nodes.
  const nodes = new MutationObserver(draw)
  nodes.observe(root, { childList: true, subtree: true })
  const off = new AbortController()
  const gone = () => {
    nodes.disconnect()
    off.abort()
    highlights.delete(WORDS)
    if (drop === gone) drop = null
  }
  drop = gone
  const passive = { capture: true, passive: true, signal: off.signal }
  window.addEventListener('pointerdown', gone, passive)
  window.addEventListener('popstate', gone, passive)
  window.addEventListener(
    'keydown',
    // The key that followed the link can still be down.
    (event) => {
      if (!event.repeat) gone()
    },
    passive
  )
  document.addEventListener(
    'selectionchange',
    () => {
      if (getSelection()?.isCollapsed === false) gone()
    },
    passive
  )
}

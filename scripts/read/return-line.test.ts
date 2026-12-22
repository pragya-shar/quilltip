// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { bringBack } from '@/components/read/LineEngine'
import {
  clearReturnTop,
  saveReturnTop,
  takeReturnTop,
} from '@/components/read/returnLine'
import {
  intentWaitsFor,
  saveIntent,
  tipIntent,
} from '@/components/read/signInIntent'
import { cleanups } from '@/shell/signOut/read'

function chosenLineAt(top: number) {
  document.body.innerHTML =
    '<mark class="qt-mark" data-state="chosen">A line.</mark>'
  const mark = document.querySelector('mark')!
  mark.getBoundingClientRect = () => ({ top }) as DOMRect
}

beforeEach(() => {
  sessionStorage.clear()
  document.body.innerHTML = ''
})

describe('where the chosen line sat as the reader left', () => {
  it('is taken once, for its own page only', () => {
    chosenLineAt(312.4)
    saveReturnTop('/tomas/ledger')
    expect(takeReturnTop('/mara/other')).toBeNull()
    saveReturnTop('/tomas/ledger')
    expect(takeReturnTop('/tomas/ledger')).toBe(312)
    expect(takeReturnTop('/tomas/ledger')).toBeNull()
  })

  it('is nothing with no line chosen, or after 30 minutes', () => {
    saveReturnTop('/tomas/ledger')
    expect(takeReturnTop('/tomas/ledger')).toBeNull()
    chosenLineAt(100)
    saveReturnTop('/tomas/ledger')
    expect(
      takeReturnTop('/tomas/ledger', Date.now() + 31 * 60 * 1000)
    ).toBeNull()
  })

  it('goes on sign-out, with the kept intent', async () => {
    chosenLineAt(100)
    saveReturnTop('/tomas/ledger')
    saveIntent(
      tipIntent({
        path: '/tomas/ledger',
        articleId: 'k17a8bcd9efgh0jkmnpqrstvwxyz12345',
        passage: { text: 'A line.', startOffset: 10, endOffset: 17 },
        amount: { cents: 100, display: '$1.00', short: '$1' },
        writer: 'Tomás Reyes',
      })!
    )
    expect(intentWaitsFor('/tomas/ledger')).toBe(true)
    for (const cleanup of cleanups) await cleanup.run({ unfinished: [] })
    expect(intentWaitsFor('/tomas/ledger')).toBe(false)
    expect(takeReturnTop('/tomas/ledger')).toBeNull()
    clearReturnTop()
  })
})

describe('the reading font after the line came back', () => {
  const LINE = { startOffset: 0, endOffset: 7 }
  /** The line's place in the page, and how far the page is scrolled. */
  let lineAt = 0
  let y = 0
  let fontsIn = () => {}

  beforeEach(() => {
    lineAt = 900
    y = 0
    document.body.innerHTML =
      '<div id="read-body"><mark class="qt-mark" data-state="chosen">A line.</mark></div>'
    article().getBoundingClientRect = () => ({ top: -y }) as DOMRect
    article().querySelector('mark')!.getBoundingClientRect = () =>
      ({ top: lineAt - y }) as DOMRect
    window.scrollBy = ((options: ScrollToOptions) => {
      y += Number(options.top)
    }) as typeof window.scrollBy
    const ready = new Promise<void>((resolve) => (fontsIn = resolve))
    Object.defineProperty(document, 'fonts', {
      configurable: true,
      value: { ready },
    })
    // The bar's own rule for the line is not part of these cases.
    vi.stubGlobal('requestAnimationFrame', () => 0)
  })
  afterEach(() => {
    Reflect.deleteProperty(document, 'fonts')
    vi.unstubAllGlobals()
  })
  const article = () => document.getElementById('read-body')!
  /** The fonts arrive, and the text above the line is taller by `by`. */
  async function textGrows(by: number) {
    lineAt += by
    fontsIn()
    await new Promise((resolve) => setTimeout(resolve))
  }

  it('brings the line back once more when the text above it changed', async () => {
    bringBack(article(), LINE, 424, () => true)
    expect(lineAt - y).toBe(424)
    await textGrows(64)
    expect(lineAt - y).toBe(424)
  })

  it('leaves the page alone when the text above it did not change', async () => {
    bringBack(article(), LINE, 424, () => true)
    // The page has moved for the bar meanwhile.
    y += 50
    await textGrows(0)
    expect(lineAt - y).toBe(374)
  })

  it('does not bring another line to the place of the one that came back', async () => {
    let still = true
    bringBack(article(), LINE, 424, () => still)
    still = false
    await textGrows(64)
    expect(lineAt - y).toBe(488)
  })

  it('moves nothing once the article has left the page', async () => {
    const root = article()
    bringBack(root, LINE, 424, () => true)
    const before = y
    root.remove()
    await textGrows(64)
    expect(y).toBe(before)
  })
})

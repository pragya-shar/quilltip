// @vitest-environment happy-dom
// The first arrow key in the text starts at the chosen line while the reader
// can see it, so a reader who opened a shared line goes on from that line.
import { act, createElement, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { usePassageSelection } from '@/hooks/read/usePassageSelection'
import { lineSentences } from '@/hooks/read/passageOffsets'

const WORDS = [
  'One came.',
  'Two went.',
  'Three stayed.',
  'Four slept.',
  'Five sang.',
]
const TEXT = WORDS.join(' ')
/** How far the page has scrolled: every sentence is 100 px high. */
let y = 0
let root: Root
let held: ReturnType<typeof usePassageSelection>

function Page() {
  const body = useRef<HTMLDivElement>(null)
  const get = useRef(() => body.current).current
  held = usePassageSelection(get)
  return createElement('div', {
    ref: body,
    tabIndex: 0,
    id: 'text',
    dangerouslySetInnerHTML: useRef({ __html: `<p>${TEXT}</p>` }).current,
  })
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  y = 0
  window.innerHeight = 600
  vi.spyOn(Range.prototype, 'getBoundingClientRect').mockImplementation(
    function (this: Range) {
      const at = WORDS.findIndex(
        (words) => TEXT.indexOf(words) + words.length >= this.endOffset
      )
      const from = WORDS.findLastIndex(
        (words) => TEXT.indexOf(words) <= this.startOffset
      )
      return { top: from * 100 - y, bottom: at * 100 + 100 - y } as DOMRect
    }
  )
  document.body.innerHTML = '<div id="app"></div>'
  root = createRoot(document.getElementById('app')!)
  await act(async () => root.render(createElement(Page)))
})
afterEach(async () => {
  await act(async () => root.unmount())
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const text = () => document.getElementById('text')!
const press = (key: string) =>
  act(
    async () =>
      void text().dispatchEvent(
        new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
      )
  )
const shared = (at: number) =>
  act(async () =>
    held.choose({ ...lineSentences(text())[at]!, via: 'shared' } as never)
  )

it('starts at the first sentence on the screen with nothing chosen', async () => {
  y = 100
  await press('ArrowDown')
  expect(held.cursor?.text).toBe('Two went.')
})
it('goes on from the chosen line', async () => {
  await shared(2)
  await press('ArrowDown')
  expect(held.cursor?.text).toBe('Four slept.')
})
it('goes back from the chosen line', async () => {
  await shared(2)
  await press('ArrowUp')
  expect(held.cursor?.text).toBe('Two went.')
})
it('starts on the screen when the chosen line is above it', async () => {
  await shared(0)
  y = 200
  await press('ArrowDown')
  expect(held.cursor?.text).toBe('Three stayed.')
})

/** Chooses `words`, which need not be one whole sentence. */
const sharedWords = (words: string) =>
  act(async () => {
    const startOffset = TEXT.indexOf(words)
    held.choose({
      ...lineSentences(text())[0]!,
      text: words,
      startOffset,
      endOffset: startOffset + words.length,
      via: 'shared',
    } as never)
  })

for (const [what, words, before, after] of [
  ['two sentences', 'Two went. Three stayed.', 'One came.', 'Four slept.'],
  ['a few words', 'stayed', 'Two went.', 'Four slept.'],
] as const) {
  it(`goes on from the end of ${what}`, async () => {
    await sharedWords(words)
    await press('ArrowDown')
    expect(held.cursor?.text).toBe(after)
  })
  it(`goes back from the start of ${what}`, async () => {
    await sharedWords(words)
    await press('ArrowUp')
    expect(held.cursor?.text).toBe(before)
  })
}
it('Home and End name the ends of the text, whatever is chosen', async () => {
  await sharedWords('Two went. Three stayed.')
  await press('Home')
  expect(held.cursor?.text).toBe('One came.')
  await press('End')
  expect(held.cursor?.text).toBe('Five sang.')
})

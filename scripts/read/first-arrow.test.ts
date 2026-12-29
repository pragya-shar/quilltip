// @vitest-environment happy-dom
// The first arrow key in the text goes on from the chosen line, so a reader who
// opened a shared line goes on from that line, also where Tab has moved the page
// away from it. A reader who scrolled away starts where they are.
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
/** The bars over the text, from the top and from the bottom. */
let bars = [0, 0]
const room = () => ({ top: bars[0]!, bottom: 600 - bars[1]! })
let root: Root
let held: ReturnType<typeof usePassageSelection>

function Page() {
  const body = useRef<HTMLDivElement>(null)
  const get = useRef(() => body.current).current
  held = usePassageSelection(get, { room })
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
  bars = [0, 0]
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
/** The page moves to `to`; `by` is what the reader did first, if anything. */
const move = (to: number, by?: Event) =>
  act(async () => {
    if (by) text().dispatchEvent(by)
    y = to
    window.dispatchEvent(new Event('scroll'))
  })
const pointer = (type: string, pointerType: string) =>
  new PointerEvent(type, { pointerType, bubbles: true })
const key = (name: string) =>
  new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true })
const HANDS = [
  ['a wheel', () => new WheelEvent('wheel', { bubbles: true })],
  ['a finger', () => new Event('touchmove', { bubbles: true })],
  ['a mouse held down', () => pointer('pointerdown', 'mouse')],
  ['Page Down', () => key('PageDown')],
] as const

for (const [what, by] of HANDS) {
  it(`starts on the screen once the reader has scrolled away with ${what}`, async () => {
    await shared(0)
    await move(200, by())
    await press('ArrowDown')
    expect(held.cursor?.text).toBe('Three stayed.')
  })
  it(`goes on from the line while it is in view after ${what}`, async () => {
    await shared(2)
    await move(100, by())
    // Then Tab takes the page away from it.
    await move(400, key('Tab'))
    await press('ArrowDown')
    expect(held.cursor?.text).toBe('Four slept.')
  })
}
it('goes on from the line when Tab or the page itself moved the page', async () => {
  await shared(0)
  await move(200, key('Tab'))
  await move(300)
  await press('ArrowDown')
  expect(held.cursor?.text).toBe('Two went.')
})
it('goes on from the line after a press of the mouse that has ended', async () => {
  await shared(0)
  await act(async () => {
    text().dispatchEvent(pointer('pointerdown', 'mouse'))
    text().dispatchEvent(pointer('pointerup', 'mouse'))
  })
  await move(200)
  await press('ArrowDown')
  expect(held.cursor?.text).toBe('Two went.')
})
it('goes on from another line chosen after the reader scrolled away', async () => {
  await shared(0)
  await move(200, HANDS[0][1]())
  await press('Tab')
  await shared(2)
  await move(450)
  await press('ArrowDown')
  expect(held.cursor?.text).toBe('Four slept.')
})
it('goes on from the line when the reader has scrolled back to it', async () => {
  await shared(0)
  await move(200, HANDS[0][1]())
  await press('Tab')
  await move(0, HANDS[0][1]())
  await press('ArrowDown')
  expect(held.cursor?.text).toBe('Two went.')
})
it('goes on from the line that the reader left when Tab brings it back', async () => {
  await shared(0)
  await move(200, HANDS[0][1]())
  await move(0, key('Tab'))
  await press('ArrowDown')
  expect(held.cursor?.text).toBe('Two went.')
})
for (const [where, which, to] of [
  ['the top', 0, 150],
  ['the bottom', 1, 0],
] as const)
  it(`a line that the reader left under the bar at ${where} is not in view`, async () => {
    bars[which] = which ? 240 : 60
    await shared(which ? 4 : 1)
    await move(to, HANDS[0][1]())
    await press('ArrowDown')
    expect(held.cursor?.text).toBe(which ? 'One came.' : 'Two went.')
  })
it('Enter chooses nothing else before an arrow key', async () => {
  await shared(0)
  const chosen = held.passage
  await move(200, HANDS[0][1]())
  await press('Enter')
  await press(' ')
  expect(held.passage).toBe(chosen)
})
it('the arrows start at the line again after the cursor went far from it', async () => {
  await shared(0)
  for (let i = 0; i < 4; i++) {
    await press('ArrowDown')
    await move(i * 100)
  }
  await act(async () => void text().dispatchEvent(new Event('blur')))
  await press('ArrowDown')
  expect(held.cursor?.text).toBe('Two went.')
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

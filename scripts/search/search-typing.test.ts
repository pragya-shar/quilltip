// @vitest-environment happy-dom
/**
 * How often one typed text asks the search. The real page component with a
 * stand-in for the live question, on a mocked clock.
 */
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SETTLE_MS, SearchLive } from '../../components/search/SearchLive'
import type { SearchFound } from '../../components/search/types'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const live = vi.hoisted(() => ({ asked: [] as string[] }))
vi.mock('../../components/search/find', async () => {
  const { useEffect } = await import('react')
  return {
    useSearchFind(q: string): SearchFound {
      // One question for each query the page opens, as the live client does.
      useEffect(() => {
        live.asked.push(q)
      }, [q])
      return EMPTY
    },
  }
})
const EMPTY = vi.hoisted(() => ({
  writers: [],
  articles: [],
  library: null,
  incomplete: false,
}))
// next/form needs the app's router; the page sends the form itself.
vi.mock('next/form', async () => {
  const { createElement } = await import('react')
  return {
    default: (props: object) => createElement('form', props),
  }
})

let root: Root
const field = () => document.querySelector<HTMLInputElement>('input[name=q]')!
const wait = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
/** The field as the browser leaves it after a key. */
const typed = (value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      'value'
    )!.set!.call(field(), value)
    field().dispatchEvent(new Event('input', { bubbles: true }))
  })
/** Types `text` a letter at a time, `gap` ms after the letter before. */
async function type(text: string, gap: number) {
  for (let i = 1; i <= text.length; i++) {
    if (i > 1) await wait(gap)
    await typed(text.slice(0, i))
  }
}
const enter = () =>
  act(async () => {
    document
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  })

beforeEach(async () => {
  vi.useFakeTimers()
  live.asked = []
  history.replaceState(null, '', '/search')
  document.body.innerHTML = '<div id="root"></div>'
  root = createRoot(document.getElementById('root')!)
  await act(async () => {
    root.render(h(SearchLive, { initial: { status: 'empty' } }))
  })
})
afterEach(async () => {
  await act(async () => root.unmount())
  vi.useRealTimers()
})

it('a word typed without a pause asks once, when the typing rests', async () => {
  await type('garden', SETTLE_MS - 1)
  await wait(SETTLE_MS - 1)
  expect(live.asked).toEqual([])
  await wait(1)
  expect(live.asked).toEqual(['garden'])
  await wait(5_000)
  expect(live.asked).toEqual(['garden'])
  expect(location.search).toBe('?q=garden')
})

it('at 240 ms a letter a word asks once, no more than 400 ms after its end', async () => {
  await type('garden', 240)
  expect(live.asked).toEqual([])
  await wait(400)
  expect(live.asked).toEqual(['garden'])
})

it('a pause in a word asks for what is there, and the end asks again', async () => {
  await type('gar', 100)
  await wait(SETTLE_MS)
  expect(live.asked).toEqual(['gar'])
  await typed('gard')
  await wait(100)
  await typed('garde')
  await wait(100)
  await typed('garden')
  await wait(SETTLE_MS)
  expect(live.asked).toEqual(['gar', 'garden'])
})

it('Enter asks at once, and only once', async () => {
  await type('garden', 100)
  expect(live.asked).toEqual([])
  await enter()
  expect(live.asked).toEqual(['garden'])
  await wait(5_000)
  expect(live.asked).toEqual(['garden'])
})

it('one letter waits for Enter; two letters ask by themselves', async () => {
  await typed('n')
  await wait(5_000)
  expect(live.asked).toEqual([])
  await enter()
  expect(live.asked).toEqual(['n'])
  await typed('no')
  await wait(SETTLE_MS)
  expect(live.asked).toEqual(['n', 'no'])
})

it('a letter typed and taken back, or a space at the end, asks nothing new', async () => {
  await type('garden', 100)
  await wait(SETTLE_MS)
  await typed('gardens')
  await wait(100)
  await typed('garden')
  await wait(5_000)
  await typed('garden ')
  await wait(5_000)
  expect(live.asked).toEqual(['garden'])
})

it('a text cleared before the typing rests asks nothing', async () => {
  await type('garden', 100)
  await typed('')
  await wait(5_000)
  expect(live.asked).toEqual([])
})

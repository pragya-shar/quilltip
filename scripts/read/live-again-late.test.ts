// @vitest-environment happy-dom
// A live read's first failure on a page: the code that asks it again
// (`LiveAgain`) loads then, and never with the page. While it is on its way,
// or when it does not come, the failure stands as one that is not asked
// again, and the article around it stays.
import {
  act,
  Activity,
  createElement,
  type ActivityProps,
  type ComponentType,
} from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { LiveBoundary } from '@/components/read/LiveBoundary'
import { PART_RETRY_MS } from '@/system/lazyPart'

/** How often the code was asked for, and how many of the next asks fail. */
const code = { asked: 0, refusals: 0 }
/** Each load of the code that a page began. */
const loads: Promise<unknown>[] = []

;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const FIRST_REST = 5_000

let host: HTMLElement
let root: Root
const read = { refused: true }
const onError = vi.fn()

function Read() {
  if (read.refused) throw new Error('paused')
  return createElement('span', null, 'answered')
}

let Boundary: typeof LiveBoundary
/** The page: one live read, and another when `second` says so. */
const draw = ({
  retry = true,
  second = false,
  mode = 'visible' as 'visible' | 'hidden',
} = {}) =>
  act(() =>
    root.render(
      createElement(
        'main',
        null,
        createElement('p', null, 'The article text.'),
        createElement(
          Activity,
          { mode } as ActivityProps,
          createElement(Boundary, { retry, onError }, createElement(Read)),
          second
            ? createElement(Boundary, { retry, onError }, createElement(Read))
            : null
        )
      )
    )
  )
/** A page's own copy of the boundary, so its late code is not here yet. */
async function open(how?: Parameters<typeof draw>[0]) {
  vi.resetModules()
  vi.doMock('@/components/read/LiveAgain', async (original) => {
    code.asked++
    if (code.refusals-- > 0) throw new Error('the file did not load')
    return original()
  })
  // The page's own `lazyPart`, with each load it begins noted.
  vi.doMock('@/system/lazyPart', async (original) => {
    const real = await original<typeof import('@/system/lazyPart')>()
    return {
      ...real,
      lazyPart: <P extends object>(
        load: () => Promise<ComponentType<P>>,
        rests?: readonly number[]
      ) =>
        real.lazyPart(() => {
          const begun = load()
          loads.push(begun)
          return begun
        }, rests),
    }
  })
  Boundary = (await import('@/components/read/LiveBoundary')).LiveBoundary
  draw(how)
}
/** Each load has ended: the code is here, or it was refused. It waits for the
 * loads themselves, however long they take; with none begun, for nothing. */
const answered = () =>
  act(async () => {
    await Promise.allSettled(loads)
  })
const after = async (ms: number) => {
  act(() => vi.advanceTimersByTime(ms))
  await answered()
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.spyOn(console, 'error').mockImplementation(() => {})
  host = document.createElement('div')
  root = createRoot(host)
  read.refused = true
  onError.mockClear()
  Object.assign(code, { asked: 0, refusals: 0 })
  loads.length = 0
})
afterEach(() => {
  act(() => root.unmount())
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('a read that answers loads no code to ask again', async () => {
  read.refused = false
  await open()
  await after(FIRST_REST)
  expect(host.textContent).toBe('The article text.answered')
  expect(code.asked).toBe(0)
})

it('a failure that is final loads no code to ask again', async () => {
  await open({ retry: false })
  await after(FIRST_REST)
  expect(onError).toHaveBeenCalledTimes(1)
  expect(code.asked).toBe(0)
})

it('the first failure is reported at once, and asked again a first rest after the code came', async () => {
  await open()
  expect(onError).toHaveBeenCalledTimes(1)
  expect(host.textContent).toBe('The article text.')
  await answered()
  expect(code.asked).toBe(1)
  read.refused = false
  await after(FIRST_REST - 1)
  expect(host.textContent).toBe('The article text.')
  await after(1)
  expect(host.textContent).toBe('The article text.answered')
  expect(onError).toHaveBeenCalledTimes(1)
})

it('code that comes late still asks', async () => {
  code.refusals = PART_RETRY_MS.length
  await open()
  await answered()
  for (const wait of PART_RETRY_MS) await after(wait)
  expect(code.asked).toBe(PART_RETRY_MS.length + 1)
  expect(host.textContent).toBe('The article text.')
  read.refused = false
  await after(FIRST_REST)
  expect(host.textContent).toBe('The article text.answered')
})

it('code that never comes leaves the failure as one that is not asked again', async () => {
  code.refusals = Infinity
  await open()
  await answered()
  for (const wait of PART_RETRY_MS) await after(wait)
  read.refused = false
  await after(100 * FIRST_REST)
  expect(code.asked).toBe(PART_RETRY_MS.length + 1)
  expect(vi.getTimerCount()).toBe(0)
  expect(host.textContent).toBe('The article text.')
  expect(onError).toHaveBeenCalledTimes(1)
})

it.each([
  ['and comes', 0],
  ['and does not come', 1],
])(
  'a page left while the code is on its way, %s, asks nothing',
  async (_, refusals) => {
    code.refusals = refusals
    await open()
    act(() => root.unmount())
    await answered()
    expect(code.asked).toBe(1)
    expect(vi.getTimerCount()).toBe(0)
    root = createRoot(host)
  }
)

it('after code that did not come, a later failure on the page asks for it again', async () => {
  code.refusals = PART_RETRY_MS.length + 1
  await open()
  await answered()
  for (const wait of PART_RETRY_MS) await after(wait)
  const before = code.asked
  await after(100 * FIRST_REST)
  expect(code.asked).toBe(before)
  draw({ second: true })
  await answered()
  expect(code.asked).toBe(before + 1)
  // It is here for both reads now.
  read.refused = false
  await after(FIRST_REST)
  expect(host.textContent).toBe('The article text.answeredanswered')
})

it.each(['before the code is here', 'after it came'] as const)(
  'hidden and shown again %s: one ask, not two',
  async (when) => {
    await open()
    if (when === 'after it came') await answered()
    draw({ mode: 'hidden' })
    if (when !== 'after it came') await answered()
    expect(code.asked).toBe(1)
    expect(vi.getTimerCount()).toBe(0)
    expect(onError).toHaveBeenCalledTimes(1)
    draw()
    await answered()
    // Still refused: each ask is one more report.
    await after(FIRST_REST)
    expect(onError).toHaveBeenCalledTimes(2)
    await after(2 * FIRST_REST - 1)
    expect(onError).toHaveBeenCalledTimes(2)
  }
)

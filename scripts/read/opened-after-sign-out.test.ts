// @vitest-environment happy-dom
// An article page that was open while the reader signed out loads again by
// itself (its account is gone). Nobody opened the article then, so the cookie
// that names opened articles stays empty until the reader reads on.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { LineEngine } from '@/components/read/LineEngine'
import { READ_BODY_ID } from '@/components/read/readIds'
import {
  clearReadingPlaces,
  cookieIds,
  OPENED_COOKIE,
  readPlaces,
} from '@/hooks/read/readingPlace'
import { clearVisits } from '@/hooks/read/visit'

vi.mock('@/hooks/read/useResumedIntent', () => ({
  useResumedIntent: () => null,
  useResumedIntentWithAccount: () => null,
}))

const HEIGHT = 4000
let y = 0
let root: Root | null = null
const opened = () => cookieIds(document.cookie, OPENED_COOKIE)

/** One load of the article's page, in this tab's history entry. */
async function load() {
  y = 0
  document.body.innerHTML = `<div id="${READ_BODY_ID}"><p>She lit the lamp. It was late.</p></div><div id="host"></div>`
  document.getElementById(READ_BODY_ID)!.getBoundingClientRect = () =>
    ({ top: -y, bottom: HEIGHT - y, height: HEIGHT, left: 0 }) as DOMRect
  root = createRoot(document.getElementById('host')!)
  await act(async () =>
    root!.render(
      createElement(LineEngine, {
        article: { id: 'lamp', href: '/kim/lamp', title: 'The lamp' } as never,
        locked: false,
        kept: [],
        keptOnServer: undefined,
        tippedHere: [],
        tippedBefore: [],
        onPassage: () => {},
        onKeep: () => {},
        onResumeCeiling: () => {},
        onArrival: () => {},
        api: { current: null },
      })
    )
  )
  await act(async () => new Promise((done) => setTimeout(done, 60)))
}
const leave = async () => {
  await act(async () => root?.unmount())
  root = null
}
async function readOn(to: number) {
  await act(async () => {
    window.dispatchEvent(new Event('wheel'))
    y = to
    window.dispatchEvent(new Event('scroll'))
    window.dispatchEvent(new Event('pagehide'))
  })
}

beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  localStorage.clear()
  sessionStorage.clear()
  clearReadingPlaces()
  clearVisits()
  history.replaceState({ __NA: true }, '', '/kim/lamp')
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  )
  Object.defineProperty(window, 'scrollY', { configurable: true, get: () => y })
  window.scrollTo = (() => {}) as typeof window.scrollTo
  window.scrollBy = (() => {}) as typeof window.scrollBy
})
afterEach(async () => {
  await leave()
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

it('an article that is opened is named', async () => {
  await load()
  expect(opened()).toEqual(['lamp'])
})

it('a page that was open during a sign-out names nothing as it loads again, twice', async () => {
  await load()
  await leave()
  clearReadingPlaces()
  expect(opened()).toEqual([])
  for (const _ of [1, 2]) {
    await load()
    expect(opened()).toEqual([])
    await leave()
  }
})

it('and names it again once the reader reads on there', async () => {
  await load()
  await leave()
  clearReadingPlaces()
  await load()
  await readOn(1500)
  expect(readPlaces().map((place) => place.articleId)).toEqual(['lamp'])
  expect(opened()).toEqual(['lamp'])
})

it('a new visit after a sign-out is an open like any other', async () => {
  await load()
  await leave()
  clearReadingPlaces()
  history.replaceState({ __NA: true }, '', '/kim/lamp')
  await load()
  expect(opened()).toEqual(['lamp'])
})

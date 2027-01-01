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
import { clearVisits, visit, VISITS_KEY } from '@/hooks/read/visit'
import { clearBrowserReadingAtSignOut } from '@/shell/signOut/clearAtPress'
import { FINISHED_COOKIE } from '@/hooks/read/clearReading'
import { cleanups } from '@/shell/signOut/read'
import { setSigningOut } from '@/shell/signOut/state'
import { readReadingProgress } from '@/lib/articles/readingProgress'

vi.mock('@/hooks/read/useResumedIntent', () => ({
  useResumedIntent: () => null,
  useResumedIntentWithAccount: () => null,
}))

const HEIGHT = 4000
let y = 0
let root: Root | null = null
const opened = () => cookieIds(document.cookie, OPENED_COOKIE)

/** One load of the article's page, in this tab's history entry. */
async function load(id = 'lamp') {
  y = 0
  document.body.innerHTML = `<div id="${READ_BODY_ID}"><p>She lit the lamp. It was late.</p></div><div id="host"></div>`
  document.getElementById(READ_BODY_ID)!.getBoundingClientRect = () =>
    ({ top: -y, bottom: HEIGHT - y, height: HEIGHT, left: 0 }) as DOMRect
  root = createRoot(document.getElementById('host')!)
  await act(async () =>
    root!.render(
      createElement(LineEngine, {
        article: { id, href: '/kim/' + id, title: 'The lamp' } as never,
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
  for (let pass = 0; pass < 2; pass++) {
    await load()
    expect(opened()).toEqual([])
    await leave()
  }
})

it.each(['at the title', 'partway through'])(
  'an automatic reload after the other tab could not write either counter stays clear (%s)',
  async (where) => {
    // A fresh browser has no generation counters yet.
    localStorage.clear()
    await load()
    if (where === 'partway through') await readOn(1200)
    expect(opened()).toEqual(['lamp'])
    const visits = sessionStorage.getItem(VISITS_KEY)!
    await leave()

    // Sign out in another tab. Removing items and cookies still works,
    // but even after removal the counter writes fail.
    const refuse = vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new DOMException('Full', 'QuotaExceededError')
    })
    try {
      clearBrowserReadingAtSignOut()
    } finally {
      refuse.mockRestore()
    }
    sessionStorage.setItem(VISITS_KEY, visits)
    emptyHistory()

    await load()
    emptyHistory()
    await leave()
    await load()
    emptyHistory()
    await readOn(850)
    expect(opened()).toEqual(['lamp'])
    expect(readPlaces().map((p) => p.articleId)).toEqual(['lamp'])
  }
)

it('a reload can still bring an article already in the cookie to the front', async () => {
  await load()
  await leave()
  document.cookie = OPENED_COOKIE + '=door,lamp; Path=/'
  await load()
  expect(opened()).toEqual(['lamp', 'door'])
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

function emptyHistory() {
  expect(readPlaces()).toEqual([])
  expect(readReadingProgress()).toEqual([])
  expect(opened()).toEqual([])
  expect(cookieIds(document.cookie, FINISHED_COOKIE)).toEqual([])
}

it.each([
  'before notification',
  'after notification',
  'cached Back',
  'later Shelf clear',
])(
  'an article open before sign-out cannot restart the old reading history (%s)',
  async (mode) => {
    await load()
    await readOn(1200)
    expect(readPlaces()).toHaveLength(1)
    const visits = sessionStorage.getItem(VISITS_KEY)!
    clearBrowserReadingAtSignOut()
    // Simulate the session store of another tab, which is not shared.
    sessionStorage.setItem(VISITS_KEY, visits)
    if (mode === 'after notification')
      window.dispatchEvent(
        new StorageEvent('storage', { key: 'quilltip:reading-reset:v1' })
      )
    if (mode === 'cached Back') window.dispatchEvent(new Event('pageshow'))
    if (mode === 'later Shelf clear') clearReadingPlaces()
    emptyHistory()
    await readOn(2200)
    await readOn(3600)
    emptyHistory()
    expect(visit()).toBeNull()
    await leave()
    // A load by itself writes nothing. Reading again saves a fresh place.
    await load()
    emptyHistory()
    await readOn(850)
    expect(readPlaces()).toHaveLength(1)
    expect(opened()).toEqual(['lamp'])
    expect(visit()?.place).toBeDefined()
  }
)

it.each([
  'signing in over an article',
  'already loaded after session end',
  'ordinary Shelf clear',
])('the reader can keep reading here after %s', async (mode) => {
  await load()
  await readOn(1200)
  if (mode === 'signing in over an article')
    clearBrowserReadingAtSignOut(null, { continuing: true })
  else if (mode === 'already loaded after session end')
    clearReadingPlaces('continue')
  else clearReadingPlaces()
  window.dispatchEvent(new Event('pageshow'))
  emptyHistory()
  await readOn(2200)
  expect(readPlaces()).toHaveLength(1)
  expect(opened()).toEqual(['lamp'])
  clearBrowserReadingAtSignOut()
  await readOn(3200)
  emptyHistory()
})

it.each(['a later cleanup', 'signing back in'])(
  'a retiring article stays stopped through %s',
  async (next) => {
    await load()
    await readOn(1200)
    expect(readPlaces()).toHaveLength(1)
    clearBrowserReadingAtSignOut()
    // A watcher can finish clearing this page independently of the press.
    // A new sign-in can also arrive while navigation is still pending.
    if (next === 'a later cleanup')
      await cleanups
        .find((c) => c.name === 'reading places')!
        .run({ unfinished: [] })
    else clearBrowserReadingAtSignOut(null, { continuing: true })
    window.dispatchEvent(new Event('pageshow'))
    await readOn(2200)
    await readOn(3600)
    emptyHistory()
    expect(visit()).toBeNull()

    await leave()
    history.pushState({ __NA: true }, '', '/kim/door')
    await load('door')
    await readOn(1300)
    expect(readPlaces().map((place) => place.articleId)).toEqual(['door'])
    expect(opened()).toEqual(['door'])
  }
)

it.each(['another tab', 'server retirement', 'an active sign-out'])(
  'a retiring article stays stopped when the first signal comes from %s',
  async (source) => {
    await load()
    await readOn(1400)
    const cleanup = cleanups.find((c) => c.name === 'reading places')!
    if (source === 'another tab') {
      // That tab's update is already durable, but its storage event is late.
      const key = 'quilltip:reading-sign-out:v1'
      localStorage.setItem(key, String(Number(localStorage.getItem(key)) + 1))
    }
    // accountMove clears on the page that lost the session, before
    // SignOutWatch can see the retirement marker here or after a reload.
    if (source === 'server retirement') clearBrowserReadingAtSignOut()
    setSigningOut(source === 'an active sign-out')
    try {
      const clearing = cleanup.run({
        unfinished: [],
        retired: source === 'server retirement',
      })
      // The actual clearing can load later than the end of sign-out.
      setSigningOut(false)
      await clearing
    } finally {
      setSigningOut(false)
    }
    await readOn(2100)
    await readOn(2900)
    emptyHistory()
    await leave()
    history.pushState({ __NA: true }, '', '/kim/door')
    await load('door')
    await readOn(900)
    expect(readPlaces().map((place) => place.articleId)).toEqual(['door'])
  }
)

it('a reloaded article can resume after a server retirement cleanup', async () => {
  await load()
  await readOn(1200)
  clearBrowserReadingAtSignOut()
  await leave()
  await load()
  await cleanups
    .find((c) => c.name === 'reading places')!
    .run({ unfinished: [], retired: true })
  emptyHistory()
  await readOn(800)
  expect(readPlaces().map((place) => place.articleId)).toEqual(['lamp'])
  expect(opened()).toEqual(['lamp'])
})

it('following a link in this tab starts a fresh article after sign-out', async () => {
  await load()
  clearBrowserReadingAtSignOut()
  await readOn(2100)
  emptyHistory()
  await leave()
  history.pushState({ __NA: true }, '', '/kim/door')
  await load('door')
  await readOn(1300)
  expect(readPlaces().map((p) => p.articleId)).toEqual(['door'])
  expect(opened()).toEqual(['door'])
})

it.each(['getItem', 'setItem'] as const)(
  'a sign-out when storage refuses %s leaves this page readable without bringing its place back',
  async (method) => {
    await load()
    await readOn(1100)
    const fail = vi.spyOn(localStorage, method).mockImplementation(() => {
      throw Error('blocked')
    })
    try {
      clearBrowserReadingAtSignOut()
      await readOn(1400)
    } finally {
      fail.mockRestore()
    }
    await readOn(2600)
    expect(document.getElementById(READ_BODY_ID)?.textContent).toContain(
      'She lit the lamp.'
    )
    emptyHistory()
  }
)

it.each(['wheel', 'touchmove', 'keydown'])(
  'after signing in here without a page load, the first %s keeps a place',
  async (type) => {
    await load()
    await act(async () => {
      window.dispatchEvent(new Event('wheel'))
      y = 1200
      window.dispatchEvent(new Event('scroll'))
    })
    clearBrowserReadingAtSignOut(null, { continuing: true })
    emptyHistory()
    await act(async () => {
      window.dispatchEvent(
        type === 'keydown'
          ? new KeyboardEvent('keydown', { key: 'End' })
          : new Event(type)
      )
      y = 2200
      window.dispatchEvent(new Event('scroll'))
      window.dispatchEvent(new Event('pagehide'))
    })
    expect(opened()).toEqual(['lamp'])
    expect(readPlaces()).toHaveLength(1)
  }
)

it('without a new gesture, closing the sign-in sheet cannot write a place', async () => {
  await load()
  await readOn(1200)
  clearBrowserReadingAtSignOut(null, { continuing: true })
  await act(async () => {
    y = 2200
    window.dispatchEvent(new Event('scroll'))
    window.dispatchEvent(new Event('pagehide'))
  })
  emptyHistory()
})

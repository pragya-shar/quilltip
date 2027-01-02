// @vitest-environment happy-dom
// An article page that was open while the reader signed out loads again by
// itself (its account is gone). Nobody opened the article then, so the cookie
// that names opened articles stays empty until the reader reads on.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LineEngine } from '@/components/read/LineEngine'
import { READ_BODY_ID, READ_MARGIN_ID } from '@/components/read/readIds'
import { removePlace } from '@/components/shelf/places'
import {
  clearReadingPlaces,
  cookieIds,
  markOpened,
  OPENED_COOKIE,
  readPlaces,
  savePlace,
} from '@/hooks/read/readingPlace'
import { useReadingPosition } from '@/hooks/read/useReadingPosition'
import { clearVisits, noteVisit, visit, VISITS_KEY } from '@/hooks/read/visit'
import { clearBrowserReadingAtSignOut } from '@/shell/signOut/clearAtPress'
import { FINISHED_COOKIE, kept } from '@/hooks/read/clearReading'
import { cleanups } from '@/shell/signOut/read'
import { setSigningOut } from '@/shell/signOut/state'
import {
  readReadingProgress,
  saveReadingProgress,
} from '@/lib/articles/readingProgress'
import { LANDED_FIELD } from '@/lib/share/sharedLinePlace'

vi.mock('@/hooks/read/useResumedIntent', () => ({
  useResumedIntent: () => null,
  useResumedIntentWithAccount: () => null,
}))

const HEIGHT = 4000
const ownCookieDesc = Object.getOwnPropertyDescriptor(document, 'cookie')

function findCookieAccessor(): {
  get: (this: Document) => string
  set: (this: Document, value: string) => void
} {
  for (
    let obj: object | null = document;
    obj;
    obj = Object.getPrototypeOf(obj)
  ) {
    const desc = Object.getOwnPropertyDescriptor(obj, 'cookie')
    if (typeof desc?.get === 'function' && typeof desc?.set === 'function') {
      return {
        get: desc.get as (this: Document) => string,
        set: desc.set as (this: Document, value: string) => void,
      }
    }
  }
  throw new Error(
    'document.cookie getter and setter descriptor not found on prototype chain'
  )
}

const cookieAccessor = findCookieAccessor()
let y = 0
let root: Root | null = null
const opened = () => cookieIds(document.cookie, OPENED_COOKIE)

function resetDocumentLoad() {
  const state = kept as { loaded?: boolean; back?: string | null }
  state.loaded = false
  state.back = null
}

function restoreCookies() {
  if (ownCookieDesc) {
    Object.defineProperty(document, 'cookie', ownCookieDesc)
  } else {
    delete (document as { cookie?: string }).cookie
  }
}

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
  restoreCookies()
  resetDocumentLoad()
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
  try {
    await leave()
  } finally {
    restoreCookies()
    resetDocumentLoad()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    document.body.innerHTML = ''
  }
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

describe('returning loads whose history entry kept no visit', () => {
  let moves: number[] = []
  let openedWrites = 0

  function stubNavigation(
    type: NavigationTimingType,
    name = window.location.href
  ) {
    vi.spyOn(performance, 'getEntriesByType').mockImplementation((kind) =>
      kind === 'navigation'
        ? ([{ type, name }] as unknown as PerformanceEntryList)
        : []
    )
  }

  function trackOpenedWrites() {
    openedWrites = 0
    Object.defineProperty(document, 'cookie', {
      configurable: true,
      get() {
        return cookieAccessor.get.call(document)
      },
      set(value: string) {
        if (
          value.startsWith(`${OPENED_COOKIE}=`) &&
          !value.startsWith(`${OPENED_COOKIE}=;`) &&
          !value.includes('Max-Age=0')
        ) {
          openedWrites += 1
        }
        cookieAccessor.set.call(document, value)
      },
    })
  }

  function blockCookies(mode: 'throw' | 'ignore') {
    Object.defineProperty(document, 'cookie', {
      configurable: true,
      get() {
        if (mode === 'throw') throw new DOMException('Blocked', 'SecurityError')
        return ''
      },
      set() {
        if (mode === 'throw') throw new DOMException('Blocked', 'SecurityError')
      },
    })
  }

  function seedPlace(id = 'lamp') {
    savePlace({
      articleId: id,
      href: `/kim/${id}`,
      title: `The ${id}`,
      sentence: 'She lit the lamp.',
      percent: 0.5,
      updatedAt: 100,
      finished: false,
    })
    saveReadingProgress({ id, ratio: 0.5, offset: 0.4 })
  }

  async function mountWithMargin(
    id = 'lamp',
    {
      initialY = 0,
      touchedBeforeMount = false,
    }: { initialY?: number; touchedBeforeMount?: boolean } = {}
  ) {
    y = initialY
    moves = []
    vi.spyOn(window, 'scrollTo').mockImplementation(((to: ScrollToOptions) => {
      if (typeof to?.top === 'number') {
        y = to.top
        moves.push(Math.round(y))
      }
    }) as typeof window.scrollTo)
    vi.spyOn(window, 'scrollBy').mockImplementation(((by: ScrollToOptions) => {
      if (typeof by?.top === 'number') {
        y = Math.max(0, y + by.top)
        moves.push(Math.round(y))
        window.dispatchEvent(new Event('scroll'))
      }
    }) as typeof window.scrollBy)

    document.body.innerHTML = `<div id="${READ_MARGIN_ID}"></div><div id="${READ_BODY_ID}"><p id="s-0-0">First line.</p><p id="s-1-0">She lit the lamp. It was late.</p></div><div id="host"></div>`
    const margin = document.getElementById(READ_MARGIN_ID)!
    margin.getBoundingClientRect = () =>
      ({
        top: 0,
        bottom: HEIGHT,
        height: HEIGHT,
        left: 0,
        right: 20,
        width: 20,
      }) as DOMRect
    const body = document.getElementById(READ_BODY_ID) as HTMLElement & {
      qtReadingInputPath?: string
    }
    body.getBoundingClientRect = () =>
      ({
        top: -y,
        bottom: HEIGHT - y,
        height: HEIGHT,
        left: 0,
        right: 600,
        width: 600,
      }) as DOMRect
    if (touchedBeforeMount) body.qtReadingInputPath = location.pathname
    const p0 = document.getElementById('s-0-0')!
    p0.getBoundingClientRect = () =>
      ({
        top: 40 - y,
        bottom: 80 - y,
        height: 40,
        left: 0,
        right: 600,
        width: 600,
      }) as DOMRect
    const p1 = document.getElementById('s-1-0')!
    p1.getBoundingClientRect = () =>
      ({
        top: 400,
        bottom: 500,
        height: 100,
        left: 0,
        right: 600,
        width: 600,
      }) as DOMRect

    root = createRoot(document.getElementById('host')!)
    await act(async () =>
      root!.render(
        createElement(LineEngine, {
          article: { id, href: `/kim/${id}`, title: `The ${id}` } as never,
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
    await act(async () => new Promise((done) => setTimeout(done, 80)))
  }

  async function autoScroll(to: number) {
    await act(async () => {
      y = to
      window.dispatchEvent(new Event('scroll'))
      window.dispatchEvent(new Event('pagehide'))
    })
  }

  it.each(['reload', 'back_forward'] as const)(
    'an entry without state (#main skip link), sign-out elsewhere, %s twice and scroll in middle or at end without gesture stay empty, then real move saves and notes once',
    async (navType) => {
      seedPlace('lamp')
      markOpened('lamp')
      clearBrowserReadingAtSignOut()
      history.replaceState(null, '', '/kim/lamp#main')
      expect(history.state).toBeNull()
      stubNavigation(navType)
      trackOpenedWrites()

      // Two separate returning document loads stay completely empty.
      for (let pass = 0; pass < 2; pass++) {
        resetDocumentLoad()
        await mountWithMargin('lamp')
        expect(visit()).toBeNull()
        emptyHistory()
        expect(openedWrites).toBe(0)
        // Enter on the skip link is not in SCROLL_KEYS and must not count.
        await act(async () => {
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
        })
        // Automatic browser scroll in the middle and at the end (>= 98%).
        await autoScroll(1400)
        emptyHistory()
        await autoScroll(3950)
        emptyHistory()
        expect(openedWrites).toBe(0)
        if (pass === 0) await leave()
      }

      // Real gesture saves place and notes the article once.
      await readOn(1600)
      expect(readPlaces().map((p) => p.articleId)).toEqual(['lamp'])
      expect(readReadingProgress().map((p) => p.id)).toEqual(['lamp'])
      expect(opened()).toEqual(['lamp'])
      expect(openedWrites).toBe(1)

      // Subsequent save does not re-write qt_opened.
      await readOn(2100)
      expect(openedWrites).toBe(1)
    }
  )

  it('an entry without state after pre-mount input: browser restores scroll and reader presses Enter or taps before LineEngine loads (readOn true), nothing is written', async () => {
    seedPlace('lamp')
    markOpened('lamp')
    clearBrowserReadingAtSignOut()
    history.replaceState(null, '', '/kim/lamp#main')
    stubNavigation('reload')
    trackOpenedWrites()

    await mountWithMargin('lamp', {
      initialY: 1400,
      touchedBeforeMount: true,
    })
    // Let the 150 ms saveTimer settle if onScroll wrongly armed it, then pagehide.
    await act(async () => new Promise((done) => setTimeout(done, 180)))
    await act(async () => {
      window.dispatchEvent(new Event('pagehide'))
    })
    emptyHistory()
    expect(openedWrites).toBe(0)

    await readOn(1700)
    expect(readPlaces().map((p) => p.articleId)).toEqual(['lamp'])
    expect(opened()).toEqual(['lamp'])
    expect(openedWrites).toBe(1)
  })

  it('reload with back, then skip link drops history.state, then wheel and scroll still names the article once', async () => {
    await load('lamp')
    await readOn(1200)
    await leave()
    clearBrowserReadingAtSignOut()
    resetDocumentLoad()
    stubNavigation('reload')
    trackOpenedWrites()

    await mountWithMargin('lamp')
    expect(visit()?.back).toBe(true)
    emptyHistory()
    expect(openedWrites).toBe(0)

    // Reader activates the skip link: history.state becomes null and visit() is null.
    history.replaceState(null, '', '/kim/lamp#main')
    expect(visit()).toBeNull()

    await readOn(1600)
    expect(readPlaces().map((p) => p.articleId)).toEqual(['lamp'])
    expect(opened()).toEqual(['lamp'])
    expect(openedWrites).toBe(1)

    await readOn(2100)
    expect(openedWrites).toBe(1)
  })

  it.each(['reload', 'back_forward'] as const)(
    'an entry without our name after a late mount, sign-out elsewhere, %s writes nothing until a real move, then notes once',
    async (navType) => {
      seedPlace('lamp')
      markOpened('lamp')
      clearBrowserReadingAtSignOut()
      history.replaceState({ __NA: true }, '', '/kim/lamp')
      stubNavigation(navType)
      trackOpenedWrites()

      await mountWithMargin('lamp')
      await autoScroll(1400)
      emptyHistory()
      await autoScroll(3950)
      emptyHistory()
      expect(openedWrites).toBe(0)

      await readOn(1600)
      expect(readPlaces().map((p) => p.articleId)).toEqual(['lamp'])
      expect(readReadingProgress().map((p) => p.id)).toEqual(['lamp'])
      expect(opened()).toEqual(['lamp'])
      expect(openedWrites).toBe(1)

      await readOn(2100)
      expect(openedWrites).toBe(1)
    }
  )

  it('entries without our name or without state, with no sign-out and no prior cookie yet: wait for a move, then save and note once', async () => {
    for (const state of [{ __NA: true }, null] as const) {
      resetDocumentLoad()
      clearReadingPlaces()
      clearVisits()
      history.replaceState(state, '', state ? '/kim/lamp' : '/kim/lamp#s-1-0')
      stubNavigation('reload')
      trackOpenedWrites()

      await mountWithMargin('lamp')
      await autoScroll(1400)
      emptyHistory()
      expect(openedWrites).toBe(0)

      await readOn(1700)
      expect(readPlaces().map((p) => p.articleId)).toEqual(['lamp'])
      expect(opened()).toEqual(['lamp'])
      expect(openedWrites).toBe(1)

      await readOn(2100)
      expect(openedWrites).toBe(1)
      await leave()
    }
  })

  it('with no sign-out, a reload after the skip link keeps the ID and the place', async () => {
    seedPlace('lamp')
    document.cookie = `${OPENED_COOKIE}=door,lamp; Path=/`
    history.replaceState(null, '', '/kim/lamp#main')
    stubNavigation('reload')

    await mountWithMargin('lamp')
    expect(opened()).toEqual(['lamp', 'door'])
    expect(readPlaces().map((p) => p.articleId)).toEqual(['lamp'])
    expect(readReadingProgress().map((p) => p.id)).toEqual(['lamp'])

    await readOn(2100)
    expect(readPlaces().map((p) => p.articleId)).toEqual(['lamp'])
  })

  it('with no sign-out, reloading an entry without our name when qt_opened is present keeps cookie, place and tick', async () => {
    seedPlace('lamp')
    document.cookie = `${OPENED_COOKIE}=door,lamp; Path=/`
    history.replaceState({ __NA: true }, '', '/kim/lamp')
    stubNavigation('reload')

    await mountWithMargin('lamp')
    expect(opened()).toEqual(['lamp', 'door'])
    expect(moves.length).toBeGreaterThan(0)
    expect(
      document.querySelector(
        `#${READ_MARGIN_ID} .qt-read__tick[data-kind="place"]`
      )
    ).not.toBeNull()
  })

  it('a normal reload of an opened article stays noted at front, returns to the same place and draws the tick', async () => {
    seedPlace('lamp')
    noteVisit({ place: { ratio: 0.5, offset: 0.4 } })
    document.cookie = `${OPENED_COOKIE}=door,lamp; Path=/`
    stubNavigation('reload')

    await mountWithMargin('lamp')
    expect(opened()).toEqual(['lamp', 'door'])
    expect(moves.length).toBeGreaterThan(0)
    expect(
      document.querySelector(
        `#${READ_MARGIN_ID} .qt-read__tick[data-kind="place"]`
      )
    ).not.toBeNull()

    await readOn(2200)
    expect(readPlaces().map((p) => p.articleId)).toEqual(['lamp'])
  })

  it('a new link (navigate) counts at once', async () => {
    history.replaceState({ __NA: true }, '', '/kim/lamp')
    stubNavigation('navigate')
    await mountWithMargin('lamp')
    expect(opened()).toEqual(['lamp'])
  })

  it('a reload elsewhere, then a link to an article, counts at once', async () => {
    // Document originally reloaded on /today, then navigated inside the app to /kim/lamp.
    const origin = window.location.origin
    history.replaceState({ __NA: true }, '', '/kim/lamp')
    stubNavigation('reload', `${origin}/today`)
    await mountWithMargin('lamp')
    expect(opened()).toEqual(['lamp'])
  })

  it('reload A, link to B, link back to A counts at once (once-only flag)', async () => {
    const origin = window.location.origin
    const docUrl = `${origin}/kim/lamp`
    history.replaceState({ __NA: true }, '', '/kim/lamp')
    stubNavigation('reload', docUrl)

    // 1. Document reloaded on A (no sign-out: A already opened).
    markOpened('lamp')
    await mountWithMargin('lamp')
    expect(opened()).toEqual(['lamp'])
    await leave()

    // 2. Link inside the app to B while document navigation.type stays 'reload'.
    history.pushState({ __NA: true }, '', '/kim/door')
    await mountWithMargin('door')
    expect(opened()).toEqual(['door', 'lamp'])
    await leave()

    // 3. Clear cookies and follow a fresh link back to A (same pathname as initial reload).
    document.cookie = `${OPENED_COOKIE}=; Path=/; Max-Age=0`
    history.pushState({ __NA: true }, '', '/kim/lamp')
    await mountWithMargin('lamp')
    expect(opened()).toEqual(['lamp'])
  })

  it('after a post-sign-out reload on A, navigating inside the app to B notes B at once', async () => {
    const origin = window.location.origin
    const docUrl = `${origin}/kim/lamp`
    seedPlace('lamp')
    markOpened('lamp')
    clearBrowserReadingAtSignOut()
    history.replaceState({ __NA: true }, '', '/kim/lamp')
    stubNavigation('reload', docUrl)

    await mountWithMargin('lamp')
    expect(opened()).toEqual([])
    await leave()

    history.pushState({ __NA: true }, '', '/kim/door')
    await mountWithMargin('door')
    expect(opened()).toEqual(['door'])
  })

  it.each(['throw', 'ignore'] as const)(
    'a guest whose cookies are blocked (%s), but whose place is saved, still returns to their place and tick on reload',
    async (mode) => {
      seedPlace('lamp')
      history.replaceState(null, '', '/kim/lamp')
      stubNavigation('reload')
      blockCookies(mode)

      await mountWithMargin('lamp')
      expect(moves.length).toBeGreaterThan(0)
      expect(
        document.querySelector(
          `#${READ_MARGIN_ID} .qt-read__tick[data-kind="place"]`
        )
      ).not.toBeNull()

      await readOn(2200)
      expect(readPlaces().map((p) => p.articleId)).toEqual(['lamp'])
    }
  )

  it('forgotVisit keeps placesReadable() guard: with storage blocked on reload, Back still returns to this tab’s own place', async () => {
    stubNavigation('reload')
    blockCookies('ignore')
    ;(kept as { back?: string | null }).back = 'lamp'
    vi.stubGlobal('localStorage', {
      getItem() {
        throw new Error('blocked')
      },
      setItem() {
        throw new Error('blocked')
      },
      removeItem() {
        throw new Error('blocked')
      },
    })
    moves = []
    vi.spyOn(window, 'scrollTo').mockImplementation(((to: ScrollToOptions) => {
      if (typeof to?.top === 'number') {
        y = to.top
        moves.push(Math.round(y))
      }
    }) as typeof window.scrollTo)

    const body = document.createElement('div')
    body.getBoundingClientRect = () =>
      ({ top: -y, bottom: HEIGHT - y, height: HEIGHT }) as DOMRect
    function View() {
      useReadingPosition('lamp', {
        body: () => body,
        onSave: () => {},
        visited: () => ({ ratio: 0.5, offset: 0.45 }),
      })
      return null
    }
    root = createRoot(document.createElement('div'))
    await act(async () => root!.render(createElement(View)))
    await act(async () => new Promise((done) => setTimeout(done, 80)))
    expect(moves.length).toBeGreaterThan(0)
    expect(y).toBeGreaterThan(400)
  })

  it('forgotVisit keeps !entry?.alone guard: an alone visit on reload still returns to its tab-local place', async () => {
    stubNavigation('reload')
    noteVisit({ place: { ratio: 0.5, offset: 0.45 }, alone: true })
    ;(kept as { back?: string | null }).back = 'lamp'
    moves = []
    vi.spyOn(window, 'scrollTo').mockImplementation(((to: ScrollToOptions) => {
      if (typeof to?.top === 'number') {
        y = to.top
        moves.push(Math.round(y))
      }
    }) as typeof window.scrollTo)

    const body = document.createElement('div')
    body.getBoundingClientRect = () =>
      ({ top: -y, bottom: HEIGHT - y, height: HEIGHT }) as DOMRect
    function View() {
      useReadingPosition('lamp', {
        body: () => body,
        onSave: () => {},
        visited: () => ({ ratio: 0.5, offset: 0.45 }),
      })
      return null
    }
    root = createRoot(document.createElement('div'))
    await act(async () => root!.render(createElement(View)))
    await act(async () => new Promise((done) => setTimeout(done, 80)))
    expect(moves.length).toBeGreaterThan(0)
    expect(y).toBeGreaterThan(400)
  })
})

describe('returning load without a valid visit always waits for a gesture regardless of qt_opened', () => {
  let moves: number[] = []
  let openedWrites = 0

  function stubNavigation(
    type: NavigationTimingType,
    name = window.location.href
  ) {
    vi.spyOn(performance, 'getEntriesByType').mockImplementation((kind) =>
      kind === 'navigation'
        ? ([{ type, name }] as unknown as PerformanceEntryList)
        : []
    )
  }

  function trackOpenedWrites() {
    openedWrites = 0
    Object.defineProperty(document, 'cookie', {
      configurable: true,
      get() {
        return cookieAccessor.get.call(document)
      },
      set(value: string) {
        if (
          value.startsWith(`${OPENED_COOKIE}=`) &&
          !value.startsWith(`${OPENED_COOKIE}=;`) &&
          !value.includes('Max-Age=0')
        ) {
          openedWrites += 1
        }
        cookieAccessor.set.call(document, value)
      },
    })
  }

  function blockCookies() {
    Object.defineProperty(document, 'cookie', {
      configurable: true,
      get: () => '',
      set: () => {},
    })
  }

  async function mountTab(
    id = 'lamp',
    {
      initialY = 0,
      touchedBeforeMount = false,
    }: { initialY?: number; touchedBeforeMount?: boolean } = {}
  ) {
    y = initialY
    moves = []
    vi.spyOn(window, 'scrollTo').mockImplementation(((to: ScrollToOptions) => {
      if (typeof to?.top === 'number') {
        y = to.top
        moves.push(Math.round(y))
      }
    }) as typeof window.scrollTo)
    vi.spyOn(window, 'scrollBy').mockImplementation(((by: ScrollToOptions) => {
      if (typeof by?.top === 'number') {
        y = Math.max(0, y + by.top)
        moves.push(Math.round(y))
        window.dispatchEvent(new Event('scroll'))
      }
    }) as typeof window.scrollBy)

    document.body.innerHTML = `<div id="${READ_MARGIN_ID}"></div><div id="${READ_BODY_ID}"><p id="s-0-0">First line.</p><p id="s-1-0">She lit the lamp. It was late.</p></div><div id="host"></div>`
    const margin = document.getElementById(READ_MARGIN_ID)!
    margin.getBoundingClientRect = () =>
      ({
        top: 0,
        bottom: HEIGHT,
        height: HEIGHT,
        left: 0,
        right: 20,
        width: 20,
      }) as DOMRect
    const body = document.getElementById(READ_BODY_ID) as HTMLElement & {
      qtReadingInputPath?: string
    }
    body.getBoundingClientRect = () =>
      ({
        top: -y,
        bottom: HEIGHT - y,
        height: HEIGHT,
        left: 0,
        right: 600,
        width: 600,
      }) as DOMRect
    if (touchedBeforeMount) body.qtReadingInputPath = location.pathname
    const p0 = document.getElementById('s-0-0')!
    p0.getBoundingClientRect = () =>
      ({
        top: 40 - y,
        bottom: 80 - y,
        height: 40,
        left: 0,
        right: 600,
        width: 600,
      }) as DOMRect
    const p1 = document.getElementById('s-1-0')!
    p1.getBoundingClientRect = () =>
      ({
        top: 400,
        bottom: 500,
        height: 100,
        left: 0,
        right: 600,
        width: 600,
      }) as DOMRect

    root = createRoot(document.getElementById('host')!)
    await act(async () =>
      root!.render(
        createElement(LineEngine, {
          article: { id, href: `/kim/${id}`, title: `The ${id}` } as never,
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
    await act(async () => new Promise((done) => setTimeout(done, 80)))
  }

  async function autoScroll(to: number) {
    await act(async () => {
      y = to
      window.dispatchEvent(new Event('scroll'))
      window.dispatchEvent(new Event('pagehide'))
    })
  }

  it.each(['null-state', 'late-mount'] as const)(
    'sign-out elsewhere, next reader only opened the article (ID in cookie, no place), sleeping old tab reloads (%s): list stays empty without a gesture, then real move saves',
    async (mode) => {
      clearBrowserReadingAtSignOut()
      // Next reader opened `lamp` (writing qt_opened) without scrolling yet.
      markOpened('lamp')
      expect(readPlaces()).toEqual([])

      if (mode === 'null-state')
        history.replaceState(null, '', '/kim/lamp#content')
      else history.replaceState({ __NA: true }, '', '/kim/lamp')
      stubNavigation('reload')

      await mountTab('lamp', { initialY: 1400, touchedBeforeMount: true })
      await act(async () => new Promise((done) => setTimeout(done, 180)))
      await autoScroll(1400)
      await autoScroll(3950)
      expect(readPlaces()).toEqual([])
      expect(readReadingProgress()).toEqual([])
      expect(cookieIds(document.cookie, FINISHED_COOKIE)).toEqual([])
      expect(opened()).toEqual(['lamp'])

      await readOn(1700)
      expect(readPlaces().map((p) => p.articleId)).toEqual(['lamp'])
      expect(readReadingProgress().map((p) => p.id)).toEqual(['lamp'])
    }
  )

  it.each([
    ['null state on #content', false, '/kim/lamp#content'],
    ['named pre-sign-out entry on #s-1-0', true, '/kim/lamp#s-1-0'],
    ['null state on ?highlight=kept-1', false, '/kim/lamp?highlight=kept-1'],
    [
      'named pre-sign-out entry on ?highlight=kept-1',
      true,
      '/kim/lamp?highlight=kept-1',
    ],
  ] as const)(
    'sign-out elsewhere, next reader has a place at 20%, sleeping old tab reloads (%s): 20% place is not overwritten until a real gesture',
    async (_label, hadNamedVisit, url) => {
      let oldState: unknown = null
      if (hadNamedVisit) {
        history.replaceState({ __NA: true }, '', url)
        noteVisit({ place: { ratio: 0.65, offset: 0.55 } })
        oldState = url.includes('#s-')
          ? {
              ...(history.state as Record<string, unknown>),
              [LANDED_FIELD]: 100,
            }
          : history.state
      }
      clearBrowserReadingAtSignOut()
      // Next reader opened `lamp` and saved a place at 20%.
      markOpened('lamp')
      savePlace({
        articleId: 'lamp',
        href: '/kim/lamp',
        title: 'The lamp',
        sentence: 'Next reader line.',
        percent: 0.2,
        updatedAt: 200,
        finished: false,
      })
      saveReadingProgress({ id: 'lamp', ratio: 0.2, offset: 0.15 })

      // Sleeping old tab wakes and reloads on its pre-sign-out entry.
      history.replaceState(oldState, '', url)
      resetDocumentLoad()
      stubNavigation('reload')

      await mountTab('lamp', { initialY: 2600 })
      await autoScroll(2600)
      await autoScroll(3950)
      expect(readPlaces()).toHaveLength(1)
      expect(readPlaces()[0]!.percent).toBe(0.2)
      expect(readPlaces()[0]!.sentence).toBe('Next reader line.')
      expect(readPlaces()[0]!.finished).toBe(false)
      expect(readReadingProgress()).toEqual([
        { id: 'lamp', ratio: 0.2, offset: 0.15 },
      ])
      expect(cookieIds(document.cookie, FINISHED_COOKIE)).toEqual([])

      // A real gesture updates the place normally.
      await readOn(2600)
      expect(readPlaces()[0]!.percent).toBeGreaterThan(0.5)
    }
  )

  it.each(['null-state', 'late-mount'] as const)(
    'no sign-out: place removed on Shelf leaves ID in cookie, reloading an unnamed entry (%s) keeps it removed until a real gesture',
    async (mode) => {
      markOpened('lamp')
      savePlace({
        articleId: 'lamp',
        href: '/kim/lamp',
        title: 'The lamp',
        sentence: 'She lit the lamp.',
        percent: 0.5,
        updatedAt: 100,
        finished: false,
      })
      saveReadingProgress({ id: 'lamp', ratio: 0.5, offset: 0.4 })
      expect(removePlace('lamp')).not.toBeNull()
      expect(opened()).toEqual(['lamp'])
      expect(readPlaces()).toEqual([])

      if (mode === 'null-state')
        history.replaceState(null, '', '/kim/lamp#content')
      else history.replaceState({ __NA: true }, '', '/kim/lamp')
      resetDocumentLoad()
      stubNavigation('reload')

      await mountTab('lamp', { initialY: 1600 })
      await autoScroll(1600)
      await autoScroll(3950)
      expect(readPlaces()).toEqual([])
      expect(readReadingProgress()).toEqual([])
      expect(cookieIds(document.cookie, FINISHED_COOKIE)).toEqual([])
      expect(opened()).toEqual(['lamp'])

      await readOn(1700)
      expect(readPlaces().map((p) => p.articleId)).toEqual(['lamp'])
    }
  )

  it('reload on null state, clearVisits() runs after mount, then wheel and scroll still names the article once', async () => {
    clearBrowserReadingAtSignOut()
    history.replaceState(null, '', '/kim/lamp#content')
    resetDocumentLoad()
    stubNavigation('reload')
    trackOpenedWrites()

    await mountTab('lamp')
    expect(opened()).toEqual([])
    expect(openedWrites).toBe(0)

    // Delayed reading-places cleanup clears kept.back after mount.
    clearVisits()
    expect((kept as { back?: string | null }).back).toBeNull()

    await readOn(1600)
    expect(readPlaces().map((p) => p.articleId)).toEqual(['lamp'])
    expect(opened()).toEqual(['lamp'])
    expect(openedWrites).toBe(1)

    await readOn(2100)
    expect(openedWrites).toBe(1)
  })

  it('in-app Back onto an old named entry with #s-1-0 and landed mark (navigation type navigate) keeps the next reader’s 20% place until a gesture', async () => {
    history.replaceState({ __NA: true }, '', '/kim/lamp#s-1-0')
    noteVisit({ place: { ratio: 0.65, offset: 0.55 } })
    const oldState = {
      ...(history.state as Record<string, unknown>),
      [LANDED_FIELD]: 100,
    }
    clearBrowserReadingAtSignOut()
    markOpened('lamp')
    savePlace({
      articleId: 'lamp',
      href: '/kim/lamp',
      title: 'The lamp',
      sentence: 'Next reader line.',
      percent: 0.2,
      updatedAt: 200,
      finished: false,
    })
    saveReadingProgress({ id: 'lamp', ratio: 0.2, offset: 0.15 })

    // In-app Back step: document navigation.type is 'navigate' so loadedAgain() is false.
    history.replaceState(oldState, '', '/kim/lamp#s-1-0')
    resetDocumentLoad()
    stubNavigation('navigate')

    await mountTab('lamp', { initialY: 2600 })
    await autoScroll(2600)
    await autoScroll(3950)
    expect(readPlaces()).toHaveLength(1)
    expect(readPlaces()[0]!.percent).toBe(0.2)
    expect(readPlaces()[0]!.sentence).toBe('Next reader line.')
    expect(readPlaces()[0]!.finished).toBe(false)
    expect(readReadingProgress()).toEqual([
      { id: 'lamp', ratio: 0.2, offset: 0.15 },
    ])
    expect(cookieIds(document.cookie, FINISHED_COOKIE)).toEqual([])

    await readOn(2600)
    expect(readPlaces()[0]!.percent).toBeGreaterThan(0.5)
  })

  it('control: a new in-app link (navigate) notes opened and saves on scroll at once', async () => {
    history.replaceState({ __NA: true }, '', '/kim/lamp')
    resetDocumentLoad()
    stubNavigation('navigate')

    await mountTab('lamp')
    expect(opened()).toEqual(['lamp'])
    await autoScroll(1400)
    expect(readPlaces().map((p) => p.articleId)).toEqual(['lamp'])
  })

  it.each(['reload', 'back_forward'] as const)(
    'control: valid named visit with blocked cookies on %s returns to the place, draws the tick and does not block onScroll/stay()',
    async (navType) => {
      savePlace({
        articleId: 'lamp',
        href: '/kim/lamp',
        title: 'The lamp',
        sentence: 'She lit the lamp.',
        percent: 0.5,
        updatedAt: 100,
        finished: false,
      })
      saveReadingProgress({ id: 'lamp', ratio: 0.5, offset: 0.4 })
      noteVisit({ place: { ratio: 0.5, offset: 0.4 } })
      blockCookies()
      resetDocumentLoad()
      stubNavigation(navType)

      await mountTab('lamp')
      expect(moves.length).toBeGreaterThan(0)
      expect(
        document.querySelector(
          `#${READ_MARGIN_ID} .qt-read__tick[data-kind="place"]`
        )
      ).not.toBeNull()
      // Waiting for a gesture must NOT be set on a valid named visit, so
      // onScroll still reaches returnHold/stay() when the browser nudges scroll.
      const before = moves.length
      await act(async () => {
        y = 2400
        window.dispatchEvent(new Event('scroll'))
        await new Promise((done) => setTimeout(done, 80))
      })
      expect(moves.length).toBeGreaterThan(before)
      expect(y).toBeLessThan(2000)
    }
  )

  it('control: ordinary Back (back_forward) with a valid visit returns to the place and draws the tick at once', async () => {
    savePlace({
      articleId: 'lamp',
      href: '/kim/lamp',
      title: 'The lamp',
      sentence: 'She lit the lamp.',
      percent: 0.5,
      updatedAt: 100,
      finished: false,
    })
    saveReadingProgress({ id: 'lamp', ratio: 0.5, offset: 0.4 })
    noteVisit({ place: { ratio: 0.5, offset: 0.4 } })
    document.cookie = `${OPENED_COOKIE}=door,lamp; Path=/`
    resetDocumentLoad()
    stubNavigation('back_forward')

    await mountTab('lamp')
    expect(opened()).toEqual(['lamp', 'door'])
    expect(moves.length).toBeGreaterThan(0)
    expect(
      document.querySelector(
        `#${READ_MARGIN_ID} .qt-read__tick[data-kind="place"]`
      )
    ).not.toBeNull()
  })
})

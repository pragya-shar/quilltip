// @vitest-environment happy-dom
// A page can outlive the account that read in it: asleep in another tab, or kept
// by the browser for Back. It hears of the end as it wakes, retires and loads
// again (`lib/auth/accountMove.ts`). Where the sign-out found no room for its
// mark (`hooks/read/clearReading.ts`), nothing else tells that new load that the
// visits of this tab were another reader's. So a page that retires forgets the
// visits it knew, and none that a newer reader made in the same tab.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import { READ_BODY_ID } from '@/components/read/readIds'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('@/hooks/read/useResumedIntent', () => ({
  useResumedIntent: () => null,
  useResumedIntentWithAccount: () => null,
}))

const ADDRESS = 'https://example.convex.cloud'
const TOKEN = '__convexAuthJWT_httpsexampleconvexcloud'
const REFRESH = '__convexAuthRefreshToken_httpsexampleconvexcloud'
const PLACES = 'quilltip:reading-position:v2'
const VISITS = 'quilltip:reading-visits:v1'
const MARKS = ['quilltip:reading-sign-out:v1', 'quilltip:reading-reset:v1']
const COOKIES = ['qt_opened', 'qt_finished']
const HEIGHT = 4000

const jwt = (sub: string) =>
  `h.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.s`

/** What `localStorage` refuses to write, and to read. */
let refused: readonly string[] = []
let unreadable: string | null = null
/** What the tab refuses to do with its visits. */
let denied: 'read' | 'remove' | null = null

/** What the browser keeps for every tab, and what it keeps for this one. */
let lasting = new Map<string, string>()
let ofTab = new Map<string, string>()

/** Storage as one page has it: the account check changes the prototype, and a
 * page that loads starts from a new one. */
function storages(local: typeof lasting, session: typeof ofTab) {
  class PageStorage {
    constructor(readonly data: Map<string, string>) {}
    get length() {
      return this.data.size
    }
    key(n: number) {
      return [...this.data.keys()][n] ?? null
    }
    getItem(key: string) {
      if (this.data === lasting && key === unreadable)
        throw new DOMException('Blocked', 'SecurityError')
      this.deny('read', key)
      return this.data.get(key) ?? null
    }
    setItem(key: string, value: string) {
      if (this.data === lasting && refused.includes(key))
        throw new DOMException('Full', 'QuotaExceededError')
      this.data.set(key, String(value))
    }
    removeItem(key: string) {
      this.deny('remove', key)
      this.data.delete(key)
    }
    deny(what: typeof denied, key: string) {
      if (this.data !== lasting && key === VISITS && denied === what)
        throw new DOMException('Blocked', 'SecurityError')
    }
    clear() {
      this.data.clear()
    }
  }
  return [PageStorage, new PageStorage(local), new PageStorage(session)]
}

const GLOBALS = ['Storage', 'localStorage', 'sessionStorage'] as const
function define(values: readonly unknown[]) {
  for (const target of new Set<object>([globalThis, window]))
    GLOBALS.forEach((name, i) =>
      Object.defineProperty(target, name, {
        configurable: true,
        writable: true,
        value: values[i],
      })
    )
}
const defined = () => GLOBALS.map((name) => globalThis[name])
const real = defined()

function storeSession(sub: string) {
  lasting.set(TOKEN, jwt(sub))
  lasting.set(REFRESH, `r1|${sub.split('|')[1]}`)
}
function endSession() {
  lasting.delete(TOKEN)
  lasting.delete(REFRESH)
}
/** All that this browser keeps for every tab. */
const everything = () =>
  JSON.stringify([
    [...lasting],
    document.cookie.split('; ').filter((cookie) => !cookie.endsWith('=')),
  ])
const places = () =>
  JSON.parse(localStorage.getItem(PLACES) ?? '[]') as {
    articleId: string
    percent: number
  }[]
const rows = () =>
  JSON.parse(sessionStorage.getItem(VISITS) ?? '[]') as {
    id: string
    place?: object
  }[]

/** The part of the connection that the account check uses. */
class Connection {
  bound?: string
  handed?: string
  retired = false
  setAuth = vi.fn()
  close = vi.fn(async () => {})
  sync = { close: vi.fn(async () => {}) }
  constructor(readonly url: string) {}
}

type Listener = [
  target: EventTarget,
  type: string,
  listener: EventListenerOrEventListenerObject,
  options?: boolean | AddEventListenerOptions,
]
const targets: EventTarget[] = [window, document]
const native = new Map(
  targets.map((target) => [
    target,
    {
      add: target.addEventListener.bind(target),
      remove: target.removeEventListener.bind(target),
    },
  ])
)
/** The listeners of the page on screen. */
let listening: Listener[] = []

type Page = {
  gate: Connection
  reading: typeof import('@/hooks/read/clearReading')
  visits: typeof import('@/hooks/read/visit')
  root: Root | null
  listeners: Listener[]
  /** Its connection asks who is signed in. */
  ask: () => Promise<unknown>
}
/** The visits that a page has in its memory. */
const known = (page: Page) => [...new Map(page.reading.kept.known).keys()]
let open: Page[] = []
let reload: ReturnType<typeof vi.fn<() => void>>
let y = 0

const settle = () =>
  act(async () => {
    await new Promise((done) => setTimeout(done, 120))
  })

/** One load of the page that the address names, an article or not, in this
 * tab's entry. Each load has its own modules, as a page has its own memory. */
async function load(
  account: string | null,
  type: NavigationTimingType = 'navigate',
  picture?: () => boolean
): Promise<Page> {
  vi.resetModules()
  define(storages(lasting, ofTab))
  y = 0
  vi.spyOn(performance, 'getEntriesByType').mockImplementation((kind) =>
    kind === 'navigation'
      ? ([{ type, name: location.href }] as unknown as PerformanceEntryList)
      : []
  )
  const id = location.pathname.split('/').at(-1)!
  document.body.innerHTML = `<div id="${READ_BODY_ID}"><p>She lit the lamp. It was late.</p>${picture ? '<img alt="">' : ''}</div><div id="host"></div>`
  const body = document.getElementById(READ_BODY_ID)!
  body.getBoundingClientRect = () =>
    ({ top: -y, bottom: HEIGHT - y, height: HEIGHT, left: 0 }) as DOMRect
  if (picture)
    Object.defineProperty(body.querySelector('img')!, 'complete', {
      configurable: true,
      get: picture,
    })
  const listeners: Listener[] = []
  listening = listeners
  const [reading, visits, move, { LineEngine }] = await Promise.all([
    import('@/hooks/read/clearReading'),
    import('@/hooks/read/visit'),
    import('@/lib/auth/accountMove'),
    import('@/components/read/LineEngine'),
  ])
  if (account) storeSession(account)
  const gate = new Connection(ADDRESS)
  const ask = () =>
    move.checked(
      gate as never,
      [async () => localStorage.getItem(TOKEN), () => {}] as never,
      { forceRefreshToken: false }
    )
  await ask()
  expect(gate.bound).toBe(account?.split('|')[0])
  const article = location.pathname.startsWith('/kim/')
  const root = article ? createRoot(document.getElementById('host')!) : null
  const page = { gate, reading, visits, root, listeners, ask }
  open.push(page)
  await act(async () =>
    root?.render(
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
  await settle()
  return page
}

const hush = (page: Page) => {
  for (const [target, type, listener, options] of page.listeners)
    native.get(target)!.remove(type, listener, options)
}

/** The page goes, and nothing of it stays. */
async function close(page: Page) {
  open = open.filter((one) => one !== page)
  await act(async () => {
    window.dispatchEvent(new Event('pagehide'))
  })
  await act(async () => page.root?.unmount())
  hush(page)
}

async function loadAgain(page: Page, account: string | null) {
  await close(page)
  return load(account, 'reload')
}

/** The page goes, and the browser keeps it as it is, to show on Back. `first`
 * is what the page does there before it hears that it is shown again. */
async function keepForBack(page: Page) {
  await act(async () => {
    window.dispatchEvent(new Event('pagehide'))
  })
  const { state } = history
  const path = location.pathname
  const nodes = [...document.body.childNodes]
  const at = y
  const own = defined()
  document.body.replaceChildren()
  hush(page)
  return async (first?: () => void) => {
    document.body.replaceChildren(...nodes)
    define(own)
    history.replaceState(state, '', path)
    y = at
    listening = page.listeners
    for (const [target, type, listener, options] of page.listeners)
      native.get(target)!.add(type, listener, options)
    first?.()
    await act(async () => {
      window.dispatchEvent(
        Object.assign(new Event('pageshow'), { persisted: true })
      )
    })
  }
}

/** The tab is looked at again. */
const wake = () =>
  act(async () => {
    document.dispatchEvent(new Event('visibilitychange'))
  })

/** Another tab of this browser, with a memory and visits of its own. */
async function elsewhere(run: () => Promise<void>) {
  const own = defined()
  define(storages(lasting, new Map()))
  vi.resetModules()
  try {
    await run()
  } finally {
    define(own)
  }
}

/** A sign-out in another tab, which finds no room for its mark, or does. */
const signOutElsewhere = (noRoomFor: readonly string[] = MARKS) =>
  elsewhere(async () => {
    const { clearBrowserReadingAtSignOut } =
      await import('@/shell/signOut/clearAtPress')
    refused = noRoomFor
    clearBrowserReadingAtSignOut(localStorage)
    endSession()
    refused = []
    expect(places()).toEqual([])
  })

/** The next reader opens the article in another tab, and reads on to `at`. */
const readElsewhere = (id: string, at?: number) =>
  elsewhere(async () => {
    const { markOpened, savePlace } = await import('@/hooks/read/readingPlace')
    const { saveReadingProgress } =
      await import('@/lib/articles/readingProgress')
    markOpened(id)
    if (at === undefined) return
    savePlace({
      articleId: id,
      href: `/kim/${id}`,
      title: `The ${id}`,
      sentence: 'She lit the lamp.',
      percent: 0.1,
      updatedAt: Date.now(),
      finished: false,
    })
    saveReadingProgress({
      id,
      ratio: (window.innerHeight + at) / HEIGHT,
      offset: at / HEIGHT,
    })
  })

/** Twenty newer visits take the room of all the earlier ones of this tab. */
function visitMore(page: Page) {
  const before = rows()
  for (let n = 0; n < 20; n++) {
    history.pushState({ __NA: true }, '', `/kim/door-${n}`)
    page.visits.noteVisit()
  }
  expect(rows()).toHaveLength(20)
  for (const { id } of before)
    expect(rows().some((row) => row.id === id)).toBe(false)
}

/** A guest goes on in this tab, on a page of its own, which then goes. Their
 * place is in the tab only. Gives their visit, the newest. */
async function guestReads() {
  history.pushState({ __NA: true }, '', '/kim/gate')
  const page = await load(null)
  page.visits.noteVisit({ place: { ratio: 0.4, offset: 0.2 }, alone: true })
  await close(page)
  return rows()[0]!
}

/** The reader takes the page there. */
const readOn = (to: number) =>
  act(async () => {
    window.dispatchEvent(new Event('wheel'))
    y = to
    window.dispatchEvent(new Event('scroll'))
    window.dispatchEvent(new Event('pagehide'))
  })

/** The browser puts the page there itself, as after a load. */
const browserScroll = (to: number) =>
  act(async () => {
    y = to
    window.dispatchEvent(new Event('scroll'))
    window.dispatchEvent(new Event('pagehide'))
  })

const forgetCookies = () => {
  for (const name of COOKIES)
    document.cookie = `${name}=; Path=/; Max-Age=0; SameSite=Lax`
}

// The first load of these modules is the slow one.
beforeAll(async () => {
  await import('@/components/read/LineEngine')
  await import('@/lib/auth/accountMove')
}, 60_000)

beforeEach(() => {
  refused = []
  unreadable = null
  denied = null
  lasting = new Map()
  ofTab = new Map()
  define(storages(lasting, ofTab))
  forgetCookies()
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
  window.scrollTo = ((to: ScrollToOptions) => {
    y = to.top ?? y
  }) as typeof window.scrollTo
  window.scrollBy = ((by: ScrollToOptions) => {
    y += by.top ?? 0
  }) as typeof window.scrollBy
  reload = vi.fn<() => void>()
  vi.spyOn(window.location, 'reload').mockImplementation(reload)
  for (const target of targets) {
    const { add, remove } = native.get(target)!
    vi.spyOn(target, 'addEventListener').mockImplementation(
      (type, listener, options) => {
        if (listener) listening.push([target, type, listener, options])
        add(type, listener, options)
      }
    )
    vi.spyOn(target, 'removeEventListener').mockImplementation(
      (type, listener, options) => {
        const at = listening.findIndex(
          (one) => one[0] === target && one[1] === type && one[2] === listener
        )
        if (at >= 0) listening.splice(at, 1)
        remove(type, listener, options)
      }
    )
  }
})

afterEach(async () => {
  try {
    refused = []
    unreadable = null
    denied = null
    for (const page of [...open]) await close(page)
  } finally {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    forgetCookies()
    define(real)
    document.body.innerHTML = ''
  }
})

describe('an old tab that loads again after a sign-out that could not write its mark', () => {
  it.each([
    ['another account', 'userB|s2'],
    ['a guest', null],
  ])(
    'goes to the place of the next reader, and keeps it until they move (%s)',
    async (_who, next) => {
      const old = await load('userA|s1')
      await readOn(1300)
      expect(rows()[0]!.place).toBeDefined()

      await signOutElsewhere()
      if (next) storeSession(next)
      await readElsewhere('lamp', 420)
      expect(old.reading.readingGeneration()).toBe(0)

      const before = everything()
      await wake()
      expect(old.gate.retired).toBe(true)
      expect(reload).toHaveBeenCalledTimes(1)
      expect(everything()).toBe(before)
      expect(rows()).toEqual([])

      const list = localStorage.getItem(PLACES)
      await loadAgain(old, next)
      expect(Math.round(y)).toBe(420)
      await browserScroll(1300)
      expect(localStorage.getItem(PLACES)).toBe(list)
      expect(document.cookie).toContain('qt_opened=lamp')

      await readOn(2600)
      expect(places().map((place) => place.articleId)).toEqual(['lamp'])
      expect(places()[0]!.percent).toBeGreaterThan(0.5)
    }
  )

  it('does not go back to a place that was never in the list', async () => {
    const old = await load('userA|s1')
    old.visits.noteVisit({ place: { ratio: 0.5, offset: 0.325 }, alone: true })
    await signOutElsewhere()
    await wake()
    expect(old.gate.retired).toBe(true)

    await loadAgain(old, null)
    expect(y).toBe(0)
    expect(places()).toEqual([])
  })

  it('takes no scroll of the browser for a place where the next reader only opened the article', async () => {
    const old = await load('userA|s1')
    await readOn(1300)
    await signOutElsewhere()
    await readElsewhere('lamp')
    await wake()

    await loadAgain(old, null)
    await browserScroll(1300)
    expect(places()).toEqual([])
    await readOn(1400)
    expect(places().map((place) => place.articleId)).toEqual(['lamp'])
  })
})

describe('a page that retires', () => {
  it('leaves the visits of a newer reader in the same tab byte for byte', async () => {
    const old = await load('userA|s1')
    await readOn(1300)
    const earlier = rows()[0]!.id
    const back = await keepForBack(old)
    await signOutElsewhere()

    // A guest goes on in this tab, on a page of its own. Their place is in the
    // tab only.
    history.pushState({ __NA: true }, '', '/kim/door')
    const next = await load(null)
    next.visits.noteVisit({ place: { ratio: 0.4, offset: 0.2 }, alone: true })
    await close(next)
    const theirs = { state: history.state, path: location.pathname }
    const [newer, ...others] = rows()
    expect(newer!.place).toEqual({ ratio: 0.4, offset: 0.2 })
    expect(others.map(({ id }) => id)).toEqual([earlier])

    // A late landing of the old page writes the whole list once more.
    await back(() => old.visits.noteVisit({ put: 1300 }))
    expect(old.gate.retired).toBe(true)
    expect(sessionStorage.getItem(VISITS)).toBe(JSON.stringify([newer]))

    // Forward again: the guest is where they were.
    await close(old)
    history.replaceState(theirs.state, '', theirs.path)
    await load(null, 'back_forward')
    expect(Math.round(y)).toBe(800)
  })

  it('leaves a visit that a newer reader went on with', async () => {
    history.replaceState({ __NA: true }, '', '/kim/door')
    const first = await load('userA|s1')
    await readOn(700)
    await close(first)
    const entry = history.state
    const was = rows()[0]!
    history.pushState({ __NA: true }, '', '/kim/lamp')
    const old = await load('userA|s1')
    await readOn(1300)
    const back = await keepForBack(old)
    await signOutElsewhere()

    // A guest goes back to the first article, whose page the browser let go,
    // and reads on there.
    history.replaceState(entry, '', '/kim/door')
    const next = await load(null, 'back_forward')
    await readOn(2000)
    await close(next)
    const theirs = rows()[0]!
    expect(theirs.id).toBe(was.id)
    expect(theirs.place).not.toEqual(was.place)
    expect(rows()).toHaveLength(2)

    await back()
    expect(old.gate.retired).toBe(true)
    expect(sessionStorage.getItem(VISITS)).toBe(JSON.stringify([theirs]))
    expect(known(old)).toEqual([])
  })

  it('has known the visits that the tab keeps and no more, and forgets them all', async () => {
    const old = await load('userA|s1')
    await readOn(1300)
    for (let n = 0; n < 30; n++) {
      history.pushState({ __NA: true }, '', `/kim/door-${n}`)
      old.visits.noteVisit({ put: n })
    }
    expect(rows()).toHaveLength(20)
    expect(known(old).sort()).toEqual(
      rows()
        .map(({ id }) => id)
        .sort()
    )
    const back = await keepForBack(old)
    await signOutElsewhere()
    const newer = await guestReads()
    expect(rows()).toHaveLength(20)

    await back()
    expect(old.gate.retired).toBe(true)
    expect(sessionStorage.getItem(VISITS)).toBe(JSON.stringify([newer]))
    expect(known(old)).toEqual([])
  })

  it('leaves every visit where the tab refuses to be read, and still knows its own', async () => {
    const old = await load('userA|s1')
    await readOn(1300)
    const back = await keepForBack(old)
    await signOutElsewhere()
    const newer = await guestReads()
    const before = sessionStorage.getItem(VISITS)

    denied = 'read'
    await back()
    denied = null
    expect(old.gate.retired).toBe(true)
    expect(sessionStorage.getItem(VISITS)).toBe(before)

    old.reading.stopReadingHere()
    expect(sessionStorage.getItem(VISITS)).toBe(JSON.stringify([newer]))
    expect(known(old)).toEqual([])
  })

  it('after it went on with a new account forgets the visits of that one alone', async () => {
    const page = await load(null)
    await readOn(1300)
    // As a sign-in does where the session before it ended unheard.
    const { clearBrowserReadingAtSignOut } =
      await import('@/shell/signOut/clearAtPress')
    clearBrowserReadingAtSignOut(localStorage, { continuing: true })
    expect(rows()).toEqual([])
    expect(known(page)).toEqual([])

    storeSession('userB|s2')
    await page.ask()
    expect(page.gate.bound).toBe('userB')
    await readOn(900)
    expect(known(page)).toEqual(rows().map(({ id }) => id))
    expect(known(page)).toHaveLength(1)

    const back = await keepForBack(page)
    await signOutElsewhere()
    const newer = await guestReads()
    expect(rows()).toHaveLength(2)
    await back()
    expect(page.gate.retired).toBe(true)
    expect(sessionStorage.getItem(VISITS)).toBe(JSON.stringify([newer]))
    expect(known(page)).toEqual([])
  })

  it('notes no place for a return that was under way', async () => {
    const first = await load('userA|s1')
    await readOn(1300)
    await close(first)
    history.pushState({ __NA: true }, '', '/kim/lamp')
    // The return waits for the picture to take its room.
    let drawn = false
    const old = await load('userA|s1', 'navigate', () => drawn)
    expect(y).toBe(0)

    await signOutElsewhere()
    await readElsewhere('lamp', 420)
    await wake()
    expect(old.gate.retired).toBe(true)
    drawn = true
    await act(async () => {
      document.getElementById(READ_BODY_ID)!.dispatchEvent(new Event('load'))
    })
    await settle()
    expect(y).toBe(0)
    expect(rows().filter(({ place }) => place)).toEqual([])
  })

  it('forgets what it found as it loaded, where it shows no article', async () => {
    const first = await load('userA|s1')
    await readOn(1300)
    const entry = history.state
    await close(first)
    history.pushState({ __NA: true }, '', '/pocket')
    const old = await load('userA|s1')
    expect(rows()[0]!.place).toBeDefined()
    await signOutElsewhere()
    await readElsewhere('lamp', 420)
    await wake()
    expect(old.gate.retired).toBe(true)
    expect(rows()).toEqual([])

    await close(old)
    history.replaceState(entry, '', '/kim/lamp')
    await load(null, 'back_forward')
    expect(Math.round(y)).toBe(420)
  })

  it('notes no place for a scroll, a press or a landing that still comes', async () => {
    const old = await load('userA|s1')
    await readOn(1300)
    await signOutElsewhere()
    await readElsewhere('door', 420)
    const before = everything()
    await wake()
    expect(old.gate.retired).toBe(true)

    await readOn(2400)
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageDown' }))
      window.dispatchEvent(new Event('pointerdown'))
    })
    await browserScroll(2600)
    await settle()
    // A late font can put the page on its line once more.
    old.visits.noteVisit({ put: 2600 })
    expect(rows().filter(({ place }) => place)).toEqual([])
    expect(everything()).toBe(before)
  })

  it('as its account could not be read for a moment goes to the place in the list, and saves only after a gesture', async () => {
    const old = await load('userA|s1')
    await readOn(1300)
    const list = localStorage.getItem(PLACES)
    unreadable = TOKEN
    await wake()
    unreadable = null
    expect(old.gate.retired).toBe(true)
    expect(rows()).toEqual([])

    await loadAgain(old, 'userA|s1')
    expect(Math.round(y)).toBe(1300)
    await browserScroll(2600)
    expect(localStorage.getItem(PLACES)).toBe(list)
    await readOn(2600)
    expect(places()[0]!.percent).toBeGreaterThan(0.5)
  })

  it('ends its reading where the storage of the tab is blocked', async () => {
    const old = await load('userA|s1')
    const stopped = old.reading.readingStopped()
    vi.spyOn(sessionStorage, 'getItem').mockImplementation(() => {
      throw new DOMException('Blocked', 'SecurityError')
    })
    endSession()
    await wake()
    expect(old.gate.retired).toBe(true)
    expect(stopped()).toBe(true)
  })
})

describe('a page that does not retire keeps its visits', () => {
  it('with a newer session of the same account', async () => {
    const page = await load('userA|s1')
    await readOn(1300)
    const before = sessionStorage.getItem(VISITS)
    storeSession('userA|s2')
    await wake()
    expect(page.gate.retired).toBe(false)
    expect(page.gate.setAuth).toHaveBeenCalled()
    expect(sessionStorage.getItem(VISITS)).toBe(before)

    await readOn(1500)
    await loadAgain(page, 'userA|s2')
    expect(Math.round(y)).toBe(1500)
  })

  it('with nobody signed in, whoever comes and goes in other tabs', async () => {
    const page = await load(null)
    await readOn(1300)
    const before = sessionStorage.getItem(VISITS)
    storeSession('userB|s2')
    await wake()
    endSession()
    await wake()
    expect(page.gate.retired).toBe(false)
    expect(sessionStorage.getItem(VISITS)).toBe(before)

    await loadAgain(page, null)
    expect(Math.round(y)).toBe(1300)
  })
})

describe('a tab that refuses to be read', () => {
  it('keeps its list as a page notes a new visit, which stays on its entry', async () => {
    const page = await load(null)
    await readOn(1300)
    const [first] = rows()
    const before = sessionStorage.getItem(VISITS)
    history.pushState({ __NA: true }, '', '/kim/door')

    denied = 'read'
    page.visits.noteVisit({ put: 700 })
    denied = null
    expect(sessionStorage.getItem(VISITS)).toBe(before)
    expect(page.visits.visit()?.put).toBe(700)

    page.visits.noteVisit({ put: 800 })
    expect(rows()).toHaveLength(2)
    expect(rows()[1]).toEqual(first)
  })

  it('keeps its list as a page drops the visits from before a clear', async () => {
    const page = await load(null)
    await readOn(1300)
    const before = sessionStorage.getItem(VISITS)
    denied = 'read'
    page.visits.pruneVisits()
    denied = null
    expect(sessionStorage.getItem(VISITS)).toBe(before)
  })
})

describe('the memory of a page', () => {
  it('ends with the list of the tab, and not before', async () => {
    const page = await load(null)
    await readOn(1300)
    expect(known(page)).toHaveLength(1)

    denied = 'remove'
    page.reading.clearVisits()
    denied = null
    expect(rows()).toHaveLength(1)
    expect(known(page)).toHaveLength(1)

    page.reading.clearVisits()
    expect(rows()).toEqual([])
    expect(known(page)).toEqual([])
  })

  it('keeps nothing from before a clear in another tab', async () => {
    const page = await load(null)
    await readOn(1300)
    expect(known(page)).toHaveLength(1)
    await signOutElsewhere([])
    page.visits.pruneVisits()
    expect(rows()).toEqual([])
    expect(known(page)).toEqual([])
  })
})

describe('a visit that the tab keeps no more', () => {
  it('goes back to the place of the article, and keeps it until the reader moves', async () => {
    const page = await load(null)
    await readOn(1300)
    await close(page)
    const entry = history.state
    visitMore(page)

    history.replaceState(entry, '', '/kim/lamp')
    const list = localStorage.getItem(PLACES)
    await load(null, 'back_forward')
    expect(Math.round(y)).toBe(1300)
    await browserScroll(2600)
    expect(localStorage.getItem(PLACES)).toBe(list)
    await readOn(2600)
    expect(places()[0]!.percent).toBeGreaterThan(0.5)
  })

  it('leaves a newer place of the same reader until they move', async () => {
    const page = await load('userA|s1')
    await readOn(1300)
    await close(page)
    const entry = history.state
    visitMore(page)
    // They read the article again in another tab.
    await readElsewhere('lamp', 420)
    const list = localStorage.getItem(PLACES)

    history.replaceState(entry, '', '/kim/lamp')
    await load('userA|s1', 'back_forward')
    expect(Math.round(y)).toBe(420)
    await browserScroll(1300)
    expect(localStorage.getItem(PLACES)).toBe(list)
    await readOn(2600)
    expect(places()[0]!.percent).toBeGreaterThan(0.5)
  })

  it('leaves the place of the next reader after a sign-out that wrote its mark', async () => {
    const page = await load('userA|s1')
    await readOn(1300)
    await close(page)
    const entry = history.state
    visitMore(page)
    await signOutElsewhere([])
    storeSession('userB|s2')
    await readElsewhere('lamp', 420)
    const list = localStorage.getItem(PLACES)

    history.replaceState(entry, '', '/kim/lamp')
    const next = await load('userB|s2', 'back_forward')
    expect(next.reading.readingGeneration()).toBe(1)
    expect(Math.round(y)).toBe(420)
    await browserScroll(1300)
    expect(localStorage.getItem(PLACES)).toBe(list)
    await readOn(2600)
    expect(places()[0]!.percent).toBeGreaterThan(0.5)
  })

  it('is still the visit of the page that is on it', async () => {
    const page = await load(null)
    await readOn(1300)
    const before = page.visits.visit()
    sessionStorage.removeItem(VISITS)
    expect(page.visits.visit()).toBe(before)
    expect(before?.place).toBeDefined()
  })
})

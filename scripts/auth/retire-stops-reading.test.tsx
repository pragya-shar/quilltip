// @vitest-environment happy-dom
// An old article page stops its own reading in memory as it retires or wakes
// after its account has ended (`lib/auth/accountMove.ts` + `stopReadingHere` /
// `stopReadingWhen` in `hooks/read/clearReading.ts`), even when a full store
// blocked the sign-out mark during crossing sign-ins or a suspended tab wakes
// with its save timer or `pagehide` before `storage`/`visibilitychange`.
// Mounts the real `ConvexAuthProvider`, `AuthSessionProvider`, `SignOutWatch`,
// and `LineEngine` (`useReadingPosition`) on synthetic storage.
import { act, createElement, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { ConvexReactClient } from 'convex/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GatedConvexClient } from '@/components/providers/AuthSessionProvider'
import type { useSignIn as UseSignIn } from '@/hooks/auth/useSignIn'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('next/navigation', () => ({
  usePathname: () => location.pathname,
}))

vi.mock('@/hooks/read/useResumedIntent', () => ({
  useResumedIntent: () => null,
  useResumedIntentWithAccount: () => null,
}))

const ADDRESS = 'https://local.convex.cloud'
const NS = ADDRESS.replace(/[^a-zA-Z0-9]/g, '')
const JWT_KEY = `__convexAuthJWT_${NS}`
const REFRESH_KEY = `__convexAuthRefreshToken_${NS}`
const HEIGHT = 4000

const origStorage = globalThis.Storage
const origLocalStorage = globalThis.localStorage
const origSessionStorage = globalThis.sessionStorage
const origLocks = Object.getOwnPropertyDescriptor(navigator, 'locks')
const origAddWindow = window.addEventListener.bind(window)
const origAddDocument = document.addEventListener.bind(document)

type ReadingPlaceMod = typeof import('@/hooks/read/readingPlace')
type ClearReadingMod = typeof import('@/hooks/read/clearReading')
type ProgressMod = typeof import('@/lib/articles/readingProgress')

let readingPlace: ReadingPlaceMod
let clearReading: ClearReadingMod
let progressMod: ProgressMod

function fakeLocks() {
  const queues = new Map<string, Promise<unknown>>()
  return {
    request<T>(
      name: string,
      optsOrCb: unknown,
      maybeCb?: () => Promise<T> | T
    ): Promise<T> {
      const cb = (typeof optsOrCb === 'function' ? optsOrCb : maybeCb) as () =>
        | Promise<T>
        | T
      const prev = queues.get(name) ?? Promise.resolve()
      const next = prev.then(() => cb())
      queues.set(
        name,
        next.catch(() => {})
      )
      return next
    },
  }
}

let limit = Infinity
let throwGetForKey: string | null = null
const storageData = new WeakMap<object, Map<string, string>>()

/** Counts stored characters from the stand-in's own raw backing map so a
 * throwing `getItem` on one key hits only the page's read, never quota checks. */
function usedOf(store: object): number {
  const own = storageData.get(store)
  if (!own) return 0
  let sum = 0
  for (const [k, v] of own) sum += k.length + v.length
  return sum
}

/** Prototype-backed Storage class with a configurable character quota and
 * optional read-throw hook (simulates real browser Storage.prototype). */
function freshStorageClass() {
  class FakeStorage {
    constructor() {
      storageData.set(this, new Map())
    }
    get length() {
      return storageData.get(this)!.size
    }
    key(n: number) {
      return [...storageData.get(this)!.keys()][n] ?? null
    }
    getItem(k: string) {
      const key = String(k)
      if ((this as unknown) === localStorage && throwGetForKey === key)
        throw new DOMException('Blocked', 'SecurityError')
      return storageData.get(this)!.get(key) ?? null
    }
    setItem(k: string, v: string) {
      const key = String(k)
      const val = String(v)
      const own = storageData.get(this)!
      const old = own.get(key)
      const before = old === undefined ? 0 : key.length + old.length
      const after = key.length + val.length
      if (
        (this as unknown) === localStorage &&
        after > before &&
        usedOf(localStorage) - before + after > limit
      )
        throw new DOMException('Full', 'QuotaExceededError')
      own.set(key, val)
    }
    removeItem(k: string) {
      storageData.get(this)!.delete(String(k))
    }
    clear() {
      storageData.get(this)!.clear()
    }
  }
  return FakeStorage
}

function defineStorageGlobals(
  storageCtor: unknown,
  lasting: unknown,
  tab: unknown
) {
  for (const [name, value] of [
    ['Storage', storageCtor],
    ['localStorage', lasting],
    ['sessionStorage', tab],
  ] as const) {
    Object.defineProperty(globalThis, name, {
      configurable: true,
      writable: true,
      value,
    })
    if ((window as unknown) !== globalThis) {
      Object.defineProperty(window, name, {
        configurable: true,
        writable: true,
        value,
      })
    }
  }
}

const jwt = (sub: string, extra?: Record<string, unknown>) =>
  `h.${Buffer.from(JSON.stringify({ sub, ...extra })).toString('base64url')}.s`

const tokens = (user: string, session: string) => ({
  tokens: { token: jwt(`${user}|${session}`), refreshToken: `r1|${session}` },
})

class FakeSocket {
  static CONNECTING = 0
  static OPEN = 1
  static CLOSING = 2
  static CLOSED = 3
  readyState = 0
  onopen?: () => void
  onclose?: (event: { code: number; reason: string }) => void
  constructor() {
    setTimeout(() => {
      if (this.readyState === 0) {
        this.readyState = 1
        this.onopen?.()
      }
    }, 0)
  }
  send() {}
  close() {
    this.readyState = 3
    setTimeout(() => this.onclose?.({ code: 1000, reason: '' }), 0)
  }
  addEventListener() {}
  removeEventListener() {}
}

let rawSet: (k: string, v: string) => void
let rawRemove: (k: string) => void
let addedWindow: [
  string,
  EventListenerOrEventListenerObject,
  boolean | AddEventListenerOptions | undefined,
][] = []
let addedDocument: [
  string,
  EventListenerOrEventListenerObject,
  boolean | AddEventListenerOptions | undefined,
][] = []
let roots: Root[] = []
let clients: GatedConvexClient[] = []
let reloads = 0
let onReload: (() => void) | null = null
let nextAction: Array<() => Promise<unknown>> = []
let y = 0

function clearCookies() {
  for (const name of [clearReading.OPENED_COOKIE, clearReading.FINISHED_COOKIE])
    document.cookie = `${name}=; Path=/; Max-Age=0; SameSite=Lax`
}

function storeRawSession(sub: string, extra?: Record<string, unknown>) {
  rawSet.call(localStorage, JWT_KEY, jwt(sub, extra))
  rawSet.call(localStorage, REFRESH_KEY, `r1|${sub.split('|')[1]}`)
}

function clearRawSession() {
  rawRemove.call(localStorage, JWT_KEY)
  rawRemove.call(localStorage, REFRESH_KEY)
}

function full(room = 0) {
  limit = usedOf(localStorage) + room
}

function seedNextReaderPlace(articleId: string, title: string, path: string) {
  readingPlace.markOpened(articleId)
  readingPlace.savePlace({
    articleId,
    href: path,
    title,
    sentence: `${title} sentence.`,
    percent: 1,
    updatedAt: Date.now(),
    finished: true,
  })
  progressMod.saveReadingProgress({ id: articleId, ratio: 0.5, offset: 0.25 })
}

const placed = () => readingPlace.readPlaces().map((p) => p.articleId)
const progressed = () => progressMod.readReadingProgress().map((p) => p.id)
const opened = () =>
  readingPlace.cookieIds(document.cookie, clearReading.OPENED_COOKIE)
const finished = () =>
  readingPlace.cookieIds(document.cookie, clearReading.FINISHED_COOKIE)

beforeEach(async () => {
  vi.resetModules()
  vi.stubEnv('NEXT_PUBLIC_CONVEX_URL', ADDRESS)
  limit = Infinity
  throwGetForKey = null
  const Fresh = freshStorageClass()
  rawSet = Fresh.prototype.setItem
  rawRemove = Fresh.prototype.removeItem
  defineStorageGlobals(Fresh, new Fresh(), new Fresh())
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: fakeLocks(),
  })
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  )
  ;[readingPlace, clearReading, progressMod] = await Promise.all([
    import('@/hooks/read/readingPlace'),
    import('@/hooks/read/clearReading'),
    import('@/lib/articles/readingProgress'),
  ])
  clearCookies()
  clearReading.clearVisits()
  clearReading.clearReturnTop()
  clearReading.stopReadingWhen?.(null)
  y = 0
  Object.defineProperty(window, 'scrollY', { configurable: true, get: () => y })
  window.scrollTo = (() => {}) as typeof window.scrollTo
  window.scrollBy = (() => {}) as typeof window.scrollBy
  history.replaceState({ __NA: true }, '', '/kim/lamp')
  roots = []
  clients = []
  reloads = 0
  onReload = null
  nextAction = []
  vi.spyOn(window.location, 'reload').mockImplementation(() => {
    reloads += 1
    onReload?.()
  })
  vi.spyOn(window.location, 'replace').mockImplementation(() => {})
  vi.spyOn(window.location, 'assign').mockImplementation(() => {})
  vi.spyOn(globalThis, 'fetch').mockImplementation((async (
    input: RequestInfo | URL
  ) => {
    const url = String(input)
    if (url === `${ADDRESS}/api/action`) {
      return new Response(JSON.stringify({ status: 'success', value: null }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }
    throw new Error(`Unexpected fetch in retire-stops-reading test: ${url}`)
  }) as typeof fetch)
  vi.spyOn(window, 'addEventListener').mockImplementation(
    (type: string, listener: EventListenerOrEventListenerObject, options?) => {
      addedWindow.push([type, listener, options])
      origAddWindow(type, listener, options)
    }
  )
  vi.spyOn(document, 'addEventListener').mockImplementation(
    (type: string, listener: EventListenerOrEventListenerObject, options?) => {
      addedDocument.push([type, listener, options])
      origAddDocument(type, listener, options)
    }
  )
  vi.spyOn(ConvexReactClient.prototype, 'action').mockImplementation((() => {
    const fn = nextAction.shift()
    if (!fn) throw new Error('Unexpected action in retire-stops-reading test')
    return fn()
  }) as unknown as ConvexReactClient['action'])
}, 20_000)

afterEach(async () => {
  try {
    limit = Infinity
    throwGetForKey = null
    clearReading?.stopReadingWhen?.(null)
    for (const gate of clients) gate.retired = true
    for (const root of roots) await act(async () => root.unmount())
    roots = []
    const closing = Promise.all(
      clients.map((gate) => gate.close().catch(() => {}))
    )
    if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(50)
    await closing
    clients = []
    clearCookies()
    clearReading?.clearVisits?.()
    clearReading?.clearReturnTop?.()
    document.body.innerHTML = ''
  } finally {
    vi.useRealTimers()
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    if (origLocks) Object.defineProperty(navigator, 'locks', origLocks)
    else Reflect.deleteProperty(navigator, 'locks')
    defineStorageGlobals(origStorage, origLocalStorage, origSessionStorage)
    for (const [type, listener, options] of addedWindow)
      window.removeEventListener(type, listener, options)
    addedWindow = []
    for (const [type, listener, options] of addedDocument)
      document.removeEventListener(type, listener, options)
    addedDocument = []
  }
})

/** Mounts a real article page with `ConvexAuthProvider`, `AuthSessionProvider`,
 * `SignOutWatch`, and `LineEngine` (`useReadingPosition`). */
async function mountArticlePage(
  initialSub: string | null,
  options: { id?: string; title?: string } = {}
) {
  const id = options.id ?? 'lamp'
  const title = options.title ?? 'The lamp'
  const path = `/kim/${id}`
  y = 0
  history.replaceState({ __NA: true }, '', path)
  if (initialSub) storeRawSession(initialSub)

  const { READ_BODY_ID } = await import('@/components/read/readIds')
  document.body.innerHTML = `<div id="${READ_BODY_ID}"><p>She lit the lamp. It was late.</p></div><div id="host"></div>`
  document.getElementById(READ_BODY_ID)!.getBoundingClientRect = () =>
    ({ top: -y, bottom: HEIGHT - y, height: HEIGHT, left: 0 }) as DOMRect

  const { AuthSessionProvider, GatedConvexClient: Client } =
    await import('@/components/providers/AuthSessionProvider')
  const { ConvexAuthProvider } = await import('@convex-dev/auth/react')
  const { SignOutWatch } = await import('@/shell/SignOutWatch')
  const { LineEngine } = await import('@/components/read/LineEngine')
  const { useSignIn } = await import('@/hooks/auth/useSignIn')

  const gate = new Client(ADDRESS, {
    webSocketConstructor: FakeSocket as unknown as typeof WebSocket,
    unsavedChangesWarning: false,
  })
  clients.push(gate)

  const seen: {
    signIn: ReturnType<typeof UseSignIn> | null
    navigate: ((nextId: string, nextTitle: string) => void) | null
  } = { signIn: null, navigate: null }
  function ArticleWithSignIn({
    article,
  }: {
    article: { id: string; href: string; title: string }
  }) {
    seen.signIn = useSignIn()
    return createElement(LineEngine, {
      article: article as never,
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
  }
  function App() {
    const [client, setClient] = useState<GatedConvexClient>(gate)
    const [article, setArticle] = useState({ id, href: path, title })
    seen.navigate = (nextId, nextTitle) => {
      const nextPath = `/kim/${nextId}`
      y = 0
      history.replaceState({ __NA: true }, '', nextPath)
      setArticle({ id: nextId, href: nextPath, title: nextTitle })
    }
    client.swap = (fresh) => {
      clients.push(fresh)
      setClient(fresh)
    }
    return createElement(ConvexAuthProvider, {
      client,
      storage: localStorage,
      children: createElement(AuthSessionProvider, {
        client,
        children: [
          createElement(ArticleWithSignIn, { key: 'article', article }),
          createElement(SignOutWatch, { key: 'watch' }),
        ],
      }),
    })
  }

  const root = createRoot(document.getElementById('host')!)
  roots.push(root)
  await act(async () => root.render(createElement(App)))

  if (initialSub) {
    await vi.waitFor(() => expect(gate.handed).toBe(jwt(initialSub)), {
      timeout: 5_000,
    })
  } else {
    await vi.waitFor(() => expect(seen.signIn).not.toBeNull(), {
      timeout: 5_000,
    })
  }
  // Allow LineEngine's initial visit/layout settle before switching timers.
  await new Promise((done) => setTimeout(done, 80))
  return { gate, root, seen }
}

/** Another tab with its own module instance and isolated `sessionStorage` visits:
 * runs the real `signOutEverywhere` press under a full store while Account B
 * signs in before the older sign-out settles (crossing sign-ins). */
async function otherTabCrossingSignOut(sub = 'userA|sA1') {
  const visits = sessionStorage.getItem(clearReading.VISITS_KEY)
  const keptBefore = clearReading.kept.visit
  vi.resetModules()
  const session = await import('@/shell/signOut/session')
  let answer!: () => void
  const server = new Promise<void>((done) => (answer = done))
  const ended = session.signOutEverywhere(
    async () => {
      await server
      if (localStorage.getItem(JWT_KEY) !== jwt(sub)) return
      clearRawSession()
    },
    sub.split('|')[0] ?? 'userA',
    localStorage,
    async () => {},
    () => {}
  )
  // Restore Tab 1's tab-local visit snapshot (separate browser tab in reality).
  if (visits !== null) sessionStorage.setItem(clearReading.VISITS_KEY, visits)
  clearReading.kept.visit = keptBefore
  return { answer, ended }
}

/** Another tab calling `clearBrowserReadingAtSignOut` directly with isolated visits. */
async function otherTabClear(continuing = false) {
  const visits = sessionStorage.getItem(clearReading.VISITS_KEY)
  const keptBefore = clearReading.kept.visit
  vi.resetModules()
  const clearAtPress = await import('@/shell/signOut/clearAtPress')
  try {
    clearAtPress.clearBrowserReadingAtSignOut(localStorage, { continuing })
  } finally {
    if (visits !== null) sessionStorage.setItem(clearReading.VISITS_KEY, visits)
    clearReading.kept.visit = keptBefore
  }
}

async function scrollToY(to: number) {
  await act(async () => {
    window.dispatchEvent(new Event('wheel'))
    y = to
    window.dispatchEvent(new Event('scroll'))
  })
}

async function fireLateSave() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(200)
  })
}

async function firePageHide() {
  await act(async () => {
    window.dispatchEvent(new Event('pagehide'))
  })
}

describe('retiring or suspended old article tab stops its reading in memory (accountMove.ts)', () => {
  it('crossing sign-ins with a full store (unmoved old tab): real signOutEverywhere + Account B sign-in, old tab retires on storage and pagehide during reload preserves Account B’s history', async () => {
    const tab = await mountArticlePage('userA|sA1')
    // Tab 1 has NOT moved yet (no reading-position:v2 key exists).
    expect(localStorage.getItem(clearReading.READING_PLACE_KEY)).toBeNull()

    // Store is full: Tab 2 presses Sign out (both marks fail at quota).
    full(0)
    const signOut = await otherTabCrossingSignOut('userA|sA1')
    expect(clearReading.readingGeneration()).toBe(0)

    // Before Tab 2's sign-out finishes, room returns, Account B signs in, and
    // Account B saves Door. Tab 2's sign-out finishes without running its last
    // mark retry because Account B's token is now stored.
    limit = Infinity
    storeRawSession('userB|sB1')
    clearCookies()
    seedNextReaderPlace('door', 'The door', '/kim/door')
    signOut.answer()
    expect(await signOut.ended).toBe('confirmed')
    expect(clearReading.readingGeneration()).toBe(0)
    expect(placed()).toEqual(['door'])

    // Now switch to fake timers, scroll Tab 1, and deliver the storage event:
    // retire() reloads Tab 1 (firing pagehide). Lamp must never be written.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await scrollToY(1200)
    onReload = () => {
      window.dispatchEvent(new Event('pagehide'))
    }
    await act(async () => {
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: JWT_KEY,
          oldValue: jwt('userA|sA1'),
          newValue: jwt('userB|sB1'),
          storageArea: localStorage,
        })
      )
    })

    expect(tab.gate.retired).toBe(true)
    expect(reloads).toBe(1)
    expect(placed()).toEqual(['door'])
    expect(progressed()).toEqual(['door'])
    expect(opened()).toEqual(['door'])
    expect(finished()).toEqual(['door'])
  })

  it('crossing sign-ins with a full store (armed pending save): retiring without reload stops late saveTimer and further scrolling without clearing the next reader’s history', async () => {
    const tab = await mountArticlePage('userA|sA1')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

    await scrollToY(1200)
    localStorage.removeItem(clearReading.READING_PLACE_KEY)
    full(0)
    await otherTabClear(true)
    expect(clearReading.readingGeneration()).toBe(0)

    limit = Infinity
    storeRawSession('userB|sB1')
    clearCookies()
    seedNextReaderPlace('door', 'The door', '/kim/door')

    await act(async () => {
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: JWT_KEY,
          oldValue: jwt('userA|sA1'),
          newValue: jwt('userB|sB1'),
          storageArea: localStorage,
        })
      )
    })
    expect(tab.gate.retired).toBe(true)

    // Even if the page stays open after retire(), the armed timer and a new
    // scroll must never write Lamp into Account B's reading list.
    await fireLateSave()
    await scrollToY(2400)
    await fireLateSave()
    await firePageHide()

    expect(placed()).toEqual(['door'])
    expect(progressed()).toEqual(['door'])
    expect(opened()).toEqual(['door'])
    expect(finished()).toEqual(['door'])
  })

  it('suspended old tab waking with late saveTimer BEFORE storage or visibilitychange stops in memory and preserves the next reader’s history', async () => {
    await mountArticlePage('userA|sA1')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

    await scrollToY(1200)
    localStorage.removeItem(clearReading.READING_PLACE_KEY)
    full(0)
    await otherTabClear(false)
    expect(clearReading.readingGeneration()).toBe(0)

    // Tab 2 signs in as Account B and saves Door; NO storage or visibility
    // event reaches the suspended old tab yet.
    limit = Infinity
    storeRawSession('userB|sB1')
    clearCookies()
    seedNextReaderPlace('door', 'The door', '/kim/door')

    await fireLateSave()
    await scrollToY(2200)
    await fireLateSave()

    expect(placed()).toEqual(['door'])
    expect(progressed()).toEqual(['door'])
    expect(opened()).toEqual(['door'])
    expect(finished()).toEqual(['door'])
  })

  it('suspended old tab closing directly on pagehide BEFORE storage or visibilitychange stops in memory and preserves the next reader’s history', async () => {
    await mountArticlePage('userA|sA1')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

    await scrollToY(1200)
    localStorage.removeItem(clearReading.READING_PLACE_KEY)
    full(0)
    await otherTabClear(false)
    expect(clearReading.readingGeneration()).toBe(0)

    limit = Infinity
    storeRawSession('userB|sB1')
    clearCookies()
    seedNextReaderPlace('door', 'The door', '/kim/door')

    // Suspended tab unloads directly via pagehide before any storage event.
    await firePageHide()

    expect(placed()).toEqual(['door'])
    expect(progressed()).toEqual(['door'])
    expect(opened()).toEqual(['door'])
    expect(finished()).toEqual(['door'])
  })

  it('suspended old tab waking after full-store sign-out (empty storage, no mark) stops in memory without clearing a guest’s newer reading', async () => {
    await mountArticlePage('userA|sA1')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

    await scrollToY(1200)
    localStorage.removeItem(clearReading.READING_PLACE_KEY)
    full(0)
    await otherTabClear(false)
    clearRawSession()
    expect(clearReading.readingGeneration()).toBe(0)

    // Space returns and a guest saves Guest Book before the old tab wakes.
    limit = Infinity
    clearCookies()
    seedNextReaderPlace('guest-book', 'Guest Book', '/kim/guest-book')

    await fireLateSave()
    await firePageHide()

    expect(placed()).toEqual(['guest-book'])
    expect(progressed()).toEqual(['guest-book'])
    expect(opened()).toEqual(['guest-book'])
    expect(finished()).toEqual(['guest-book'])
  })

  it('suspended old tab waking on pageshow (persisted) retires and stops pending saves without clearing the next reader’s history', async () => {
    const tab = await mountArticlePage('userA|sA1')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

    await scrollToY(1200)
    localStorage.removeItem(clearReading.READING_PLACE_KEY)
    full(0)
    await otherTabClear(false)
    expect(clearReading.readingGeneration()).toBe(0)

    limit = Infinity
    storeRawSession('userB|sB1')
    clearCookies()
    seedNextReaderPlace('door', 'The door', '/kim/door')

    await act(async () => {
      window.dispatchEvent(
        Object.assign(new Event('pageshow'), { persisted: true })
      )
    })
    expect(tab.gate.retired).toBe(true)

    await fireLateSave()
    await firePageHide()

    expect(placed()).toEqual(['door'])
    expect(progressed()).toEqual(['door'])
    expect(opened()).toEqual(['door'])
    expect(finished()).toEqual(['door'])
  })

  it('fresh reading for the next person saves normally after the old tab retired', async () => {
    const oldTab = await mountArticlePage('userA|sA1', { id: 'lamp' })
    storeRawSession('userB|sB1')
    await act(async () => {
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: JWT_KEY,
          oldValue: jwt('userA|sA1'),
          newValue: jwt('userB|sB1'),
          storageArea: localStorage,
        })
      )
    })
    expect(oldTab.gate.retired).toBe(true)
    await act(async () => oldTab.root.unmount())
    roots = []
    await Promise.all(clients.map((gate) => gate.close().catch(() => {})))
    clients = []
    for (const [type, listener, options] of addedWindow)
      window.removeEventListener(type, listener, options)
    addedWindow = []
    for (const [type, listener, options] of addedDocument)
      document.removeEventListener(type, listener, options)
    addedDocument = []

    // Next person opens a full new page load (fresh window/Storage.prototype,
    // fresh sessionStorage, and fresh module heap sharing the browser's
    // localStorage data, as in a real reload or new tab).
    const browserEntries = [...(storageData.get(localStorage)?.entries() ?? [])]
    const NextStorage = freshStorageClass()
    const nextLocal = new NextStorage()
    const nextSession = new NextStorage()
    for (const [k, v] of browserEntries) storageData.get(nextLocal)!.set(k, v)
    rawSet = NextStorage.prototype.setItem
    rawRemove = NextStorage.prototype.removeItem
    defineStorageGlobals(NextStorage, nextLocal, nextSession)
    vi.resetModules()
    ;[readingPlace, clearReading, progressMod] = await Promise.all([
      import('@/hooks/read/readingPlace'),
      import('@/hooks/read/clearReading'),
      import('@/lib/articles/readingProgress'),
    ])
    clearCookies()
    await mountArticlePage('userB|sB1', { id: 'door', title: 'The door' })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

    await scrollToY(1400)
    await fireLateSave()

    expect(placed()).toEqual(['door'])
    expect(progressed()).toEqual(['door'])
    expect(opened()).toEqual(['door'])
  })

  it('normal guest use (unbound page with SignOutWatch) never counts as over and keeps saving across timer and pagehide', async () => {
    await mountArticlePage(null, { id: 'lamp' })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

    await scrollToY(1200)
    await fireLateSave()
    expect(placed()).toEqual(['lamp'])
    expect(progressed()).toEqual(['lamp'])
    expect(opened()).toEqual(['lamp'])

    await scrollToY(2600)
    await firePageHide()
    expect(placed()).toEqual(['lamp'])
    expect(readingPlace.readPlaces()[0]!.percent).toBeGreaterThan(0.5)
  })

  it('page that starts as a guest and signs in on the article keeps saving before and after sign-in', async () => {
    const tab = await mountArticlePage(null, { id: 'lamp' })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

    await scrollToY(1000)
    await fireLateSave()
    expect(placed()).toEqual(['lamp'])

    // Sign in on the same article without reloading.
    vi.useRealTimers()
    nextAction.push(async () => tokens('userA', 'sA1'))
    await act(async () => {
      await tab.seen.signIn!('password', {
        email: 'reader@example.test',
        password: 'passphrase-123',
        flow: 'signIn',
      })
    })
    await vi.waitFor(() => expect(tab.gate.bound).toBe('userA'), {
      timeout: 5_000,
    })

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await scrollToY(2600)
    await fireLateSave()

    expect(tab.gate.retired).toBeUndefined()
    expect(placed()).toEqual(['lamp'])
    expect(readingPlace.readPlaces()[0]!.percent).toBeGreaterThan(0.5)
  })

  it('same-account token renewal and newer same-account session never count as over and keep saving', async () => {
    await mountArticlePage('userA|sA1', { id: 'lamp' })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

    // Renewed JWT of the same session (different raw token string, same account).
    storeRawSession('userA|sA1', { iat: 2_000_000_000 })
    await scrollToY(1200)
    await fireLateSave()
    expect(placed()).toEqual(['lamp'])

    // Newer session of the same account in storage.
    storeRawSession('userA|sA2', { iat: 2_000_000_100 })
    await scrollToY(2600)
    await firePageHide()
    expect(placed()).toEqual(['lamp'])
    expect(readingPlace.readPlaces()[0]!.percent).toBeGreaterThan(0.5)
  })

  it('temporarily unreadable storage during a reading save is not "over" and saving resumes once storage is readable again', async () => {
    await mountArticlePage('userA|sA1', { id: 'lamp' })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

    // Reading the auth token throws during the first scroll/save check:
    // "no answer" must NOT mark this page's reading turn as over.
    throwGetForKey = JWT_KEY
    await scrollToY(1200)
    await fireLateSave()
    expect(placed()).toEqual(['lamp'])

    // Storage is readable again with the same account: later saves still work.
    throwGetForKey = null
    await scrollToY(2800)
    await fireLateSave()
    expect(placed()).toEqual(['lamp'])
    expect(readingPlace.readPlaces()[0]!.percent).toBeGreaterThan(0.5)
  })

  it('fast raw-token comparison avoids decoding the JWT on normal scrolling while the token is unchanged', async () => {
    await mountArticlePage('userA|sA1', { id: 'lamp' })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

    const atobSpy = vi.spyOn(globalThis, 'atob')
    await scrollToY(1200)
    await fireLateSave()
    await scrollToY(2400)
    await firePageHide()

    expect(placed()).toEqual(['lamp'])
    expect(atobSpy).not.toHaveBeenCalled()
  })

  it('page that stayed after the first yes and took a new session re-arms stopReadingWhen so a later account change stops an article opened after it', async () => {
    const tab = await mountArticlePage('userA|sA1', { id: 'lamp' })
    const move = await import('@/lib/auth/accountMove')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

    // 1. First "yes": Tab 2 signs out userA with a full store (no mark), and
    // suspended Tab 1 wakes its timer, consuming the first check (`over = null`).
    await scrollToY(1200)
    localStorage.removeItem(clearReading.READING_PLACE_KEY)
    full(0)
    await otherTabClear(false)
    clearRawSession()
    limit = Infinity
    await fireLateSave()
    expect(placed()).toEqual([])

    // 2. Before Tab 1 retires, Tab 2 signs back in as the SAME account (sA2),
    // so Tab 1 stays and adopts sA2 — which must re-arm stopReadingWhen.
    storeRawSession('userA|sA2')
    await act(async () => {
      move.reconcile(tab.gate, true)
      await move.checked(
        tab.gate,
        [async () => localStorage.getItem(JWT_KEY)],
        { forceRefreshToken: false }
      )
    })
    expect(tab.gate.retired).toBeUndefined()
    expect(tab.gate.handed).toBe(jwt('userA|sA2'))

    // 3. Reader opens a new article in the same page and saves under sA2.
    await act(async () => {
      tab.seen.navigate!('door', 'The door')
      await vi.advanceTimersByTimeAsync(60)
    })
    await scrollToY(1200)
    await fireLateSave()
    expect(placed()).toEqual(['door'])

    // 4. Now Account B replaces userA|sA2 with a full store (no mark) and saves
    // Book; suspended Tab 1 wakes before storage/visibilitychange and must stop.
    await scrollToY(2200)
    localStorage.removeItem(clearReading.READING_PLACE_KEY)
    full(0)
    await otherTabClear(false)
    limit = Infinity
    storeRawSession('userB|sB1')
    clearCookies()
    seedNextReaderPlace('book', 'The book', '/kim/book')

    await fireLateSave()
    await firePageHide()

    expect(placed()).toEqual(['book'])
    expect(progressed()).toEqual(['book'])
    expect(opened()).toEqual(['book'])
    expect(finished()).toEqual(['book'])
  })
})

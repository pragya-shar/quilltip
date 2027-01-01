// @vitest-environment happy-dom
// Browser-wide reading places and cookies on non-press session ends:
// - Normal refresh (`lib/auth/accountMove.ts`): a bound session genuinely
//   ended on the server and cleared by normal refresh (`fromEnded === false`)
//   clears browser-wide reading places and both cookies synchronously before
//   reload, without touching guests, transient failures, different or newer
//   accounts, or reading written after another tab already ended the session.
// - Password reset (`hooks/auth/usePasswordReset.ts`): a password reset that
//   actually ends its own session (including without `SIGNED_IN_MARKER`)
//   clears browser-wide reading places and both cookies synchronously before
//   `signOut()` settles, without touching failed resets, transient failures,
//   code requests, a reset that began signed out, or a different or newer
//   account's data under cross-tab races.
import { act, createElement, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { ConvexReactClient } from 'convex/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GatedConvexClient } from '@/components/providers/AuthSessionProvider'
import type { useSignIn as UseSignIn } from '@/hooks/auth/useSignIn'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const ADDRESS = 'https://local.convex.cloud'
const NS = ADDRESS.replace(/[^a-zA-Z0-9]/g, '')
const JWT_KEY = `__convexAuthJWT_${NS}`
const REFRESH_KEY = `__convexAuthRefreshToken_${NS}`
const STALE_ADDRESS = 'https://stale-deployment.convex.cloud'
const STALE_NS = STALE_ADDRESS.replace(/[^a-zA-Z0-9]/g, '')
const STALE_JWT_KEY = `__convexAuthJWT_${STALE_NS}`
const STALE_REFRESH_KEY = `__convexAuthRefreshToken_${STALE_NS}`
const RETURN_KEY = 'quilltip:return-line'

const origStorage = globalThis.Storage
const origLocalStorage = globalThis.localStorage
const origSessionStorage = globalThis.sessionStorage
const origLocks = Object.getOwnPropertyDescriptor(navigator, 'locks')

type ReadingPlaceMod = typeof import('@/hooks/read/readingPlace')
type ClearReadingMod = typeof import('@/hooks/read/clearReading')
type VisitMod = typeof import('@/hooks/read/visit')
type ProgressMod = typeof import('@/lib/articles/readingProgress')
type PrePaintMod = typeof import('@/shell/prePaint')
type StateMod = typeof import('@/shell/signOut/state')

let readingPlace: ReadingPlaceMod
let clearReading: ClearReadingMod
let visitMod: VisitMod
let progressMod: ProgressMod
let prePaint: PrePaintMod
let stateMod: StateMod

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

/** How many characters `localStorage` takes, as browsers have a limit too. */
let limit = Infinity
function used() {
  let sum = 0
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i)!
    sum += key.length + localStorage.getItem(key)!.length
  }
  return sum
}

/** Prototype-backed Storage class (like real browsers; ensures
 * Storage.prototype guards intercept localStorage.setItem / removeItem). */
function freshStorageClass() {
  const data = new WeakMap<object, Map<string, string>>()
  class FakeStorage {
    constructor() {
      data.set(this, new Map())
    }
    get length() {
      return data.get(this)!.size
    }
    key(n: number) {
      return [...data.get(this)!.keys()][n] ?? null
    }
    getItem(k: string) {
      return data.get(this)!.get(String(k)) ?? null
    }
    setItem(k: string, v: string) {
      const own = data.get(this)!
      const old = own.get(String(k))
      const before = old === undefined ? 0 : String(k).length + old.length
      const after = String(k).length + String(v).length
      if (
        (this as unknown) === localStorage &&
        after > before &&
        used() - before + after > limit
      )
        throw new DOMException('Full', 'QuotaExceededError')
      own.set(String(k), String(v))
    }
    removeItem(k: string) {
      data.get(this)!.delete(String(k))
    }
    clear() {
      data.get(this)!.clear()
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

const jwt = (sub: string) =>
  `h.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.s`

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

function clearCookies() {
  for (const name of [clearReading.OPENED_COOKIE, clearReading.FINISHED_COOKIE])
    document.cookie = `${name}=; Path=/; Max-Age=0; SameSite=Lax`
}

function seedReaderState(
  articleId: string,
  title: string,
  path: string,
  top: number
) {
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
  progressMod.saveReadingProgress({ id: articleId, ratio: 0.45, offset: 0.3 })
  history.replaceState({ __NA: true }, '')
  visitMod.noteVisit({ reader: 'text', place: { ratio: 0.45, offset: 0.3 } })
  sessionStorage.setItem(
    RETURN_KEY,
    JSON.stringify({ path, top, at: Date.now() })
  )
  prePaint.markTipAcceptedHere(localStorage)
  document.documentElement.setAttribute(prePaint.TIP_ACCEPTED_ATTR, '')
}

function snapshotReaderState() {
  return {
    places: readingPlace.readPlaces().map((p) => p.articleId),
    progress: progressMod.readReadingProgress().map((p) => p.id),
    opened: readingPlace.cookieIds(document.cookie, clearReading.OPENED_COOKIE),
    finished: readingPlace.cookieIds(
      document.cookie,
      clearReading.FINISHED_COOKIE
    ),
    placeKey: localStorage.getItem(clearReading.READING_PLACE_KEY),
    progressKey: localStorage.getItem(clearReading.LEGACY_PROGRESS_KEY),
    visitsKey: sessionStorage.getItem(clearReading.VISITS_KEY),
    returnKey: sessionStorage.getItem(RETURN_KEY),
    tipKey: localStorage.getItem(prePaint.TIP_ACCEPTED_KEY),
    tipAttr: document.documentElement.hasAttribute(prePaint.TIP_ACCEPTED_ATTR),
  }
}

const EMPTY_READER_STATE = {
  places: [],
  progress: [],
  opened: [],
  finished: [],
  placeKey: null,
  progressKey: null,
  visitsKey: null,
  returnKey: null,
  tipKey: null,
  tipAttr: false,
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
let loads: string[] = []
let onReload: (() => void) | null = null
let onSwap: (() => void) | null = null
let nextAction: Array<() => Promise<unknown>> = []
let refreshHandler: () => Promise<Response>
let fetchSignOutBearers: string[] = []
/** Called as the server is asked over HTTP to end a session. */
let onSessionEnd: (() => void) | null = null

beforeEach(async () => {
  limit = Infinity
  vi.resetModules()
  vi.stubEnv('NEXT_PUBLIC_CONVEX_URL', ADDRESS)
  const Fresh = freshStorageClass()
  rawSet = Fresh.prototype.setItem
  rawRemove = Fresh.prototype.removeItem
  defineStorageGlobals(Fresh, new Fresh(), new Fresh())
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: fakeLocks(),
  })
  ;[readingPlace, clearReading, visitMod, progressMod, prePaint, stateMod] =
    await Promise.all([
      import('@/hooks/read/readingPlace'),
      import('@/hooks/read/clearReading'),
      import('@/hooks/read/visit'),
      import('@/lib/articles/readingProgress'),
      import('@/shell/prePaint'),
      import('@/shell/signOut/state'),
    ])
  clearCookies()
  clearReading.clearVisits()
  clearReading.clearReturnTop()
  document.documentElement.removeAttribute(prePaint.TIP_ACCEPTED_ATTR)
  roots = []
  clients = []
  loads = []
  onReload = null
  onSwap = null
  nextAction = []
  fetchSignOutBearers = []
  onSessionEnd = null
  window.history.replaceState(null, '', '/waitlist')
  vi.spyOn(window.location, 'reload').mockImplementation(() => {
    loads.push('reload')
    onReload?.()
  })
  vi.spyOn(window.location, 'assign').mockImplementation((to) => {
    loads.push(`assign ${new URL(String(to), location.origin).pathname}`)
  })
  refreshHandler = async () =>
    new Response(
      JSON.stringify({ status: 'success', value: { tokens: null } }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    )
  vi.spyOn(globalThis, 'fetch').mockImplementation((async (
    input: RequestInfo | URL,
    init?: RequestInit
  ) => {
    const url = String(input)
    if (url === `${ADDRESS}/api/action`) {
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {}
      if (body.path === 'auth:signOut') {
        const auth = new Headers(init?.headers).get('Authorization') ?? ''
        fetchSignOutBearers.push(auth.replace(/^Bearer\s+/i, ''))
        onSessionEnd?.()
        return new Response(
          JSON.stringify({ status: 'success', value: null }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      }
      if (body.path === 'auth:signIn') return refreshHandler()
    }
    throw new Error(
      `Unexpected fetch in session-end-reading-clear test: ${url}`
    )
  }) as typeof fetch)
  const addW = window.addEventListener.bind(window)
  vi.spyOn(window, 'addEventListener').mockImplementation(
    (type: string, listener: EventListenerOrEventListenerObject, options?) => {
      addedWindow.push([type, listener, options])
      addW(type, listener, options)
    }
  )
  const addD = document.addEventListener.bind(document)
  vi.spyOn(document, 'addEventListener').mockImplementation(
    (type: string, listener: EventListenerOrEventListenerObject, options?) => {
      addedDocument.push([type, listener, options])
      addD(type, listener, options)
    }
  )
  vi.spyOn(ConvexReactClient.prototype, 'action').mockImplementation((() => {
    const fn = nextAction.shift()
    if (!fn)
      throw new Error('Unexpected action in session-end-reading-clear test')
    return fn()
  }) as unknown as ConvexReactClient['action'])
}, 20_000)

afterEach(async () => {
  for (const gate of clients) gate.retired = true
  for (const root of roots) await act(async () => root.unmount())
  roots = []
  await Promise.all(clients.map((gate) => gate.close().catch(() => {})))
  clients = []
  clearCookies()
  clearReading.clearVisits()
  clearReading.clearReturnTop()
  document.documentElement.removeAttribute(prePaint.TIP_ACCEPTED_ATTR)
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
})

function storeRawSession(sub: string, refreshToken?: string | null) {
  rawSet.call(localStorage, JWT_KEY, jwt(sub))
  if (refreshToken === null) {
    rawRemove.call(localStorage, REFRESH_KEY)
  } else {
    rawSet.call(
      localStorage,
      REFRESH_KEY,
      refreshToken ?? `r1|${sub.split('|')[1]}`
    )
  }
}

function clearRawSession() {
  rawRemove.call(localStorage, JWT_KEY)
  rawRemove.call(localStorage, REFRESH_KEY)
}

const storedPair = () => [
  localStorage.getItem(JWT_KEY),
  localStorage.getItem(REFRESH_KEY),
]

const settle = () => new Promise((done) => setTimeout(done, 25))

async function mountPage(
  initialSub: string | null,
  options: {
    path?: string
    refreshToken?: string | null
    /** With the shell's watch, which clears after a sign-out it has seen. */
    watch?: boolean
  } = {}
) {
  if (options.path) window.history.replaceState(null, '', options.path)
  if (initialSub) storeRawSession(initialSub, options.refreshToken)

  const { GatedConvexClient: Client } =
    await import('@/components/providers/AuthSessionProvider')
  const { ConvexAuthProvider } = await import('@convex-dev/auth/react')
  const { usePasswordReset } = await import('@/hooks/auth/usePasswordReset')
  const { useSignIn } = await import('@/hooks/auth/useSignIn')
  const move = await import('@/lib/auth/accountMove')
  const { SignOutWatch } = await import('@/shell/SignOutWatch')

  const gate = new Client(ADDRESS, {
    webSocketConstructor: FakeSocket as unknown as typeof WebSocket,
    unsavedChangesWarning: false,
  })
  clients.push(gate)

  const swaps: GatedConvexClient[] = []
  const seen: {
    reset: ReturnType<typeof usePasswordReset> | null
    signIn: ReturnType<typeof UseSignIn> | null
  } = {
    reset: null,
    signIn: null,
  }
  function Harness() {
    seen.reset = usePasswordReset()
    seen.signIn = useSignIn()
    return null
  }
  function App() {
    const [client, setClient] = useState<GatedConvexClient>(gate)
    client.swap = (fresh) => {
      swaps.push(fresh)
      clients.push(fresh)
      onSwap?.()
      setClient(fresh)
    }
    return createElement(ConvexAuthProvider, {
      client,
      storage: localStorage,
      children: [
        createElement(Harness, { key: 'harness' }),
        options.watch && createElement(SignOutWatch, { key: 'watch' }),
      ],
    })
  }
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  roots.push(root)
  await act(async () => root.render(createElement(App)))

  if (initialSub) {
    await vi.waitFor(() => expect(gate.handed).toBe(jwt(initialSub)), {
      timeout: 5_000,
    })
    await vi.waitFor(() => expect(gate.config).toBeDefined(), {
      timeout: 5_000,
    })
  } else {
    await vi.waitFor(() => expect(seen.reset).not.toBeNull(), {
      timeout: 5_000,
    })
  }
  return { gate, swaps, move, seen }
}

describe('server-ended bound session via normal refresh (accountMove.ts)', () => {
  it('clears reading places, both cookies, visits, return-line, and first-tip mark synchronously before reload on a legacy route without SIGNED_IN_MARKER', async () => {
    const tab = await mountPage('userA|sA1', { path: '/waitlist' })
    seedReaderState('art-a', 'Article A', '/w/art-a', 240)
    const genBefore = clearReading.readingGeneration()
    const stopped = clearReading.readingStopped()

    let stateAtReload: ReturnType<typeof snapshotReaderState> | null = null
    onReload = () => {
      stateAtReload = snapshotReaderState()
    }

    await act(async () => {
      const result = await tab.move.checked(tab.gate, tab.gate.config!, {
        forceRefreshToken: true,
      })
      expect(result).toBeNull()
    })
    await settle()

    expect(loads).toEqual(['reload'])
    expect(stateAtReload).toEqual(EMPTY_READER_STATE)
    expect(snapshotReaderState()).toEqual(EMPTY_READER_STATE)
    expect(clearReading.readingGeneration()).toBeGreaterThan(genBefore)
    expect(stopped()).toBe(true)
    expect(storedPair()).toEqual([null, null])
    // Normal refresh never alters the retirement marker decision.
    expect(localStorage.getItem(stateMod.SIGNED_IN_MARKER)).toBeNull()
    expect(tab.gate.retired).toBe(true)
  })

  it('clears reading places and cookies before reload on an article route with SIGNED_IN_MARKER set, leaving SIGNED_IN_MARKER unchanged', async () => {
    const tab = await mountPage('userA|sA1', { path: '/w/art-a' })
    stateMod.markSignedIn(localStorage)
    seedReaderState('art-a', 'Article A', '/w/art-a', 310)

    let stateAtReload: ReturnType<typeof snapshotReaderState> | null = null
    onReload = () => {
      stateAtReload = snapshotReaderState()
    }

    await act(async () => {
      const result = await tab.move.checked(tab.gate, tab.gate.config!, {
        forceRefreshToken: true,
      })
      expect(result).toBeNull()
    })
    await settle()

    expect(loads).toEqual(['reload'])
    expect(stateAtReload).toEqual(EMPTY_READER_STATE)
    expect(localStorage.getItem(stateMod.SIGNED_IN_MARKER)).toBe('1')
  })

  it('guest (unbound page) returning null from normal refresh keeps guest reading positions and cookies intact', async () => {
    const tab = await mountPage(null, { path: '/w/guest-art' })
    seedReaderState('guest-art', 'Guest Article', '/w/guest-art', 190)

    await act(async () => {
      const result = await tab.move.checked(tab.gate, [async () => null], {
        forceRefreshToken: true,
      })
      expect(result).toBeNull()
    })
    await settle()

    expect(readingPlace.readPlaces().map((p) => p.articleId)).toEqual([
      'guest-art',
    ])
    expect(progressMod.readReadingProgress().map((p) => p.id)).toEqual([
      'guest-art',
    ])
    expect(
      readingPlace.cookieIds(document.cookie, clearReading.OPENED_COOKIE)
    ).toEqual(['guest-art'])
    expect(
      readingPlace.cookieIds(document.cookie, clearReading.FINISHED_COOKIE)
    ).toEqual(['guest-art'])
    expect(loads).toEqual([])
  })

  it('transient network failure during normal refresh leaves reading positions, cookies, and session intact', async () => {
    const tab = await mountPage('userA|sA1', { path: '/w/art-a' })
    seedReaderState('art-a', 'Article A', '/w/art-a', 200)

    refreshHandler = async () => {
      throw new TypeError('Failed to fetch')
    }
    await expect(
      tab.move.checked(tab.gate, tab.gate.config!, { forceRefreshToken: true })
    ).rejects.toThrow('Failed to fetch')

    await act(async () => {
      const caught = await tab.move.checked(tab.gate, [async () => null], {
        forceRefreshToken: true,
      })
      expect(caught).toBeNull()
    })
    await settle()

    expect(storedPair()).toEqual([jwt('userA|sA1'), 'r1|sA1'])
    expect(readingPlace.readPlaces().map((p) => p.articleId)).toEqual(['art-a'])
    expect(
      readingPlace.cookieIds(document.cookie, clearReading.OPENED_COOKIE)
    ).toEqual(['art-a'])
    expect(
      readingPlace.cookieIds(document.cookie, clearReading.FINISHED_COOKIE)
    ).toEqual(['art-a'])
    expect(tab.gate.retired).toBeUndefined()
    expect(loads).toEqual([])
  })

  it('rejected token still in storage with no refresh token leaves reading positions and cookies intact', async () => {
    const tab = await mountPage('userA|sA1', {
      path: '/w/art-a',
      refreshToken: null,
    })
    seedReaderState('art-a', 'Article A', '/w/art-a', 150)

    await act(async () => {
      const result = await tab.move.checked(tab.gate, tab.gate.config!, {
        forceRefreshToken: true,
      })
      expect(result).toBeNull()
    })
    await settle()

    expect(storedPair()).toEqual([jwt('userA|sA1'), null])
    expect(readingPlace.readPlaces().map((p) => p.articleId)).toEqual(['art-a'])
    expect(
      readingPlace.cookieIds(document.cookie, clearReading.OPENED_COOKIE)
    ).toEqual(['art-a'])
    expect(tab.gate.retired).toBeUndefined()
    expect(loads).toEqual([])
  })

  it('cross-tab replacement by Account B during a delayed normal refresh (lagged storage event) never clears Account B’s data or token', async () => {
    const tab = await mountPage('userA|sA1', { path: '/w/art-a' })
    seedReaderState('art-a', 'Article A', '/w/art-a', 200)

    let resolveRefresh!: () => void
    const refreshStarted = new Promise<void>((done) => {
      refreshHandler = () => {
        done()
        return new Promise<Response>((resolve) => {
          resolveRefresh = () =>
            resolve(
              new Response(
                JSON.stringify({ status: 'success', value: { tokens: null } }),
                { status: 200, headers: { 'Content-Type': 'application/json' } }
              )
            )
        })
      }
    })

    const pending = tab.move.checked(tab.gate, tab.gate.config!, {
      forceRefreshToken: true,
    })
    await refreshStarted

    // Tab 2 replaces the stored session with Account B and reads Article B
    // (storage event has not reached Tab 1 yet).
    storeRawSession('userB|sB1')
    clearReading.clearReadingPlaces('continue')
    seedReaderState('art-b', 'Article B', '/w/art-b', 420)

    resolveRefresh()
    await act(async () => {
      expect(await pending).toBeNull()
    })
    await settle()

    expect(storedPair()).toEqual([jwt('userB|sB1'), 'r1|sB1'])
    expect(readingPlace.readPlaces().map((p) => p.articleId)).toEqual(['art-b'])
    expect(progressMod.readReadingProgress().map((p) => p.id)).toEqual([
      'art-b',
    ])
    expect(
      readingPlace.cookieIds(document.cookie, clearReading.OPENED_COOKIE)
    ).toEqual(['art-b'])
    expect(
      readingPlace.cookieIds(document.cookie, clearReading.FINISHED_COOKIE)
    ).toEqual(['art-b'])
    expect(tab.gate.retired).toBe(true)
    expect(loads).toEqual(['reload'])
  })

  it('cross-tab newer session of the same account during a delayed normal refresh adopts the newer session and never clears reading data', async () => {
    const tab = await mountPage('userA|sA1', { path: '/w/art-a' })
    seedReaderState('art-a', 'Article A', '/w/art-a', 200)

    let resolveRefresh!: () => void
    const refreshStarted = new Promise<void>((done) => {
      refreshHandler = () => {
        done()
        return new Promise<Response>((resolve) => {
          resolveRefresh = () =>
            resolve(
              new Response(
                JSON.stringify({ status: 'success', value: { tokens: null } }),
                { status: 200, headers: { 'Content-Type': 'application/json' } }
              )
            )
        })
      }
    })

    const pending = tab.move.checked(tab.gate, tab.gate.config!, {
      forceRefreshToken: true,
    })
    await refreshStarted

    // Tab 2 signs in again as userA with newer session sA2 and reads Article A2.
    storeRawSession('userA|sA2')
    seedReaderState('art-a2', 'Article A2', '/w/art-a2', 260)

    resolveRefresh()
    let returned: string | null | undefined
    await act(async () => {
      returned = await pending
    })
    await settle()

    expect(returned).toBe(jwt('userA|sA2'))
    expect(tab.gate.handed).toBe(jwt('userA|sA2'))
    expect(tab.gate.retired).toBeUndefined()
    expect(storedPair()).toEqual([jwt('userA|sA2'), 'r1|sA2'])
    expect(readingPlace.readPlaces().map((p) => p.articleId)).toContain(
      'art-a2'
    )
    expect(
      readingPlace.cookieIds(document.cookie, clearReading.OPENED_COOKIE)
    ).toContain('art-a2')
    expect(loads).toEqual([])
  })

  it('delayed normal refresh after another tab explicitly signed out userA (lagged storage event) and a guest started reading never clears the guest’s reading', async () => {
    const tab = await mountPage('userA|sA1', { path: '/w/art-a' })
    const { recordSignOutTurn } = await import('@/lib/auth/pressTurn')
    seedReaderState('art-a', 'Article A', '/w/art-a', 200)

    let resolveRefresh!: () => void
    const refreshStarted = new Promise<void>((done) => {
      refreshHandler = () => {
        done()
        return new Promise<Response>((resolve) => {
          resolveRefresh = () =>
            resolve(
              new Response(
                JSON.stringify({ status: 'success', value: { tokens: null } }),
                { status: 200, headers: { 'Content-Type': 'application/json' } }
              )
            )
        })
      }
    })

    const pending = tab.move.checked(tab.gate, tab.gate.config!, {
      forceRefreshToken: true,
    })
    await refreshStarted

    // Tab 2 signs out userA (writes :out turn, clears reading, erases session),
    // and then a guest opens Guest Article before Tab 1 receives storage event.
    recordSignOutTurn(localStorage)
    clearReading.clearReadingPlaces('sign-out')
    clearRawSession()
    seedReaderState('guest-after', 'Guest After', '/w/guest-after', 180)

    resolveRefresh()
    await act(async () => {
      expect(await pending).toBeNull()
    })
    await settle()

    expect(tab.gate.retired).toBe(true)
    expect(readingPlace.readPlaces().map((p) => p.articleId)).toEqual([
      'guest-after',
    ])
    expect(progressMod.readReadingProgress().map((p) => p.id)).toEqual([
      'guest-after',
    ])
    expect(
      readingPlace.cookieIds(document.cookie, clearReading.OPENED_COOKIE)
    ).toEqual(['guest-after'])
    expect(
      readingPlace.cookieIds(document.cookie, clearReading.FINISHED_COOKIE)
    ).toEqual(['guest-after'])
  })

  it('delayed normal refresh in Tab 1 after Tab 2’s normal refresh already cleared reading and a guest started reading never clears the guest’s reading', async () => {
    const tab = await mountPage('userA|sA1', { path: '/w/art-a' })
    seedReaderState('art-a', 'Article A', '/w/art-a', 200)

    let resolveRefresh!: () => void
    const refreshStarted = new Promise<void>((done) => {
      refreshHandler = () => {
        done()
        return new Promise<Response>((resolve) => {
          resolveRefresh = () =>
            resolve(
              new Response(
                JSON.stringify({ status: 'success', value: { tokens: null } }),
                { status: 200, headers: { 'Content-Type': 'application/json' } }
              )
            )
        })
      }
    })

    const pending = tab.move.checked(tab.gate, tab.gate.config!, {
      forceRefreshToken: true,
    })
    await refreshStarted

    // Tab 2's normal refresh already removed the session and cleared reading
    // (advancing SIGN_OUT_KEY, no :out turn), then a guest started reading.
    clearRawSession()
    clearReading.clearReadingPlaces('sign-out')
    seedReaderState('guest-tab2', 'Guest Tab 2', '/w/guest-tab2', 275)

    resolveRefresh()
    await act(async () => {
      expect(await pending).toBeNull()
    })
    await settle()

    expect(tab.gate.retired).toBe(true)
    expect(readingPlace.readPlaces().map((p) => p.articleId)).toEqual([
      'guest-tab2',
    ])
    expect(
      readingPlace.cookieIds(document.cookie, clearReading.OPENED_COOKIE)
    ).toEqual(['guest-tab2'])
    expect(
      readingPlace.cookieIds(document.cookie, clearReading.FINISHED_COOKIE)
    ).toEqual(['guest-tab2'])
  })

  it('Shelf Clear history (RESET_KEY only) in another tab during normal refresh does not prevent clearing a subsequent place when userA’s session ends on the server', async () => {
    const tab = await mountPage('userA|sA1', { path: '/w/art-a' })
    seedReaderState('art-a', 'Article A', '/w/art-a', 200)

    let resolveRefresh!: () => void
    const refreshStarted = new Promise<void>((done) => {
      refreshHandler = () => {
        done()
        return new Promise<Response>((resolve) => {
          resolveRefresh = () =>
            resolve(
              new Response(
                JSON.stringify({ status: 'success', value: { tokens: null } }),
                { status: 200, headers: { 'Content-Type': 'application/json' } }
              )
            )
        })
      }
    })

    const pending = tab.move.checked(tab.gate, tab.gate.config!, {
      forceRefreshToken: true,
    })
    await refreshStarted

    // User A cleared history on Shelf ('history' bumps RESET_KEY only) and
    // opened another article before the server-ended refresh answered.
    clearReading.clearReadingPlaces('history')
    seedReaderState('art-a-next', 'Article A Next', '/w/art-a-next', 140)

    resolveRefresh()
    await act(async () => {
      expect(await pending).toBeNull()
    })
    await settle()

    expect(snapshotReaderState()).toEqual(EMPTY_READER_STATE)
    expect(tab.gate.retired).toBe(true)
  })
})

describe('password reset ending its own session (usePasswordReset.ts)', () => {
  const details = {
    email: 'reader@example.test',
    code: '12345678',
    password: 'new-passphrase-123',
  }

  it('same-account reset without SIGNED_IN_MARKER clears reading positions and cookies synchronously before signOut settles', async () => {
    const { seen } = await mountPage('userA|sA1', { path: '/signin/reset' })
    seedReaderState('art-a', 'Article A', '/w/art-a', 220)
    const genBefore = clearReading.readingGeneration()
    const stopped = clearReading.readingStopped()

    let resolveSignOut!: () => void
    let stateWhenSignOutStarts: ReturnType<typeof snapshotReaderState> | null =
      null
    nextAction.push(
      async () => tokens('userA', 'sA2'),
      () => {
        stateWhenSignOutStarts = snapshotReaderState()
        return new Promise<null>((resolve) => {
          resolveSignOut = () => resolve(null)
        })
      }
    )

    const pending = seen.reset!.setNewPassword(details)
    await vi.waitFor(() => expect(stateWhenSignOutStarts).not.toBeNull(), {
      timeout: 5_000,
    })
    expect(stateWhenSignOutStarts).toEqual(EMPTY_READER_STATE)
    expect(clearReading.readingGeneration()).toBeGreaterThan(genBefore)
    expect(stopped()).toBe(true)

    resolveSignOut()
    expect(await pending).toBe('done')
    expect(storedPair()).toEqual([null, null])
    expect(snapshotReaderState()).toEqual(EMPTY_READER_STATE)
    expect(localStorage.getItem(stateMod.SIGNED_IN_MARKER)).toBeNull()
  })

  it('cross-account reset without SIGNED_IN_MARKER retires the page and clears reading positions and cookies synchronously before signOut settles', async () => {
    const { gate, seen } = await mountPage('userA|sA1', {
      path: '/signin/reset',
    })
    seedReaderState('art-a', 'Article A', '/w/art-a', 250)

    let resolveSignOut!: () => void
    let stateWhenSignOutStarts: ReturnType<typeof snapshotReaderState> | null =
      null
    nextAction.push(
      async () => tokens('userB', 'sB1'),
      () => {
        stateWhenSignOutStarts = snapshotReaderState()
        return new Promise<null>((resolve) => {
          resolveSignOut = () => resolve(null)
        })
      }
    )

    const pending = seen.reset!.setNewPassword(details)
    await vi.waitFor(() => expect(stateWhenSignOutStarts).not.toBeNull(), {
      timeout: 5_000,
    })
    expect(stateWhenSignOutStarts).toEqual(EMPTY_READER_STATE)

    resolveSignOut()
    expect(await pending).toBe('done')
    expect(gate.retired).toBe(true)
    expect(storedPair()).toEqual([null, null])
    expect(snapshotReaderState()).toEqual(EMPTY_READER_STATE)
    expect(fetchSignOutBearers).toContain(jwt('userB|sB1'))
  })

  describe('that began signed out', () => {
    it('signs nobody in here: nothing of its session is stored, and every reading place and cookie stays', async () => {
      const stored = vi.spyOn(Storage.prototype, 'setItem')
      const { gate, seen } = await mountPage(null, { path: '/signin/reset' })
      seedReaderState('art-prev', 'Prev Article', '/w/art-prev', 180)
      localStorage.setItem('quilltip:pendingTipIntent', '{"legacy":1}')
      const before = snapshotReaderState()
      const generation = clearReading.readingGeneration()
      expect(before.places).toEqual(['art-prev'])
      expect(localStorage.getItem('quilltip:pendingTipIntent')).not.toBeNull()

      let held: (string | null)[] | null = null
      onSessionEnd = () => {
        held = storedPair()
      }
      nextAction.push(async () => tokens('userA', 'sA1'))

      expect(await seen.reset!.setNewPassword(details)).toBe('done')
      // The server ends the session, which this browser never held.
      expect(held).toEqual([null, null])
      expect(fetchSignOutBearers).toEqual([jwt('userA|sA1')])
      // No other tab hears of a sign-in either.
      expect(
        stored.mock.calls
          .map(([key]) => key)
          .filter(
            (key) =>
              key.startsWith('__convexAuth') ||
              key === stateMod.SIGNED_IN_MARKER
          )
      ).toEqual([])
      expect(storedPair()).toEqual([null, null])
      expect(gate.bound).toBeUndefined()
      expect(gate.retired).toBeFalsy()
      expect(localStorage.getItem('quilltip:pendingTipIntent')).toBeNull()
      expect(snapshotReaderState()).toEqual(before)
      expect(clearReading.readingGeneration()).toBe(generation)
    })

    it('keeps the reading places also where the server confirms its session at once', async () => {
      const { gate, seen } = await mountPage(null, {
        path: '/signin/reset',
        watch: true,
      })
      seedReaderState('art-prev', 'Prev Article', '/w/art-prev', 180)
      const before = snapshotReaderState()

      nextAction.push(
        async () => tokens('userA', 'sA1'),
        // Only a reset that stored its session signs out here. The page has
        // heard by then that it is signed in, and the watch has marked it.
        async () => {
          await vi.waitFor(() => expect(gate.config).toBeDefined())
          await act(async () => gate.config![1]!(true))
          return null
        }
      )
      expect(await seen.reset!.setNewPassword(details)).toBe('done')
      await vi.dynamicImportSettled()
      for (let i = 0; i < 6; i++) await settle()
      expect(snapshotReaderState()).toEqual(before)
      expect(localStorage.getItem(stateMod.SIGNED_IN_MARKER)).toBeNull()
    })

    it('tells no other tab where the store is full, nor once it has room again', async () => {
      const { seen } = await mountPage(null, {
        path: '/signin/reset',
        watch: true,
      })
      seedReaderState('art-prev', 'Prev Article', '/w/art-prev', 180)
      localStorage.setItem('unrelated', 'x'.repeat(600))
      const before = snapshotReaderState()
      const marks = () =>
        ['quilltip:reading-reset:v1', 'quilltip:reading-sign-out:v1'].map(
          (key) => localStorage.getItem(key)
        )
      const marked = marks()
      const stopped = clearReading.readingStopped()
      limit = used()
      nextAction.push(async () => tokens('userA', 'sA1'))
      expect(await seen.reset!.setNewPassword(details)).toBe('done')

      // Another tab gives up room and stores a place, and then this page goes:
      // what a sign-out that could tell nobody would wait for.
      limit = Infinity
      localStorage.removeItem('unrelated')
      await act(async () => {
        for (const [key, oldValue, newValue] of [
          ['unrelated', 'x'.repeat(600), null],
          [clearReading.READING_PLACE_KEY, null, '[]'],
        ] as const)
          window.dispatchEvent(
            new StorageEvent('storage', { key, oldValue, newValue })
          )
        window.dispatchEvent(new Event('pagehide'))
      })
      await settle()
      expect(marks()).toEqual(marked)
      expect(stopped()).toBe(false)
      expect(snapshotReaderState()).toEqual(before)
      expect(storedPair()).toEqual([null, null])
      expect(localStorage.getItem(stateMod.SIGNED_IN_MARKER)).toBeNull()
    })

    it('leaves the sign-in of somebody else alone that another tab stores meanwhile, and their places', async () => {
      const { seen } = await mountPage(null, { path: '/signin/reset' })
      nextAction.push(async () => {
        storeRawSession('userB|sB1')
        seedReaderState('art-b', 'Article B', '/w/art-b', 90)
        return tokens('userA', 'sA1')
      })
      expect(await seen.reset!.setNewPassword(details)).toBe('done')
      await settle()
      expect(storedPair()).toEqual([jwt('userB|sB1'), 'r1|sB1'])
      expect(snapshotReaderState().places).toEqual(['art-b'])
      expect(fetchSignOutBearers).toEqual([jwt('userA|sA1')])
    })

    it('binds cleanly to another tab’s mid-reset sign-in when a real storage event arrives, without claiming that session as its own', async () => {
      const { gate, seen } = await mountPage(null, {
        path: '/signin/reset',
        watch: true,
      })
      let resolveReset!: (value: unknown) => void
      const resetStarted = new Promise<void>((done) => {
        nextAction.push(
          () =>
            new Promise((resolve) => {
              resolveReset = resolve
              done()
            })
        )
      })

      const pending = seen.reset!.setNewPassword(details)
      await resetStarted

      // Tab 2 signs in as Account B while this guest reset is in flight and
      // delivers a real StorageEvent so @convex-dev/auth calls setAuth while
      // signInActionDepth > 0 (checked() holds off until enter() finishes).
      storeRawSession('userB|sB1')
      seedReaderState('art-b', 'Article B', '/w/art-b', 90)
      await act(async () => {
        window.dispatchEvent(
          new StorageEvent('storage', {
            key: JWT_KEY,
            oldValue: null,
            newValue: jwt('userB|sB1'),
            storageArea: localStorage,
          })
        )
      })
      await vi.waitFor(() => expect(gate.config).toBeDefined(), {
        timeout: 5_000,
      })
      expect(gate.bound).toBeUndefined()
      expect(gate.handed).toBeUndefined()

      resolveReset(tokens('userA', 'sA1'))
      expect(await pending).toBe('done')

      // enter()'s finally block calls gate.setAuth(...gate.config), binding
      // cleanly to Account B without disturbing Account B's session or places.
      await vi.waitFor(() => expect(gate.bound).toBe('userB'), {
        timeout: 5_000,
      })
      expect(gate.handed).toBe(jwt('userB|sB1'))
      expect(storedPair()).toEqual([jwt('userB|sB1'), 'r1|sB1'])
      expect(snapshotReaderState().places).toEqual(['art-b'])
      expect(fetchSignOutBearers).toEqual([jwt('userA|sA1')])

      // Because resetStoredNothing was true, enter() must NOT have recorded
      // Tab 2's session sB1 in gateStoredSession as stored by this page: a
      // stray non-raw removeItem after retirement is blocked by the guard.
      gate.retired = true
      localStorage.removeItem(JWT_KEY)
      expect(storedPair()).toEqual([jwt('userB|sB1'), 'r1|sB1'])
    })

    it('a later signed-in reset on the same page after a signed-out reset still signs out and clears reading places', async () => {
      const { gate, move, seen } = await mountPage(null, {
        path: '/signin/reset',
        watch: true,
      })

      // 1. Signed-out reset sets resetStoredNothing = true and leaves the page
      //    unbound and unretired.
      nextAction.push(async () => tokens('userA', 'sA1'))
      expect(await seen.reset!.setNewPassword(details)).toBe('done')
      expect(storedPair()).toEqual([null, null])
      expect(gate.bound).toBeUndefined()
      expect(gate.retired).toBeFalsy()
      expect(move.resetLeftSignedOut()).toBe(true)

      // 2. Same unretired page signs in as Account A and reads an article.
      window.history.replaceState(null, '', '/signin')
      nextAction.push(async () => tokens('userA', 'sA2'))
      await act(async () => {
        await seen.signIn!('password', {
          email: details.email,
          password: details.password,
          flow: 'signIn',
        })
      })
      await vi.waitFor(() => expect(gate.bound).toBe('userA'), {
        timeout: 5_000,
      })
      expect(gate.handed).toBe(jwt('userA|sA2'))

      window.history.replaceState(null, '', '/signin/reset')
      seedReaderState('art-a', 'Article A', '/w/art-a', 200)
      const genBefore = clearReading.readingGeneration()
      expect(snapshotReaderState().places).toEqual(['art-a'])

      // 3. Second reset while signed in must clear resetStoredNothing at entry,
      //    sign the browser out, retire the client, and clear reading places.
      nextAction.push(
        async () => tokens('userA', 'sA3'),
        async () => null
      )
      expect(await seen.reset!.setNewPassword(details)).toBe('done')
      expect(storedPair()).toEqual([null, null])
      expect(gate.retired).toBe(true)
      expect(snapshotReaderState()).toMatchObject({
        places: [],
        progress: [],
        opened: [],
        finished: [],
      })
      expect(clearReading.readingGeneration()).toBeGreaterThan(genBefore)
    })

    it('is done also where the server cannot be asked to end its session', async () => {
      const { seen } = await mountPage(null, { path: '/signin/reset' })
      seedReaderState('art-prev', 'Prev Article', '/w/art-prev', 180)
      const before = snapshotReaderState()
      onSessionEnd = () => {
        throw new TypeError('Failed to fetch')
      }
      nextAction.push(async () => tokens('userA', 'sA1'))
      expect(await seen.reset!.setNewPassword(details)).toBe('done')
      expect(storedPair()).toEqual([null, null])
      expect(snapshotReaderState()).toEqual(before)
    })
  })

  // The store is full, and the browser has no reading list yet that could make
  // room: the clear before the server's answer cannot tell the other tabs.
  describe.each([
    ['the same account', 'userA', 'sA2'],
    ['another account', 'userB', 'sB1'],
  ])('with a full store, for %s', (_which, user, session) => {
    async function resetWithFullStore(options: { filler?: boolean } = {}) {
      // The copy of the code from before this line is the other tab: its
      // article is open, and its reader has not moved yet.
      const otherTab = clearReading
      vi.resetModules()
      const { seen } = await mountPage('userA|sA1', { path: '/signin/reset' })
      if (options.filler) localStorage.setItem('unrelated', 'x'.repeat(600))
      const stopped = otherTab.readingStopped()
      let answer!: () => void
      const asked = new Promise<void>((begun) => {
        nextAction.push(
          async () => tokens(user, session),
          () => {
            begun()
            return new Promise<null>((done) => (answer = () => done(null)))
          }
        )
      })
      limit = used()
      const pending = seen.reset!.setNewPassword(details)
      await asked
      return { pending, answer, stopped }
    }
    const mark = () => localStorage.getItem('quilltip:reading-sign-out:v1')

    it('tells the other tabs once its own sign-in has made room', async () => {
      const { pending, answer, stopped } = await resetWithFullStore()
      expect(mark()).toBeNull()
      expect(stopped()).toBe(false)
      answer()
      expect(await pending).toBe('done')
      expect(storedPair()).toEqual([null, null])
      expect(mark()).not.toBeNull()
      expect(stopped()).toBe(true)
    })

    it('tells other tabs as soon as another tab frees room while the sign-out still waits', async () => {
      const { pending, answer, stopped } = await resetWithFullStore({
        filler: true,
      })
      expect(mark()).toBeNull()
      expect(stopped()).toBe(false)
      const old = localStorage.getItem('unrelated')
      localStorage.removeItem('unrelated')
      await act(async () => {
        window.dispatchEvent(
          new StorageEvent('storage', {
            key: 'unrelated',
            oldValue: old,
            newValue: null,
            storageArea: localStorage,
          })
        )
      })
      expect(mark()).not.toBeNull()
      expect(stopped()).toBe(true)
      answer()
      expect(await pending).toBe('done')
      expect(storedPair()).toEqual([null, null])
    })

    it('tells them also where no server answers the sign-out', async () => {
      const { pending, stopped } = await resetWithFullStore()
      expect(mark()).toBeNull()
      expect(await pending).toBe('done')
      expect(storedPair()).toEqual([null, null])
      expect(mark()).not.toBeNull()
      expect(stopped()).toBe(true)
    }, 15_000)

    it('leaves a guest’s new reading place untouched when room returns only during the wait for the refresh lock', async () => {
      const { pending, answer } = await resetWithFullStore()
      let releaseLock!: () => void
      const waitLock = new Promise<void>((done) => {
        releaseLock = done
      })
      const lockHeld = navigator.locks.request(
        '__convexAuthRefreshToken',
        () => waitLock
      )
      try {
        // Even as signOut() erases the token, no room fits the mark at that
        // moment; tellOtherTabs stops after that one try so a later guest
        // reading while waiting on the refresh lock is never wiped.
        limit = 0
        answer()
        await vi.waitFor(() => expect(storedPair()).toEqual([null, null]), {
          timeout: 5_000,
        })
        expect(mark()).toBeNull()

        limit = Infinity
        seedReaderState('guest-book', 'Guest Book', '/w/guest-book', 150)
        const generation = clearReading.readingGeneration()
        releaseLock()
        await lockHeld
        expect(await pending).toBe('done')
        expect(snapshotReaderState()).toMatchObject({
          places: ['guest-book'],
          progress: ['guest-book'],
          opened: ['guest-book'],
          finished: ['guest-book'],
        })
        expect(clearReading.readingGeneration()).toBe(generation)
      } finally {
        releaseLock()
        await lockHeld.catch(() => {})
      }
    })

    it('leaves a guest’s new reading place untouched when another tab already ended that sign-in before the answer', async () => {
      const { pending, answer } = await resetWithFullStore()
      const oldJwt = localStorage.getItem(JWT_KEY)
      clearRawSession()
      await act(async () => {
        window.dispatchEvent(
          new StorageEvent('storage', {
            key: JWT_KEY,
            oldValue: oldJwt,
            newValue: null,
            storageArea: localStorage,
          })
        )
      })
      limit = Infinity
      seedReaderState('guest-book', 'Guest Book', '/w/guest-book', 150)
      const generation = clearReading.readingGeneration()
      answer()
      expect(await pending).toBe('done')
      expect(snapshotReaderState()).toMatchObject({
        places: ['guest-book'],
        progress: ['guest-book'],
        opened: ['guest-book'],
        finished: ['guest-book'],
      })
      expect(clearReading.readingGeneration()).toBe(generation)
    })

    it('leaves a guest’s new reading place untouched when another tab ended that sign-in after ten vain tries', async () => {
      const { pending, answer } = await resetWithFullStore()
      const heard = (key: string, oldValue: string, newValue: string | null) =>
        act(async () => {
          window.dispatchEvent(
            new StorageEvent('storage', {
              key,
              oldValue,
              newValue,
              storageArea: localStorage,
            })
          )
        })
      for (let i = 0; i < 10; i++) await heard('shorter now', 'xx', 'x')
      expect(mark()).toBeNull()
      const old = localStorage.getItem(JWT_KEY)!
      clearRawSession()
      await heard(JWT_KEY, old, null)
      limit = Infinity
      seedReaderState('guest-book', 'Guest Book', '/w/guest-book', 150)
      const generation = clearReading.readingGeneration()
      answer()
      expect(await pending).toBe('done')
      expect(snapshotReaderState()).toMatchObject({
        places: ['guest-book'],
        progress: ['guest-book'],
        opened: ['guest-book'],
        finished: ['guest-book'],
      })
      expect(clearReading.readingGeneration()).toBe(generation)
    })

    it('leaves a guest’s new reading place untouched when another tab ended that sign-in, this page has not heard of it, and no server answers', async () => {
      const { pending } = await resetWithFullStore()
      // No storage event: a page that slept can wake with its timer first.
      clearRawSession()
      limit = Infinity
      seedReaderState('guest-book', 'Guest Book', '/w/guest-book', 150)
      const generation = clearReading.readingGeneration()
      expect(await pending).toBe('done')
      expect(snapshotReaderState()).toMatchObject({
        places: ['guest-book'],
        progress: ['guest-book'],
        opened: ['guest-book'],
        finished: ['guest-book'],
      })
      expect(clearReading.readingGeneration()).toBe(generation)
    }, 15_000)

    it('leaves a guest’s new reading place untouched when another tab ends that sign-in during the wait for the refresh lock, and no server answers', async () => {
      const { pending } = await resetWithFullStore()
      const requests = vi.spyOn(navigator.locks, 'request')
      let releaseLock!: () => void
      const waitLock = new Promise<void>((done) => {
        releaseLock = done
      })
      const lockHeld = navigator.locks.request(
        '__convexAuthRefreshToken',
        () => waitLock
      )
      try {
        // No answer in time: the reset has asked for the lock too, and waits.
        await vi.waitFor(
          () =>
            expect(
              requests.mock.calls.filter(
                ([name]) => name === '__convexAuthRefreshToken'
              )
            ).toHaveLength(2),
          { timeout: 8_000 }
        )
        expect(storedPair()).not.toEqual([null, null])
        expect(mark()).toBeNull()
        // No storage event: this page has not heard of it.
        clearRawSession()
        limit = Infinity
        seedReaderState('guest-book', 'Guest Book', '/w/guest-book', 150)
        const generation = clearReading.readingGeneration()
        releaseLock()
        await lockHeld
        expect(await pending).toBe('done')
        expect(snapshotReaderState()).toMatchObject({
          places: ['guest-book'],
          progress: ['guest-book'],
          opened: ['guest-book'],
          finished: ['guest-book'],
        })
        expect(clearReading.readingGeneration()).toBe(generation)
      } finally {
        releaseLock()
        await lockHeld.catch(() => {})
      }
    }, 15_000)

    it('leaves a guest’s new reading place untouched when another tab ended that sign-in, this page has not heard of it, and the answer comes during the wait for the refresh lock', async () => {
      const { pending, answer } = await resetWithFullStore()
      const requests = vi.spyOn(navigator.locks, 'request')
      let releaseLock!: () => void
      const waitLock = new Promise<void>((done) => {
        releaseLock = done
      })
      const lockHeld = navigator.locks.request(
        '__convexAuthRefreshToken',
        () => waitLock
      )
      try {
        clearRawSession()
        limit = Infinity
        seedReaderState('guest-book', 'Guest Book', '/w/guest-book', 150)
        const generation = clearReading.readingGeneration()
        await vi.waitFor(
          () =>
            expect(
              requests.mock.calls.filter(
                ([name]) => name === '__convexAuthRefreshToken'
              )
            ).toHaveLength(2),
          { timeout: 8_000 }
        )
        answer()
        await settle()
        releaseLock()
        await lockHeld
        expect(await pending).toBe('done')
        expect(snapshotReaderState()).toMatchObject({
          places: ['guest-book'],
          progress: ['guest-book'],
          opened: ['guest-book'],
          finished: ['guest-book'],
        })
        expect(clearReading.readingGeneration()).toBe(generation)
      } finally {
        releaseLock()
        await lockHeld.catch(() => {})
      }
    }, 15_000)

    it('leaves a guest’s new reading place untouched when the answer comes after the reset has ended', async () => {
      const { pending, answer } = await resetWithFullStore()
      limit = 0
      expect(await pending).toBe('done')
      expect(storedPair()).toEqual([null, null])
      expect(mark()).toBeNull()
      limit = Infinity
      seedReaderState('guest-book', 'Guest Book', '/w/guest-book', 150)
      const generation = clearReading.readingGeneration()
      answer()
      await settle()
      expect(snapshotReaderState().places).toEqual(['guest-book'])
      expect(clearReading.readingGeneration()).toBe(generation)
    }, 15_000)

    it('leaves the places of a newer sign-in in another tab', async () => {
      const { pending, answer } = await resetWithFullStore()
      limit = Infinity
      storeRawSession('userC|sC1')
      seedReaderState('art-c', 'Article C', '/w/art-c', 210)
      const generation = clearReading.readingGeneration()
      answer()
      expect(await pending).toBe('done')
      expect(storedPair()).toEqual([jwt('userC|sC1'), 'r1|sC1'])
      expect(snapshotReaderState()).toMatchObject({
        places: ['art-c'],
        progress: ['art-c'],
        opened: ['art-c'],
        finished: ['art-c'],
      })
      expect(clearReading.readingGeneration()).toBe(generation)
    })
  })

  it('requesting a reset code (flow: reset) leaves reading positions and cookies intact', async () => {
    const { seen } = await mountPage(null, { path: '/signin/reset' })
    seedReaderState('guest-art', 'Guest Article', '/w/guest-art', 120)
    nextAction.push(async () => ({ signingIn: false }))

    expect(await seen.reset!.requestCode(details.email)).toBe('sent')
    expect(readingPlace.readPlaces().map((p) => p.articleId)).toEqual([
      'guest-art',
    ])
    expect(
      readingPlace.cookieIds(document.cookie, clearReading.OPENED_COOKIE)
    ).toEqual(['guest-art'])
    expect(
      readingPlace.cookieIds(document.cookie, clearReading.FINISHED_COOKIE)
    ).toEqual(['guest-art'])
  })

  it('failed password reset (invalid code or weak password) leaves reading positions, cookies, and session intact', async () => {
    const { seen } = await mountPage('userA|sA1', { path: '/signin/reset' })
    seedReaderState('art-a', 'Article A', '/w/art-a', 210)

    nextAction.push(
      async () => {
        throw Object.assign(new Error('bad code'), {
          data: 'PASSWORD_RESET_INVALID_CODE',
        })
      },
      async () => {
        throw Object.assign(new Error('weak'), { data: 'INVALID_PASSWORD' })
      }
    )

    expect(await seen.reset!.setNewPassword(details)).toMatchObject({
      field: 'code',
    })
    expect(await seen.reset!.setNewPassword(details)).toMatchObject({
      field: 'password',
    })

    expect(storedPair()).toEqual([jwt('userA|sA1'), 'r1|sA1'])
    expect(readingPlace.readPlaces().map((p) => p.articleId)).toEqual(['art-a'])
    expect(
      readingPlace.cookieIds(document.cookie, clearReading.OPENED_COOKIE)
    ).toEqual(['art-a'])
    expect(
      readingPlace.cookieIds(document.cookie, clearReading.FINISHED_COOKIE)
    ).toEqual(['art-a'])
  })

  it('transient network failure during setNewPassword returns uncertain and leaves reading positions and cookies intact', async () => {
    const { seen } = await mountPage(null, { path: '/signin/reset' })
    seedReaderState('guest-art', 'Guest Article', '/w/guest-art', 160)
    nextAction.push(async () => {
      throw new TypeError('Failed to fetch')
    })

    const outcome = await seen.reset!.setNewPassword(details)
    expect(outcome).toMatchObject({ field: null, uncertain: true })
    expect(readingPlace.readPlaces().map((p) => p.articleId)).toEqual([
      'guest-art',
    ])
    expect(
      readingPlace.cookieIds(document.cookie, clearReading.OPENED_COOKIE)
    ).toEqual(['guest-art'])
    expect(
      readingPlace.cookieIds(document.cookie, clearReading.FINISHED_COOKIE)
    ).toEqual(['guest-art'])
  })

  it('cross-tab replacement by Account C mid-reset keeps Account C’s session, reading positions, and cookies untouched', async () => {
    const { gate, seen } = await mountPage('userA|sA1', {
      path: '/signin/reset',
    })
    seedReaderState('art-a', 'Article A', '/w/art-a', 200)

    let resolveReset!: (value: unknown) => void
    const resetStarted = new Promise<void>((done) => {
      nextAction.push(
        () =>
          new Promise((resolve) => {
            resolveReset = resolve
            done()
          })
      )
    })

    const resetPromise = seen.reset!.setNewPassword(details)
    await resetStarted

    // Tab 2 signs in as Account C and reads Article C.
    storeRawSession('userC|sC1')
    clearReading.clearReadingPlaces('continue')
    seedReaderState('art-c', 'Article C', '/w/art-c', 330)
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: JWT_KEY,
        oldValue: jwt('userA|sA1'),
        newValue: jwt('userC|sC1'),
        storageArea: localStorage,
      })
    )

    const outcome = await resetPromise
    expect(gate.retired).toBe(true)
    expect(outcome).toMatchObject({ field: null, uncertain: true })

    // Late reset answer arrives and is dropped cleanly without touching C.
    resolveReset(tokens('userB', 'sB9'))
    await new Promise((r) => setTimeout(r, 40))

    expect(storedPair()).toEqual([jwt('userC|sC1'), 'r1|sC1'])
    expect(readingPlace.readPlaces().map((p) => p.articleId)).toEqual(['art-c'])
    expect(progressMod.readReadingProgress().map((p) => p.id)).toEqual([
      'art-c',
    ])
    expect(
      readingPlace.cookieIds(document.cookie, clearReading.OPENED_COOKIE)
    ).toEqual(['art-c'])
    expect(
      readingPlace.cookieIds(document.cookie, clearReading.FINISHED_COOKIE)
    ).toEqual(['art-c'])
    expect(fetchSignOutBearers).toContain(jwt('userB|sB9'))
  })

  it('cross-tab replacement by Account C during delayed signOut() after reset preserves Account C’s session and newer reading data', async () => {
    const { seen } = await mountPage('userA|sA1', { path: '/signin/reset' })
    seedReaderState('art-a', 'Article A', '/w/art-a', 200)

    let resolveSignOut!: () => void
    const signOutStarted = new Promise<void>((done) => {
      nextAction.push(
        async () => tokens('userB', 'sB1'),
        () =>
          new Promise<null>((resolve) => {
            resolveSignOut = () => resolve(null)
            done()
          })
      )
    })

    const resetPromise = seen.reset!.setNewPassword(details)
    await signOutStarted

    // Old data was already cleared before signOut() started.
    expect(snapshotReaderState()).toEqual(EMPTY_READER_STATE)

    // While signOut() is still waiting, Tab 2 signs in as Account C and reads.
    storeRawSession('userC|sC1')
    seedReaderState('art-c', 'Article C', '/w/art-c', 410)

    resolveSignOut()
    expect(await resetPromise).toBe('done')

    expect(storedPair()).toEqual([jwt('userC|sC1'), 'r1|sC1'])
    expect(readingPlace.readPlaces().map((p) => p.articleId)).toEqual(['art-c'])
    expect(progressMod.readReadingProgress().map((p) => p.id)).toEqual([
      'art-c',
    ])
    expect(
      readingPlace.cookieIds(document.cookie, clearReading.OPENED_COOKIE)
    ).toEqual(['art-c'])
    expect(
      readingPlace.cookieIds(document.cookie, clearReading.FINISHED_COOKIE)
    ).toEqual(['art-c'])
  })

  it('cross-tab replacement by Account C right after reset retires the page and before usePasswordReset checks storage preserves Account C’s reading data and session', async () => {
    const { seen } = await mountPage('userA|sA1', { path: '/signin/reset' })
    seedReaderState('art-a', 'Article A', '/w/art-a', 100)

    // Immediately after enter() records userB|sB1 and retires the page on
    // AccountMoved, simulate Tab 2 signing in as Account C and writing
    // Article C before usePasswordReset resumes past its dynamic import.
    let injected = false
    onSwap = () => {
      if (!injected) {
        injected = true
        storeRawSession('userC|sC1')
        clearReading.clearReadingPlaces('continue')
        seedReaderState('art-c', 'Article C', '/w/art-c', 360)
      }
    }

    nextAction.push(
      async () => tokens('userB', 'sB1'),
      async () => null
    )
    expect(await seen.reset!.setNewPassword(details)).toBe('done')

    expect(injected).toBe(true)
    expect(storedPair()).toEqual([jwt('userC|sC1'), 'r1|sC1'])
    expect(readingPlace.readPlaces().map((p) => p.articleId)).toEqual(['art-c'])
    expect(progressMod.readReadingProgress().map((p) => p.id)).toEqual([
      'art-c',
    ])
    expect(
      readingPlace.cookieIds(document.cookie, clearReading.OPENED_COOKIE)
    ).toEqual(['art-c'])
    expect(
      readingPlace.cookieIds(document.cookie, clearReading.FINISHED_COOKIE)
    ).toEqual(['art-c'])
  })

  it('stale deployment listed first in localStorage: same-account reset still reads the active deployment and clears reading positions and cookies', async () => {
    // Seed a stale deployment's token FIRST in localStorage before the active
    // deployment's session so any first-match scan would read the wrong entry.
    rawSet.call(localStorage, STALE_JWT_KEY, jwt('staleUser|staleSess'))
    rawSet.call(localStorage, STALE_REFRESH_KEY, 'r1|staleSess')

    const { seen } = await mountPage('userA|sA1', { path: '/signin/reset' })
    expect(localStorage.key(0)).toBe(STALE_JWT_KEY)
    seedReaderState('art-a', 'Article A', '/w/art-a', 230)

    let resolveSignOut!: () => void
    let stateWhenSignOutStarts: ReturnType<typeof snapshotReaderState> | null =
      null
    nextAction.push(
      async () => tokens('userA', 'sA2'),
      () => {
        stateWhenSignOutStarts = snapshotReaderState()
        return new Promise<null>((resolve) => {
          resolveSignOut = () => resolve(null)
        })
      }
    )

    const pending = seen.reset!.setNewPassword(details)
    await vi.waitFor(() => expect(stateWhenSignOutStarts).not.toBeNull(), {
      timeout: 5_000,
    })
    expect(stateWhenSignOutStarts).toEqual(EMPTY_READER_STATE)

    resolveSignOut()
    expect(await pending).toBe('done')
    expect(storedPair()).toEqual([null, null])
    expect(snapshotReaderState()).toEqual(EMPTY_READER_STATE)
  })

  it('stale deployment listed first in localStorage with same-account replacement on the active deployment preserves the newer session’s reading data', async () => {
    // Even when a stale deployment listed first holds the old userA|sA1 token,
    // replacing the active deployment with userA|sA9 must prevent clearing.
    rawSet.call(localStorage, STALE_JWT_KEY, jwt('userA|sA1'))
    rawSet.call(localStorage, STALE_REFRESH_KEY, 'r1|sA1')

    const { seen } = await mountPage('userA|sA1', { path: '/signin/reset' })
    expect(localStorage.key(0)).toBe(STALE_JWT_KEY)
    seedReaderState('art-a', 'Article A', '/w/art-a', 140)

    const currentSet = Storage.prototype.setItem
    let injected = false
    Storage.prototype.setItem = function (key: string, value: string) {
      currentSet.call(this, key, value)
      if (!injected && key === JWT_KEY && value === jwt('userA|sA2')) {
        injected = true
        storeRawSession('userA|sA9')
        seedReaderState('art-a9', 'Article A9', '/w/art-a9', 390)
      }
    }

    try {
      nextAction.push(
        async () => tokens('userA', 'sA2'),
        async () => null
      )
      expect(await seen.reset!.setNewPassword(details)).toBe('done')
    } finally {
      Storage.prototype.setItem = currentSet
    }

    expect(injected).toBe(true)
    expect(readingPlace.readPlaces().map((p) => p.articleId)).toContain(
      'art-a9'
    )
    expect(
      readingPlace.cookieIds(document.cookie, clearReading.OPENED_COOKIE)
    ).toContain('art-a9')
  })

  it('cross-tab replacement by a newer session of the same account (userA|sA9) before usePasswordReset checks storage preserves the newer session’s reading data', async () => {
    const { seen } = await mountPage('userA|sA1', { path: '/signin/reset' })
    seedReaderState('art-a', 'Article A', '/w/art-a', 100)

    // In a same-account reset, sessionStorageGuard blocks writing sA2 over sA1;
    // simulate Tab 2 replacing storage with a newer session sA9 right as reset
    // finishes, before usePasswordReset runs its pre-signOut check.
    const currentSet = Storage.prototype.setItem
    let injected = false
    Storage.prototype.setItem = function (key: string, value: string) {
      currentSet.call(this, key, value)
      if (!injected && key === JWT_KEY && value === jwt('userA|sA2')) {
        injected = true
        storeRawSession('userA|sA9')
        seedReaderState('art-a9', 'Article A9', '/w/art-a9', 380)
      }
    }

    try {
      nextAction.push(
        async () => tokens('userA', 'sA2'),
        async () => null
      )
      expect(await seen.reset!.setNewPassword(details)).toBe('done')
    } finally {
      Storage.prototype.setItem = currentSet
    }

    expect(injected).toBe(true)
    expect(readingPlace.readPlaces().map((p) => p.articleId)).toContain(
      'art-a9'
    )
    expect(
      readingPlace.cookieIds(document.cookie, clearReading.OPENED_COOKIE)
    ).toContain('art-a9')
  })

  it('cross-tab sign-out mid-reset with lagged storage event and new guest reading never clears the guest’s reading', async () => {
    const { seen } = await mountPage('userA|sA1', { path: '/signin/reset' })
    seedReaderState('art-a', 'Article A', '/w/art-a', 200)

    let resolveReset!: (value: unknown) => void
    const resetStarted = new Promise<void>((done) => {
      nextAction.push(
        () =>
          new Promise((resolve) => {
            resolveReset = resolve
            done()
          }),
        async () => null
      )
    })

    const resetPromise = seen.reset!.setNewPassword(details)
    await resetStarted

    // Tab 2 explicitly signed out userA (clearing storage & reading) and a
    // guest started reading Guest Article, BEFORE any storage event hit Tab 1.
    clearRawSession()
    clearReading.clearReadingPlaces('sign-out')
    seedReaderState('guest-mid', 'Guest Mid', '/w/guest-mid', 290)

    // Same-account reset answer arrives: sessionStorageGuard sees empty storage
    // and refuses writing userA|sA2, so storage stays empty and Guest Mid stays.
    resolveReset(tokens('userA', 'sA2'))
    const outcome = await resetPromise

    expect(
      outcome === 'done' ||
        (typeof outcome === 'object' && outcome?.uncertain === true)
    ).toBe(true)
    expect(storedPair()).toEqual([null, null])
    expect(readingPlace.readPlaces().map((p) => p.articleId)).toEqual([
      'guest-mid',
    ])
    expect(
      readingPlace.cookieIds(document.cookie, clearReading.OPENED_COOKIE)
    ).toEqual(['guest-mid'])
    expect(
      readingPlace.cookieIds(document.cookie, clearReading.FINISHED_COOKIE)
    ).toEqual(['guest-mid'])
  })
})

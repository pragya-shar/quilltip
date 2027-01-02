// @vitest-environment happy-dom
// The first place of an article waits a moment before it is stored, and a tab
// in the background can make it wait for long. Meanwhile the reader can sign
// out in another tab. Where the browser's store is full, that sign-out may find
// no room to say so, and a moment later it makes room itself: the old tab must
// not bring the reading history back then.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LineEngine } from '@/components/read/LineEngine'
import { READ_BODY_ID } from '@/components/read/readIds'
import { removePlace, restorePlace } from '@/components/shelf/places'
import { offerUndo, undoFromKey } from '@/components/shelf/undo'
import {
  FINISHED_COOKIE,
  stopReadingHere,
  stopReadingWhen,
} from '@/hooks/read/clearReading'
import {
  clearReadingPlaces,
  cookieIds,
  OPENED_COOKIE,
  READING_PLACE_KEY,
  readingGeneration,
  readPlaces,
} from '@/hooks/read/readingPlace'
import { clearVisits, visit, VISITS_KEY } from '@/hooks/read/visit'
import { readReadingProgress } from '@/lib/articles/readingProgress'
import { REMEMBERED_WALLET_PREFIX } from '@/lib/wallet/remembered-wallet'
import { clearBrowserReadingAtSignOut } from '@/shell/signOut/clearAtPress'
import { SIGNED_IN_MARKER } from '@/shell/signOut/state'

vi.mock('@/hooks/read/useResumedIntent', () => ({
  useResumedIntent: () => null,
  useResumedIntentWithAccount: () => null,
}))

const TOKEN = '__convexAuthJWT_httpsexampleconvexcloud'
const REFRESH = '__convexAuthRefreshToken_httpsexampleconvexcloud'
/** One of the retired tip records that a sign-out removes at the press. */
const OLD_TIP = 'quilltip:tip-basket:v2:one'
/** The wallet this browser remembers, which a sign-out removes at the press. */
const WALLET = REMEMBERED_WALLET_PREFIX + 'user-a'
const SIGN_OUT_MARK = 'quilltip:reading-sign-out:v1'
const RESET_MARK = 'quilltip:reading-reset:v1'
const HEIGHT = 4000

const jwt = (sub: string) =>
  `h.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.s`
const opened = () => cookieIds(document.cookie, OPENED_COOKIE)
const finished = () => cookieIds(document.cookie, FINISHED_COOKIE)
const placed = () => readPlaces().map((place) => place.articleId)

/**
 * `localStorage` with a limit, as browsers have one: a write that makes the
 * store larger than the limit throws, one that does not grow it never does, and
 * a removal always works.
 */
let limit = Infinity
/** Whatever gives up room, somebody else has taken it already. */
let taken = false
const real = globalThis.localStorage
const used = () => {
  let sum = 0
  for (let i = 0; i < real.length; i++) {
    const key = real.key(i)!
    sum += key.length + real.getItem(key)!.length
  }
  return sum
}
const limited = new Proxy(real, {
  get(target, name) {
    if (name === 'setItem')
      return (key: string, value: string) => {
        const old = real.getItem(key)
        const before = old === null ? 0 : key.length + old.length
        const after = key.length + value.length
        if (after > before && (taken || used() - before + after > limit))
          throw new DOMException('Full', 'QuotaExceededError')
        real.setItem(key, value)
      }
    const value = Reflect.get(target, name, target)
    return typeof value === 'function' ? value.bind(target) : value
  },
})
/** The store takes `room` more characters from now on, and no more. */
const full = (room = 0) => void (limit = used() + room)

let y = 0
let root: Root | null = null

/** One load of the article's page. */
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
  await act(async () => vi.advanceTimersByTimeAsync(60))
}
const leave = async () => {
  await act(async () => root?.unmount())
  root = null
}
/** The reader moves the article. Its place waits, and is not stored yet. */
const move = (to: number) =>
  act(async () => {
    window.dispatchEvent(new Event('wheel'))
    y = to
    window.dispatchEvent(new Event('scroll'))
  })
/** What ends the wait: its time is over, or the page goes. */
const ends = {
  'the wait is over': () =>
    act(async () => void (await vi.advanceTimersByTimeAsync(200))),
  'the page goes': () =>
    act(async () => void window.dispatchEvent(new Event('pagehide'))),
}
const ENDS = Object.keys(ends) as (keyof typeof ends)[]
async function readOn(to: number) {
  await move(to)
  await ends['the page goes']()
}

function emptyHistory() {
  expect(readPlaces()).toEqual([])
  expect(readReadingProgress()).toEqual([])
  expect(opened()).toEqual([])
  expect(finished()).toEqual([])
}

const signedInAs = (sub: string) => {
  localStorage.setItem(TOKEN, jwt(sub))
  localStorage.setItem(REFRESH, `${sub}-refresh`)
}

/** Another tab: its own copy of the code, and its own session store. */
async function otherTab() {
  vi.resetModules()
  const session = await import('@/shell/signOut/session')
  const clear = await import('@/shell/signOut/clearAtPress')
  const device = await import('@/shell/signOut/thisDevice')
  const apart = <T>(run: () => T): T => {
    const visits = sessionStorage.getItem(VISITS_KEY)
    try {
      return run()
    } finally {
      if (visits !== null) sessionStorage.setItem(VISITS_KEY, visits)
    }
  }
  return {
    clear: (continuing = false) =>
      apart(() => clear.clearBrowserReadingAtSignOut(null, { continuing })),
    /** The confirmed press. The server answers when `answer` is called, and
     * the auth library then removes the sign-in it still finds. */
    press(sub = 'user-a|s1') {
      let answer!: () => void
      const server = new Promise<void>((done) => (answer = done))
      const ended = apart(() =>
        session.signOutEverywhere(
          async () => {
            await server
            if (localStorage.getItem(TOKEN) !== jwt(sub)) return
            localStorage.removeItem(TOKEN)
            localStorage.removeItem(REFRESH)
          },
          'user-a',
          localStorage,
          async () => {},
          () => {}
        )
      )
      return { answer, ended }
    },
    /** The same press where the sign-out's own code did not load. */
    endHere() {
      let answer!: () => void
      const server = new Promise<void>((done) => (answer = done))
      const ended = apart(() =>
        device.endOnThisDevice(async () => {
          await server
          if (localStorage.getItem(TOKEN) !== jwt('user-a|s1')) return
          localStorage.removeItem(TOKEN)
          localStorage.removeItem(REFRESH)
        })
      )
      return { answer, ended }
    },
  }
}
const WAYS = ['press', 'endHere'] as const
/** Past every limit of a sign-out whose server does not answer. */
const noAnswer = () => act(async () => vi.advanceTimersByTimeAsync(60_000))

beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  limit = Infinity
  real.clear()
  sessionStorage.clear()
  vi.stubGlobal('localStorage', limited)
  clearReadingPlaces()
  clearVisits()
  // A browser with no reading history and no mark of a clear.
  real.clear()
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
  vi.spyOn(window.location, 'replace').mockImplementation(() => {})
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
})
afterEach(async () => {
  limit = Infinity
  taken = false
  stopReadingWhen(null)
  await leave()
  // A sign-out that a case left without an answer ends with the case, and then
  // its page goes: what it still does at that moment is not for the next case.
  await noAnswer()
  window.dispatchEvent(new Event('pagehide'))
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

describe('a first place that waits while another tab signs out with a full store', () => {
  it.each(ENDS)(
    'does not come back once the press has made room (%s)',
    async (end) => {
      const other = await otherTab()
      signedInAs('user-a|s1')
      localStorage.setItem(OLD_TIP, 'x'.repeat(600))
      await load()
      await move(1200)
      expect(placed()).toEqual([])
      full()
      const { answer, ended } = other.press()
      // The press itself has removed the old tip record.
      expect(limit - used()).toBeGreaterThan(400)
      await ends[end]()
      emptyHistory()
      answer()
      expect(await ended).toBe('confirmed')
      await readOn(2200)
      await readOn(3600)
      emptyHistory()
    }
  )

  it.each(ENDS)(
    'does not come back once the sign-in is gone (%s)',
    async (end) => {
      const other = await otherTab()
      signedInAs('user-a|s1')
      localStorage.setItem('unrelated', 'x'.repeat(600))
      await load()
      await move(1200)
      full()
      const { answer, ended } = other.press()
      answer()
      expect(await ended).toBe('confirmed')
      expect(localStorage.getItem(TOKEN)).toBeNull()
      // Another tab of the same site gives up more.
      localStorage.removeItem('unrelated')
      await ends[end]()
      emptyHistory()
      await readOn(2200)
      await readOn(3600)
      emptyHistory()
    }
  )

  it.each(WAYS.flatMap((way) => ENDS.map((end) => [way, end] as const)))(
    'does not come back while the server gives no answer, nor after (%s, %s)',
    async (way, end) => {
      const other = await otherTab()
      signedInAs('user-a|s1')
      localStorage.setItem('unrelated', 'x'.repeat(600))
      await load()
      await move(1200)
      full()
      const { ended } = other[way]()
      localStorage.removeItem('unrelated')
      await ends[end]()
      emptyHistory()
      await noAnswer()
      expect(await ended).toBe(way === 'press' ? 'this-device' : true)
      await readOn(2200)
      emptyHistory()
    }
  )

  it.each(ENDS)(
    'does not come back when another account takes over (%s)',
    async (end) => {
      const other = await otherTab()
      localStorage.setItem('unrelated', 'x'.repeat(600))
      await load()
      await move(1200)
      full()
      other.clear(true)
      localStorage.removeItem('unrelated')
      await ends[end]()
      emptyHistory()
    }
  )

  // 26 characters take the one mark for the first time, 29 the other, 55 both.
  it.each([0, 25, 26, 28, 29, 54, 55])(
    'leaves nothing with room for %i characters, before or after the move',
    async (room) => {
      for (const moved of ['before', 'after']) {
        limit = Infinity
        real.clear()
        const other = await otherTab()
        signedInAs('user-a|s1')
        localStorage.setItem('unrelated', 'x'.repeat(600))
        history.replaceState({ __NA: true }, '', '/kim/lamp')
        await load()
        if (moved === 'before') await move(1200)
        full(room)
        if (moved === 'after') await move(1200)
        const { answer, ended } = other.press()
        answer()
        await ended
        localStorage.removeItem('unrelated')
        await ends['the page goes']()
        emptyHistory()
        await readOn(2200)
        emptyHistory()
        await leave()
      }
    }
  )

  it('an article that loaded again after a clear does not name itself once more', async () => {
    const other = await otherTab()
    signedInAs('user-a|s1')
    localStorage.setItem('unrelated', 'x'.repeat(600))
    await load()
    await leave()
    clearReadingPlaces()
    await load()
    emptyHistory()
    full()
    await move(1200)
    other.press()
    await ends['the page goes']()
    emptyHistory()
  })

  it('puts no offset of its own beside the place of the next reader', async () => {
    localStorage.setItem('unrelated', 'x'.repeat(600))
    await load()
    full()
    await move(1200)
    limit = Infinity
    const next = {
      articleId: 'lamp',
      href: '/kim/lamp',
      title: 'The lamp',
      sentence: 'It was late.',
      percent: 0.3,
      updatedAt: 5,
      finished: false,
    }
    localStorage.setItem(READING_PLACE_KEY, JSON.stringify([next]))
    await ends['the page goes']()
    expect(readPlaces()).toEqual([next])
    expect(readReadingProgress()).toEqual([])
  })

  it('a mark that grows by a digit is no way back either', async () => {
    const other = await otherTab()
    signedInAs('user-a|s1')
    localStorage.setItem(RESET_MARK, '9')
    localStorage.setItem(SIGN_OUT_MARK, '9')
    localStorage.setItem('unrelated', 'x'.repeat(600))
    await load()
    await move(1200)
    full()
    other.clear()
    expect(readingGeneration()).toBe(10)
    localStorage.removeItem('unrelated')
    await readOn(2200)
    emptyHistory()
  })
})

// The mark of a sign-out is as long as the count of all clears. An empty list
// gives up 30 characters: 28 and two digits. So from the hundredth clear on,
// the whole count does not fit beside a full store.
const CLEARS = [99, 999]
describe('the first sign-out after many clears of the reading history', () => {
  /** A reader with that many clears, an empty list and a full store. */
  async function afterClears(count: number, room = 0) {
    const other = await otherTab()
    signedInAs('user-a|s1')
    localStorage.setItem(RESET_MARK, String(count))
    localStorage.setItem(READING_PLACE_KEY, '[]')
    localStorage.setItem('unrelated', 'x'.repeat(600))
    await load()
    return { other, fill: () => full(room) }
  }
  const cases = CLEARS.flatMap((count) =>
    ENDS.map((end) => [count, end] as const)
  )

  it.each(cases)(
    'ends the wait of a first place (%i, %s)',
    async (count, end) => {
      const { other, fill } = await afterClears(count)
      await move(1200)
      fill()
      other.press()
      // Another page of the site gives up room, and the sign-in is still there.
      localStorage.removeItem('unrelated')
      await ends[end]()
      emptyHistory()
      expect(readingGeneration()).toBeGreaterThan(count)
    }
  )

  it.each(cases)(
    'stops the old tab at the press, also for what is read next (%i, %s)',
    async (count, end) => {
      const { other, fill } = await afterClears(count)
      await move(1200)
      fill()
      const { ended } = other.press()
      localStorage.removeItem('unrelated')
      await ends[end]()
      await readOn(2200)
      emptyHistory()
      await noAnswer()
      expect(await ended).toBe('this-device')
      await readOn(3000)
      emptyHistory()
    }
  )

  it.each(CLEARS.flatMap((count) => [0, 1, 2, 3].map((room) => [count, room])))(
    'stops a tab that had not moved (%i, room for %i characters)',
    async (count, room) => {
      const { other, fill } = await afterClears(count!, room)
      fill()
      other.press()
      localStorage.removeItem('unrelated')
      await readOn(1200)
      await readOn(2200)
      emptyHistory()
    }
  )

  it.each(CLEARS)(
    'stops the old tab when another account takes over (%i)',
    async (count) => {
      const { other, fill } = await afterClears(count)
      await move(1200)
      fill()
      other.clear(true)
      localStorage.removeItem('unrelated')
      await readOn(2200)
      await readOn(3000)
      emptyHistory()
    }
  )

  it.each(CLEARS)(
    'the page that goes on after a sign-in still saves (%i)',
    async (count) => {
      const { fill } = await afterClears(count)
      fill()
      clearBrowserReadingAtSignOut(null, { continuing: true })
      localStorage.removeItem('unrelated')
      await readOn(1200)
      await readOn(2200)
      expect(placed()).toEqual(['lamp'])
    }
  )

  it('each later sign-out changes the mark again, with no list to give up', async () => {
    const other = await otherTab()
    localStorage.setItem(RESET_MARK, '100')
    localStorage.setItem(SIGN_OUT_MARK, '1')
    localStorage.setItem('unrelated', 'x'.repeat(600))
    for (const generation of [101, 102]) {
      limit = Infinity
      await load()
      full()
      other.clear()
      expect(readingGeneration()).toBe(generation)
      limit = Infinity
      await readOn(1200)
      await readOn(2200)
      emptyHistory()
      await leave()
    }
  })

  it.each(CLEARS)(
    'a store that takes nothing keeps its marks (%i)',
    async (count) => {
      const { other, fill } = await afterClears(count)
      localStorage.removeItem(READING_PLACE_KEY)
      fill()
      const { answer, ended } = other.press()
      expect(localStorage.getItem(RESET_MARK)).toBe(String(count))
      expect(localStorage.getItem(SIGN_OUT_MARK)).toBeNull()
      // The sign-in gives up its room, and the sign-out tries again.
      answer()
      await ended
      localStorage.removeItem('unrelated')
      await readOn(1200)
      await readOn(2200)
      emptyHistory()
    }
  )

  it.each(CLEARS)(
    'Undo in an old tab puts nothing back (%i)',
    async (count) => {
      const { other, fill } = await afterClears(count)
      await readOn(1200)
      const removed = removePlace('lamp')!
      offerUndo({
        reading: true,
        title: 'Removed',
        description: 'The lamp',
        undo: () => restorePlace(removed),
      })
      fill()
      other.press()
      localStorage.removeItem('unrelated')
      // A guest's article has a list of its own again.
      localStorage.setItem(READING_PLACE_KEY, '[]')
      undoFromKey(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true }))
      emptyHistory()
    }
  )

  it.each(CLEARS)('a newer account keeps its place (%i)', async (count) => {
    const { other, fill } = await afterClears(count)
    await leave()
    fill()
    const { answer, ended } = other.press()
    limit = Infinity
    signedInAs('user-b|s2')
    await load('door')
    await readOn(1300)
    const generation = readingGeneration()
    answer()
    await ended
    await readOn(2300)
    expect(placed()).toEqual(['door'])
    expect(opened()).toEqual(['door'])
    expect(readingGeneration()).toBe(generation)
  })
})

describe('the tab where the reader has not moved yet', () => {
  it.each(WAYS)(
    'stays stopped from the press on, which made the room itself (%s)',
    async (way) => {
      const other = await otherTab()
      signedInAs('user-a|s1')
      localStorage.setItem(WALLET, 'x'.repeat(600))
      await load()
      full()
      const { answer, ended } = other[way]()
      expect(limit - used()).toBeGreaterThan(400)
      // The server has not answered yet.
      await readOn(1200)
      emptyHistory()
      answer()
      await ended
      await readOn(2200)
      emptyHistory()
    }
  )

  it.each(WAYS)(
    'stays stopped once the sign-in is gone, which made the room (%s)',
    async (way) => {
      const other = await otherTab()
      signedInAs('user-a|s1')
      await load()
      full()
      const { answer, ended } = other[way]()
      expect(localStorage.getItem(SIGN_OUT_MARK)).toBeNull()
      answer()
      await ended
      expect(localStorage.getItem(SIGN_OUT_MARK)).not.toBeNull()
      limit = Infinity
      await readOn(1200)
      await readOn(2200)
      emptyHistory()
    }
  )

  it('takes a real move where that sign-out could not be confirmed', async () => {
    signedInAs('user-a|s1')
    const other = await otherTab()
    await load()
    full()
    const { ended } = other.press()
    const keep = vi.spyOn(real, 'removeItem').mockImplementation(() => {
      throw new DOMException('Blocked', 'SecurityError')
    })
    await noAnswer()
    expect(await ended).toBe('unverified')
    keep.mockRestore()
    expect(localStorage.getItem(TOKEN)).toBe(jwt('user-a|s1'))
    limit = Infinity
    await readOn(1200)
    expect(placed()).toEqual(['lamp'])
  })
})

// Nothing was told: the store had no list to give up and no room for a mark.
// Later another page of the site gives up room, and the sign-out still waits.
// No page here mounts the shell's own watch (shell/SignOutWatch.tsx): where its
// cleanup matters, the case calls it (`settleSignedOut`).
describe('a sign-out that could tell nothing at the press', () => {
  /** Who holds the lock that a token refresh takes. */
  let refreshing: Promise<void> | null = null
  const original = Object.getOwnPropertyDescriptor(navigator, 'locks')
  beforeEach(() => {
    refreshing = null
    Object.defineProperty(navigator, 'locks', {
      configurable: true,
      value: {
        request: async (
          name: string,
          options: unknown,
          run?: () => unknown
        ) => {
          const work = (run ?? options) as () => unknown
          if (name === '__convexAuthRefreshToken') await refreshing
          return work()
        },
      },
    })
  })
  afterEach(() => {
    if (original) Object.defineProperty(navigator, 'locks', original)
    else Reflect.deleteProperty(navigator, 'locks')
  })
  const turns = () => act(async () => vi.advanceTimersByTimeAsync(0))

  /** What another tab hears of a change to the store. */
  const heard = (
    key: string,
    oldValue: string | null,
    newValue: string | null
  ) =>
    act(async () => {
      window.dispatchEvent(
        new StorageEvent('storage', { key, oldValue, newValue })
      )
    })
  async function giveUpRoom() {
    const old = localStorage.getItem('unrelated')
    localStorage.removeItem('unrelated')
    await heard('unrelated', old, null)
  }

  /** An old article, a full store with no list, and the press elsewhere. */
  async function pressed(way: (typeof WAYS)[number]) {
    const other = await otherTab()
    signedInAs('user-a|s1')
    localStorage.setItem('unrelated', 'x'.repeat(600))
    await load()
    full()
    const press = other[way]()
    expect(localStorage.getItem(SIGN_OUT_MARK)).toBeNull()
    expect(localStorage.getItem(SIGNED_IN_MARKER)).toBeNull()
    return press
  }

  /** Another person signs in, in a tab of their own, by the real entry. */
  async function signsIn(sub: string) {
    vi.resetModules()
    const { enter } = await import('@/lib/auth/accountMove')
    const gate = {
      url: 'https://example.convex.cloud',
      retired: false,
      bound: null,
      settleSignInQueue: [] as ((res: unknown) => Promise<unknown>)[],
    }
    const signIn = async () => {
      const settle = gate.settleSignInQueue.shift()!
      const answer = { token: jwt(sub), refreshToken: `${sub}-refresh` }
      const kept = (await settle({ tokens: answer })) as { tokens?: unknown }
      if (!kept.tokens) return { signingIn: false }
      localStorage.setItem(TOKEN, answer.token)
      localStorage.setItem(REFRESH, answer.refreshToken)
      return { signingIn: true }
    }
    const visits = sessionStorage.getItem(VISITS_KEY)
    history.replaceState({ __NA: true }, '', '/signin')
    const entered = enter(gate as never, signIn, 'password', {
      flow: 'signIn',
    } as never)
    history.replaceState({ __NA: true }, '', '/kim/lamp')
    await act(async () => void (await entered))
    if (visits !== null) sessionStorage.setItem(VISITS_KEY, visits)
    expect(localStorage.getItem(TOKEN)).toBe(jwt(sub))
  }

  it.each(WAYS.flatMap((way) => ENDS.map((end) => [way, end] as const)))(
    'stops the old tab once there is room, while the server is silent (%s, %s)',
    async (way, end) => {
      await pressed(way)
      await giveUpRoom()
      await move(1200)
      await ends[end]()
      emptyHistory()
      await readOn(2200)
      emptyHistory()
    }
  )

  it.each(WAYS)(
    'leaves nothing for a newer account where the marker never fitted (%s)',
    async (way) => {
      const { answer, ended } = await pressed(way)
      await giveUpRoom()
      await readOn(1200)
      let done!: () => void
      refreshing = new Promise((free) => (done = free))
      answer()
      await turns()
      expect(localStorage.getItem(TOKEN)).toBeNull()
      await signsIn('user-b|s2')
      await readOn(2200)
      emptyHistory()
      done()
      await ended
      await readOn(3000)
      emptyHistory()
      expect(localStorage.getItem(TOKEN)).toBe(jwt('user-b|s2'))
    }
  )

  it.each(WAYS)(
    'nor where another tab has settled the sign-out and taken the marker (%s)',
    async (way) => {
      const other = await otherTab()
      signedInAs('user-a|s1')
      localStorage.setItem(SIGNED_IN_MARKER, '1')
      localStorage.setItem('unrelated', 'x'.repeat(600))
      await load()
      full()
      const { answer, ended } = other[way]()
      expect(localStorage.getItem(SIGN_OUT_MARK)).toBeNull()
      let done!: () => void
      refreshing = new Promise((free) => (done = free))
      answer()
      await turns()
      vi.resetModules()
      const third = await import('@/shell/signOut/session')
      const visits = sessionStorage.getItem(VISITS_KEY)
      await act(async () => void (await third.settleSignedOut(localStorage)))
      if (visits !== null) sessionStorage.setItem(VISITS_KEY, visits)
      expect(localStorage.getItem(SIGNED_IN_MARKER)).toBeNull()
      // The old page waits for its reload, and the reader is still there.
      await giveUpRoom()
      await readOn(1200)
      await readOn(2200)
      await signsIn('user-b|s2')
      emptyHistory()
      done()
      await ended
      emptyHistory()
    }
  )

  it.each(WAYS)(
    'takes back a place that the old tab stored in between, and stops it (%s)',
    async (way) => {
      await pressed(way)
      localStorage.removeItem('unrelated')
      await move(1200)
      await ends['the wait is over']()
      expect(placed()).toEqual(['lamp'])
      await heard(
        READING_PLACE_KEY,
        null,
        localStorage.getItem(READING_PLACE_KEY)
      )
      emptyHistory()
      await readOn(2200)
      emptyHistory()
    }
  )

  it.each(WAYS)(
    'tells as it ends on this device, with no answer (%s)',
    async (way) => {
      const { ended } = await pressed(way)
      await noAnswer()
      await ended
      expect(localStorage.getItem(TOKEN)).toBeNull()
      expect(localStorage.getItem(SIGN_OUT_MARK)).not.toBeNull()
      limit = Infinity
      await readOn(1200)
      await readOn(2200)
      emptyHistory()
    }
  )

  it.each(WAYS)('tells as its own page goes (%s)', async (way) => {
    await pressed(way)
    localStorage.removeItem('unrelated')
    await readOn(1200)
    emptyHistory()
    await readOn(2200)
    emptyHistory()
  })

  it.each(WAYS)(
    'goes on trying while that sign-in is renewed (%s)',
    async (way) => {
      await pressed(way)
      const old = localStorage.getItem(TOKEN)!
      real.setItem(TOKEN, old.slice(0, -1))
      await heard(TOKEN, old, old.slice(0, -1))
      await giveUpRoom()
      await readOn(1200)
      emptyHistory()
    }
  )

  it.each(WAYS)(
    'tries ten times at most before the answer (%s)',
    async (way) => {
      const { answer, ended } = await pressed(way)
      await leave()
      const removed = vi.spyOn(real, 'removeItem')
      const tries = () =>
        removed.mock.calls.filter(([key]) => key === READING_PLACE_KEY).length
      await heard('longer now', 'x', 'xx')
      expect(tries()).toBe(0)
      for (let i = 0; i < 30; i++) await heard('shorter now', 'xx', 'x')
      expect(tries()).toBe(10)
      expect(localStorage.getItem(SIGN_OUT_MARK)).toBeNull()
      // And once as the sign-in goes, which makes the room.
      answer()
      await ended
      expect(tries()).toBe(11)
      expect(localStorage.getItem(SIGN_OUT_MARK)).not.toBeNull()
    }
  )

  /** As many events without room as it takes: no more tries before the answer. */
  async function triesInVain() {
    for (let i = 0; i < 10; i++) await heard('shorter now', 'xx', 'x')
    expect(localStorage.getItem(SIGN_OUT_MARK)).toBeNull()
  }

  it.each(WAYS)(
    'after ten vain tries only the last one is left, as the sign-in goes (%s)',
    async (way) => {
      const { answer, ended } = await pressed(way)
      await triesInVain()
      // There is room now, and the old tab stores its place. Nobody tries.
      await giveUpRoom()
      await readOn(1200)
      await heard(
        READING_PLACE_KEY,
        null,
        localStorage.getItem(READING_PLACE_KEY)
      )
      expect(placed()).toEqual(['lamp'])
      expect(localStorage.getItem(SIGN_OUT_MARK)).toBeNull()
      answer()
      await ended
      expect(localStorage.getItem(SIGN_OUT_MARK)).not.toBeNull()
      emptyHistory()
      await readOn(2200)
      emptyHistory()
    }
  )

  /** What another person reads after this, with all the room they need. Their
   * page stays: the tabs share one window here, and a page that goes would be
   * the page of the sign-out too. */
  async function readsTheDoor() {
    limit = Infinity
    taken = false
    await leave()
    await load('door')
    await move(1300)
    await ends['the wait is over']()
    expect(placed()).toEqual(['door'])
    return readingGeneration()
  }
  async function everyEvent() {
    await heard('unrelated', 'x'.repeat(600), null)
    await heard(
      READING_PLACE_KEY,
      '[]',
      localStorage.getItem(READING_PLACE_KEY)
    )
    await heard(RESET_MARK, null, localStorage.getItem(RESET_MARK))
    await ends['the page goes']()
  }
  function theDoorStays(generation: number) {
    expect(placed()).toEqual(['door'])
    expect(opened()).toEqual(['door'])
    expect(readReadingProgress().map(({ id }) => id)).toEqual(['door'])
    expect(readingGeneration()).toBe(generation)
  }

  it.each(
    WAYS.flatMap((way) =>
      ['heard of', 'not heard of'].map((how) => [way, how] as const)
    )
  )(
    'clears nothing of a newer account that signed in before the answer (%s, %s)',
    async (way, how) => {
      const { answer, ended } = await pressed(way)
      limit = Infinity
      signedInAs('user-b|s2')
      const generation = await readsTheDoor()
      if (how === 'heard of') await everyEvent()
      theDoorStays(generation)
      answer()
      await ended
      await everyEvent()
      theDoorStays(generation)
      await readOn(2300)
      expect(readPlaces()[0]!.percent).toBeGreaterThan(0.5)
    }
  )

  it.each(WAYS)(
    'clears nothing of a guest once another tab has ended that sign-in (%s)',
    async (way) => {
      const { answer, ended } = await pressed(way)
      const old = localStorage.getItem(TOKEN)
      localStorage.removeItem(TOKEN)
      localStorage.removeItem(REFRESH)
      await heard(TOKEN, old, null)
      const generation = await readsTheDoor()
      answer()
      await ended
      await everyEvent()
      theDoorStays(generation)
    }
  )

  it.each(WAYS)(
    'nor once another tab has ended it after ten vain tries (%s)',
    async (way) => {
      const { answer, ended } = await pressed(way)
      await triesInVain()
      const old = localStorage.getItem(TOKEN)
      localStorage.removeItem(TOKEN)
      localStorage.removeItem(REFRESH)
      await heard(TOKEN, old, null)
      const generation = await readsTheDoor()
      answer()
      await ended
      await everyEvent()
      theDoorStays(generation)
    }
  )

  it.each(WAYS)(
    'nor where it has not heard of that end, and no server answers (%s)',
    async (way) => {
      const { ended } = await pressed(way)
      // No storage event: a page that slept can wake with its timer first.
      localStorage.removeItem(TOKEN)
      localStorage.removeItem(REFRESH)
      const generation = await readsTheDoor()
      await noAnswer()
      await ended
      await everyEvent()
      theDoorStays(generation)
    }
  )

  /** No server answers, and the page then waits for the lock. */
  async function waitsForTheLock(way: (typeof WAYS)[number]) {
    const press = await pressed(way)
    let done!: () => void
    refreshing = new Promise((free) => (done = free))
    await noAnswer()
    expect(localStorage.getItem(TOKEN)).not.toBeNull()
    expect(localStorage.getItem(SIGN_OUT_MARK)).toBeNull()
    return { ...press, done }
  }

  it.each(WAYS)(
    'nor where that end comes during the wait for the lock, with no answer (%s)',
    async (way) => {
      const { ended, done } = await waitsForTheLock(way)
      localStorage.removeItem(TOKEN)
      localStorage.removeItem(REFRESH)
      const generation = await readsTheDoor()
      done()
      await ended
      await everyEvent()
      theDoorStays(generation)
    }
  )

  it.each(WAYS)(
    'nor where that end came before, and the answer comes during that wait (%s)',
    async (way) => {
      const { answer, ended } = await pressed(way)
      let done!: () => void
      refreshing = new Promise((free) => (done = free))
      localStorage.removeItem(TOKEN)
      localStorage.removeItem(REFRESH)
      const generation = await readsTheDoor()
      await noAnswer()
      answer()
      await turns()
      theDoorStays(generation)
      done()
      await ended
      await everyEvent()
      theDoorStays(generation)
    }
  )

  it.each(WAYS)(
    'tells at an answer that comes late, during the wait for the lock (%s)',
    async (way) => {
      const { answer, ended, done } = await waitsForTheLock(way)
      answer()
      await turns()
      expect(localStorage.getItem(TOKEN)).toBeNull()
      expect(localStorage.getItem(SIGN_OUT_MARK)).not.toBeNull()
      done()
      await ended
      expect(localStorage.getItem(SIGN_OUT_MARK)).not.toBeNull()
      limit = Infinity
      await readOn(1200)
      await readOn(2200)
      emptyHistory()
    }
  )

  it.each(
    WAYS.flatMap((way) =>
      ['told', 'not told'].map((how) => [way, how] as const)
    )
  )(
    'clears nothing of a guest who reads after such a late answer (%s, %s)',
    async (way, how) => {
      const { answer, ended, done } = await waitsForTheLock(way)
      taken = how === 'not told'
      answer()
      await turns()
      expect(localStorage.getItem(TOKEN)).toBeNull()
      const generation = await readsTheDoor()
      done()
      await ended
      await everyEvent()
      theDoorStays(generation)
    }
  )

  it.each(
    WAYS.flatMap((way) =>
      ['told', 'not told'].map((how) => [way, how] as const)
    )
  )(
    'clears nothing of a guest who reads during the wait for the lock (%s, %s)',
    async (way, how) => {
      const { answer, ended } = await pressed(way)
      taken = how === 'not told'
      let done!: () => void
      refreshing = new Promise((free) => (done = free))
      answer()
      await turns()
      const generation = await readsTheDoor()
      if (how === 'told') await everyEvent()
      done()
      await ended
      await everyEvent()
      theDoorStays(generation)
    }
  )

  it.each(WAYS)(
    'tries no more after its end, where it never found room (%s)',
    async (way) => {
      const { answer, ended } = await pressed(way)
      taken = true
      answer()
      await ended
      expect(localStorage.getItem(SIGN_OUT_MARK)).toBeNull()
      const generation = await readsTheDoor()
      await everyEvent()
      await noAnswer()
      await everyEvent()
      theDoorStays(generation)
      await readOn(2300)
      expect(readPlaces()[0]!.percent).toBeGreaterThan(0.5)
    }
  )

  it.each(WAYS)(
    'clears nothing of a guest where no sign-in was stored at the press (%s)',
    async (way) => {
      const other = await otherTab()
      localStorage.setItem('unrelated', 'x'.repeat(600))
      await load()
      full()
      const { answer, ended } = other[way]()
      const generation = await readsTheDoor()
      answer()
      await ended
      await everyEvent()
      theDoorStays(generation)
    }
  )

  it.each(WAYS)(
    'nor after one that could not be confirmed (%s)',
    async (way) => {
      const { ended } = await pressed(way)
      const keep = vi.spyOn(real, 'removeItem').mockImplementation(() => {
        throw new DOMException('Blocked', 'SecurityError')
      })
      await noAnswer()
      expect(await ended).toBe(way === 'press' ? 'unverified' : false)
      keep.mockRestore()
      limit = Infinity
      await readOn(1200)
      const generation = readingGeneration()
      await everyEvent()
      expect(placed()).toEqual(['lamp'])
      expect(readingGeneration()).toBe(generation)
    }
  )

  it.each(WAYS)(
    'clears once and no more where the press has told all tabs (%s)',
    async (way) => {
      const other = await otherTab()
      signedInAs('user-a|s1')
      const generation = readingGeneration()
      const { answer, ended } = other[way]()
      expect(readingGeneration()).toBe(generation + 1)
      answer()
      await ended
      expect(readingGeneration()).toBe(generation + 1)
    }
  )

  it.each(WAYS)(
    'asks the store for nothing where the press has told all tabs (%s)',
    async (way) => {
      const other = await otherTab()
      signedInAs('user-a|s1')
      other[way]()
      expect(localStorage.getItem(SIGN_OUT_MARK)).not.toBeNull()
      const asked = (['getItem', 'setItem', 'removeItem', 'key'] as const).map(
        (name) => vi.spyOn(real, name)
      )
      await heard('unrelated', 'x', null)
      await heard(READING_PLACE_KEY, null, '[]')
      for (const spy of asked) expect(spy).not.toHaveBeenCalled()
    }
  )
})

describe('Undo in an old tab', () => {
  it.each([0, 26, 29])(
    'puts nothing back after a sign-out with room for %i characters',
    async (room) => {
      const other = await otherTab()
      signedInAs('user-a|s1')
      await load()
      await readOn(1200)
      expect(placed()).toEqual(['lamp'])
      const removed = removePlace('lamp')!
      offerUndo({
        reading: true,
        title: 'Removed',
        description: 'The lamp',
        undo: () => restorePlace(removed),
      })
      full(room)
      const { answer, ended } = other.press()
      answer()
      await ended
      limit = Infinity
      undoFromKey(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true }))
      emptyHistory()
    }
  )

  it('still works where nobody signed out', async () => {
    await load()
    await readOn(1200)
    const removed = removePlace('lamp')!
    offerUndo({
      reading: true,
      title: 'Removed',
      description: 'The lamp',
      undo: () => restorePlace(removed),
    })
    undoFromKey(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true }))
    expect(placed()).toEqual(['lamp'])
  })
})

describe('what the next reader keeps', () => {
  it.each(WAYS)(
    'a newer account’s place and sign-in stay when the earlier sign-out ends (%s)',
    async (way) => {
      const other = await otherTab()
      signedInAs('user-a|s1')
      full()
      const { answer, ended } = other[way]()
      // The store has room again, and another reader signs in meanwhile.
      limit = Infinity
      signedInAs('user-b|s2')
      await load('door')
      await readOn(1300)
      expect(placed()).toEqual(['door'])
      const generation = readingGeneration()
      answer()
      await ended
      expect(localStorage.getItem(TOKEN)).toBe(jwt('user-b|s2'))
      expect(placed()).toEqual(['door'])
      expect(opened()).toEqual(['door'])
      expect(readingGeneration()).toBe(generation)
      await readOn(2300)
      expect(readPlaces()[0]?.percent).toBeGreaterThan(0.5)
    }
  )

  it.each(WAYS)(
    'a sign-out that had room for its mark clears at the press only (%s)',
    async (way) => {
      const other = await otherTab()
      signedInAs('user-a|s1')
      const { answer, ended } = other[way]()
      // An article that opens after the press, before the server answers.
      await load('door')
      await readOn(1300)
      answer()
      await ended
      expect(placed()).toEqual(['door'])
      await readOn(2300)
      expect(readPlaces()[0]?.percent).toBeGreaterThan(0.5)
    }
  )

  it('a guest who opens an article after the sign-out keeps the first place', async () => {
    const other = await otherTab()
    signedInAs('user-a|s1')
    full()
    const { answer, ended } = other.press()
    answer()
    await ended
    limit = Infinity
    await load('door')
    await move(1300)
    await ends['the wait is over']()
    expect(placed()).toEqual(['door'])
    expect(opened()).toEqual(['door'])
  })

  it.each(ENDS)(
    'a guest’s first place is stored as before (%s)',
    async (end) => {
      await load()
      await move(1200)
      // It waits still, and the list shows nothing of it.
      expect(readPlaces()).toEqual([])
      await ends[end]()
      expect(placed()).toEqual(['lamp'])
      expect(readReadingProgress().map((entry) => entry.id)).toEqual(['lamp'])
    }
  )

  it('a guest with a full store reads on, and the next move after there is room is kept', async () => {
    localStorage.setItem('unrelated', 'x'.repeat(600))
    await load()
    full()
    await readOn(1200)
    expect(readPlaces()).toEqual([])
    // Back and a reload of this visit still know the place.
    expect(visit()?.place?.ratio).toBeGreaterThan(0)
    localStorage.removeItem('unrelated')
    await readOn(2200)
    expect(placed()).toEqual(['lamp'])
  })
})

describe('the same tab', () => {
  it('a sign-out with a full store stops its own article', async () => {
    localStorage.setItem('unrelated', 'x'.repeat(600))
    await load()
    await move(1200)
    full()
    clearBrowserReadingAtSignOut()
    localStorage.removeItem('unrelated')
    await ends['the wait is over']()
    await readOn(2200)
    emptyHistory()
  })

  it('Clear reading history ends the wait, and the reader can go on here', async () => {
    localStorage.setItem('unrelated', 'x'.repeat(600))
    await load()
    await move(1200)
    full()
    expect(clearReadingPlaces()).toBe(true)
    clearVisits()
    localStorage.removeItem('unrelated')
    await ends['the wait is over']()
    emptyHistory()
    await readOn(2200)
    expect(placed()).toEqual(['lamp'])
  })

  it('a place that waits after Clear reading history ends with a sign-out too', async () => {
    const other = await otherTab()
    signedInAs('user-a|s1')
    localStorage.setItem('unrelated', 'x'.repeat(600))
    await load()
    await readOn(1200)
    clearReadingPlaces()
    clearVisits()
    real.removeItem(RESET_MARK)
    await readOn(1600)
    clearReadingPlaces()
    await move(2200)
    full()
    other.press()
    localStorage.removeItem('unrelated')
    await ends['the page goes']()
    emptyHistory()
  })

  it('an empty list is no history', async () => {
    await load()
    await move(1200)
    // Shelf offers to clear the history by this very text.
    expect(localStorage.getItem(READING_PLACE_KEY) ?? '[]').toBe('[]')
  })
})

describe('a page that ends its own reading, in memory only', () => {
  const store = () =>
    JSON.stringify([Object.entries({ ...real }).sort(), opened(), finished()])
  const noPlace = () => {
    expect(readPlaces()).toEqual([])
    expect(readReadingProgress()).toEqual([])
  }

  it.each(ENDS)('keeps a place that waits from the store (%s)', async (end) => {
    await load()
    await move(1200)
    full()
    const before = store()
    expect(before).toContain(READING_PLACE_KEY)
    stopReadingHere()
    limit = Infinity
    await ends[end]()
    await readOn(2200)
    noPlace()
    expect(store()).toBe(before)
  })

  it.each(ENDS)(
    'asks whether it is over as it wakes, with no event before (%s)',
    async (end) => {
      let over = false
      stopReadingWhen(() => over)
      await load()
      await readOn(1200)
      expect(placed()).toEqual(['lamp'])
      const next = [{ ...readPlaces()[0]!, articleId: 'door', title: 'Door' }]
      await move(2200)
      localStorage.setItem(READING_PLACE_KEY, JSON.stringify(next))
      const before = store()
      expect(before).toContain('door')
      over = true
      await ends[end]()
      await readOn(3000)
      expect(readPlaces()).toEqual(next)
      expect(store()).toBe(before)
    }
  )

  it('asks no more after the first yes, nor once the check is taken back', async () => {
    const check = vi.fn(() => false)
    stopReadingWhen(check)
    await load()
    await readOn(1200)
    expect(check).toHaveBeenCalled()
    check.mockClear().mockReturnValue(true)
    await readOn(2200)
    await readOn(3000)
    expect(check).toHaveBeenCalledTimes(1)
    await leave()
    stopReadingWhen(check)
    stopReadingWhen(null)
    check.mockClear()
    await load('door')
    await readOn(1200)
    expect(check).not.toHaveBeenCalled()
    expect(placed()).toEqual(['door', 'lamp'])
  })

  it('takes a check that throws as no answer', async () => {
    const check = vi.fn(() => {
      throw new Error('Blocked')
    })
    stopReadingWhen(check)
    await load()
    await readOn(1200)
    await readOn(2200)
    expect(check).toHaveBeenCalled()
    expect(placed()).toEqual(['lamp'])
    expect(readPlaces()[0]!.percent).toBeGreaterThan(0.5)
  })

  it('an article opened later is a new reading, and one opened in between is not', async () => {
    stopReadingWhen(() => true)
    await load()
    await readOn(1200)
    await readOn(2200)
    noPlace()
    await leave()
    // The one yes has ended what was open. It is not asked again.
    await load('door')
    await readOn(1200)
    expect(placed()).toEqual(['door'])
  })
})

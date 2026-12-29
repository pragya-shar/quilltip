// @vitest-environment happy-dom
/**
 * Sign-out race and no-press takeover tests:
 * - Browser-wide reading places, both cookies, tab visits, return-line and
 *   the first-tip mark clear synchronously at the confirmed sign-out press
 *   (both `signOutEverywhere` and `endOnThisDevice`), before any `await`,
 *   and are never cleared a second time after another account signs in.
 * - When a prior session ended without a press (`SIGNED_IN_MARKER` set, no
 *   stored token), `enter()` clears those browser-wide records before the
 *   next account's sign-in starts, while preserving the incoming reader's
 *   kept sign-in intent and leaving a never-signed-in guest's places intact.
 * - Money lines isolation: when A signs out while B signs in, A's quick-tips
 *   key, unsent outbox tips and saved first tip are never listed, signed
 *   with or sent for B.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  FINISHED_COOKIE,
  OPENED_COOKIE,
  READING_PLACE_KEY,
  cookieIds,
  markOpened,
  readPlaces,
  readingGeneration,
  savePlace,
} from '@/hooks/read/readingPlace'
import {
  readReadingProgress,
  saveReadingProgress,
} from '@/lib/articles/readingProgress'
import { VISITS_KEY, clearVisits, noteVisit, visit } from '@/hooks/read/visit'
import { clearReturnTop, takeReturnTop } from '@/components/read/returnLine'
import {
  TIP_ACCEPTED_ATTR,
  TIP_ACCEPTED_KEY,
  markTipAcceptedHere,
} from '@/shell/prePaint'
import {
  SIGNED_IN_MARKER,
  markSignedIn,
  settleSignedOut,
  signOutEverywhere,
} from '@/shell/signOut/session'
import { markRetirement } from '@/shell/signOut/retirement'
import { endOnThisDevice } from '@/shell/signOut/thisDevice'
import {
  noteSavedTip,
  savedTipsHere,
  savedTipsToDrop,
} from '@/shell/signOut/savedTipNote'
import { followIntent, readIntent, saveIntent } from '@/lib/auth/intent'
import { clearIntent } from '@/lib/auth/intentStore'
import { enter, checked, refreshEndedSession } from '@/lib/auth/accountMove'
import { createOutbox } from '@/lib/payments/outbox'
import { createSessionKeyStore, signTabTip } from '@/lib/stellar/v2/tab'
import {
  FakeTabServer,
  READER,
  SESSION_SEED,
  TAB,
  WRITER_G,
  depsFor,
  freshDb,
  plantKey,
} from '../tab/helpers'

const TOKEN = '__convexAuthJWT_httpsexampleconvexcloud'
const REFRESH = '__convexAuthRefreshToken_httpsexampleconvexcloud'
const URL = 'https://example.convex.cloud'
const RETURN_KEY = 'quilltip:return-line'
const LEGACY_PROGRESS_KEY = 'quilltip:reading-progress:v1'
const SAVED_TIP_ID = '1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed'
const READER_B = 'GBREADERBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB'

const jwt = (sub: string) =>
  `h.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.s`

function storeSession(sub: string) {
  localStorage.setItem(TOKEN, jwt(sub))
  localStorage.setItem(REFRESH, `${sub}-refresh`)
}

function seedReaderState(
  articleId: string,
  title: string,
  path: string,
  top: number
) {
  markOpened(articleId)
  savePlace({
    articleId,
    href: path,
    title,
    sentence: `${title} sentence.`,
    percent: 1,
    updatedAt: Date.now(),
    finished: true,
  })
  saveReadingProgress({ id: articleId, ratio: 0.45, offset: 0.3 })
  history.replaceState({ __NA: true }, '')
  noteVisit({ reader: 'text', place: { ratio: 0.45, offset: 0.3 } })
  sessionStorage.setItem(
    RETURN_KEY,
    JSON.stringify({ path, top, at: Date.now() })
  )
  markTipAcceptedHere(localStorage)
  document.documentElement.setAttribute(TIP_ACCEPTED_ATTR, '')
}

function clearCookies() {
  for (const name of [OPENED_COOKIE, FINISHED_COOKIE])
    document.cookie = `${name}=; Path=/; Max-Age=0; SameSite=Lax`
}

class FakeGate {
  url: string
  bound?: string
  handed?: string
  retired = false
  retiring?: Promise<null>
  config?: unknown
  swap?: (client: unknown) => void
  setAuth = vi.fn()
  close = vi.fn(async () => {})
  sync = { close: vi.fn(async () => {}) }
  storage?: (event: StorageEvent) => void
  signInAccount?: string | null
  constructor(url = URL) {
    this.url = url
  }
}

function makeGate() {
  return new FakeGate(URL)
}

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  clearVisits()
  clearReturnTop()
  clearIntent()
  clearCookies()
  document.documentElement.removeAttribute(TIP_ACCEPTED_ATTR)
  vi.spyOn(window.location, 'replace').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  localStorage.clear()
  sessionStorage.clear()
  clearVisits()
  clearReturnTop()
  clearIntent()
  clearCookies()
  document.documentElement.removeAttribute(TIP_ACCEPTED_ATTR)
})

describe('sign-out clears browser-wide reading data synchronously at the press', () => {
  it('clears A’s reading places, cookies, visits, return-line and first-tip mark before signOut resolves, and keeps B’s newer places when B signs in meanwhile', async () => {
    storeSession('user-a|s1')
    markSignedIn(localStorage)
    seedReaderState('article-a', 'Article A', '/a/article-a', 240)

    const previous = readingGeneration()
    let resolveServer!: () => void
    const serverWait = new Promise<void>((r) => (resolveServer = r))
    const signOut = vi.fn(() => serverWait)

    const pending = signOutEverywhere(
      signOut,
      'user-a',
      localStorage,
      undefined,
      () => {}
    )
    try {
      // Synchronously in the same task, before the server has answered:
      expect(readingGeneration()).toBe(previous + 1)
      expect(readPlaces()).toEqual([])
      expect(readReadingProgress()).toEqual([])
      expect(localStorage.getItem(READING_PLACE_KEY)).toBeNull()
      expect(localStorage.getItem(LEGACY_PROGRESS_KEY)).toBeNull()
      expect(cookieIds(document.cookie, OPENED_COOKIE)).toEqual([])
      expect(cookieIds(document.cookie, FINISHED_COOKIE)).toEqual([])
      expect(sessionStorage.getItem(VISITS_KEY)).toBeNull()
      expect(visit()?.reader).toBeUndefined()
      expect(sessionStorage.getItem(RETURN_KEY)).toBeNull()
      expect(localStorage.getItem(TIP_ACCEPTED_KEY)).toBeNull()
      expect(document.documentElement.hasAttribute(TIP_ACCEPTED_ATTR)).toBe(
        false
      )

      // While A's sign-out waits, another tab signs in as B and starts reading.
      storeSession('user-b|s2')
      seedReaderState('article-b', 'Article B', '/b/article-b', 410)

      // A second overlapping press joins the in-flight sign-out without wiping B.
      const duplicate = signOutEverywhere(
        signOut,
        'user-a',
        localStorage,
        undefined,
        () => {}
      )

      resolveServer()
      expect(await pending).toBe('confirmed')
      expect(await duplicate).toBe('confirmed')
    } finally {
      resolveServer()
      await pending.catch(() => {})
    }

    // The second press and A's delayed reply must not invalidate B's visit.
    expect(readingGeneration()).toBe(previous + 1)
    expect(visit()).toMatchObject({
      reader: 'text',
      place: { ratio: 0.45, offset: 0.3 },
    })
    // B's session and B's reading data survive untouched; A's never return.
    expect(localStorage.getItem(TOKEN)).toBe(jwt('user-b|s2'))
    expect(readPlaces().map((p) => p.articleId)).toEqual(['article-b'])
    expect(readReadingProgress().map((p) => p.id)).toEqual(['article-b'])
    expect(cookieIds(document.cookie, OPENED_COOKIE)).toEqual(['article-b'])
    expect(cookieIds(document.cookie, FINISHED_COOKIE)).toEqual(['article-b'])
    expect(takeReturnTop('/b/article-b')).toBe(410)
    expect(localStorage.getItem(TIP_ACCEPTED_KEY)).toBe('1')
    expect(document.documentElement.hasAttribute(TIP_ACCEPTED_ATTR)).toBe(true)
  })

  it('does the same on the fallback endOnThisDevice path when B signs in during the wait', async () => {
    storeSession('user-a|s1')
    markSignedIn(localStorage)
    seedReaderState('article-a', 'Article A', '/a/article-a', 180)

    let resolveServer!: () => void
    const serverWait = new Promise<void>((r) => (resolveServer = r))
    const pending = endOnThisDevice(() => serverWait, 5_000, '/')
    try {
      // Cleared synchronously before the server wait settles.
      expect(readPlaces()).toEqual([])
      expect(readReadingProgress()).toEqual([])
      expect(cookieIds(document.cookie, OPENED_COOKIE)).toEqual([])
      expect(cookieIds(document.cookie, FINISHED_COOKIE)).toEqual([])
      expect(sessionStorage.getItem(VISITS_KEY)).toBeNull()
      expect(sessionStorage.getItem(RETURN_KEY)).toBeNull()
      expect(localStorage.getItem(TIP_ACCEPTED_KEY)).toBeNull()
      expect(document.documentElement.hasAttribute(TIP_ACCEPTED_ATTR)).toBe(
        false
      )

      // B signs in in another tab and starts reading.
      storeSession('user-b|s2')
      seedReaderState('article-b', 'Article B', '/b/article-b', 320)

      resolveServer()
      expect(await pending).toBe(true)
    } finally {
      resolveServer()
      await pending.catch(() => {})
    }

    expect(localStorage.getItem(TOKEN)).toBe(jwt('user-b|s2'))
    expect(readPlaces().map((p) => p.articleId)).toEqual(['article-b'])
    expect(cookieIds(document.cookie, OPENED_COOKIE)).toEqual(['article-b'])
    expect(cookieIds(document.cookie, FINISHED_COOKIE)).toEqual(['article-b'])
    expect(takeReturnTop('/b/article-b')).toBe(320)
    expect(localStorage.getItem(TIP_ACCEPTED_KEY)).toBe('1')
  })

  it('still clears reading data on an unverified sign-out and never clears a second time at the end of a normal sign-out', async () => {
    storeSession('user-a|s1')
    markSignedIn(localStorage)
    seedReaderState('article-a', 'Article A', '/a/article-a', 120)

    // Make only the auth token unremovable so sign-out ends unverified.
    const stuckStorage = {
      get length() {
        return localStorage.length
      },
      key: (i: number) => localStorage.key(i),
      getItem: (k: string) => localStorage.getItem(k),
      setItem: (k: string, v: string) => localStorage.setItem(k, v),
      removeItem: (k: string) => {
        if (k === TOKEN || k === REFRESH) return
        localStorage.removeItem(k)
      },
    }
    const outcome = await signOutEverywhere(
      async () => {},
      'user-a',
      stuckStorage,
      undefined,
      () => {}
    )
    expect(outcome).toBe('unverified')
    expect(readPlaces()).toEqual([])
    expect(cookieIds(document.cookie, OPENED_COOKIE)).toEqual([])
    expect(cookieIds(document.cookie, FINISHED_COOKIE)).toEqual([])
    expect(sessionStorage.getItem(RETURN_KEY)).toBeNull()
    expect(localStorage.getItem(TIP_ACCEPTED_KEY)).toBeNull()

    // Normal sign-out: a guest reading opened during the server wait is not
    // wiped a second time at settleSignedOut.
    storeSession('user-a|s2')
    markSignedIn(localStorage)
    seedReaderState('article-a2', 'Article A2', '/a/article-a2', 150)

    let finish!: () => void
    const serverWait = new Promise<void>((r) => (finish = r))
    const run = signOutEverywhere(
      async () => {
        await serverWait
        localStorage.removeItem(TOKEN)
        localStorage.removeItem(REFRESH)
      },
      'user-a',
      localStorage,
      undefined,
      () => {}
    )
    try {
      expect(readPlaces()).toEqual([])
      seedReaderState('guest-after', 'Guest After', '/g/guest-after', 290)
      finish()
      expect(await run).toBe('confirmed')
      expect(readPlaces().map((p) => p.articleId)).toEqual(['guest-after'])
      expect(cookieIds(document.cookie, OPENED_COOKIE)).toEqual(['guest-after'])
      expect(localStorage.getItem(SIGNED_IN_MARKER)).toBeNull()
    } finally {
      finish()
      await run.catch(() => {})
    }
  })

  it('does not clear the first tip mark a second time at the end of sign-out', async () => {
    storeSession('user-a|s1')
    markSignedIn(localStorage)
    markTipAcceptedHere(localStorage)
    document.documentElement.setAttribute(TIP_ACCEPTED_ATTR, '')

    let finish!: () => void
    const serverWait = new Promise<void>((r) => (finish = r))
    const run = signOutEverywhere(
      async () => {
        await serverWait
        localStorage.removeItem(TOKEN)
        localStorage.removeItem(REFRESH)
      },
      'user-a',
      localStorage,
      undefined,
      () => {}
    )
    try {
      expect(localStorage.getItem(TIP_ACCEPTED_KEY)).toBeNull()
      expect(document.documentElement.hasAttribute(TIP_ACCEPTED_ATTR)).toBe(
        false
      )
      // A newer acceptance written during the server wait must survive settleSignedOut.
      markTipAcceptedHere(localStorage)
      document.documentElement.setAttribute(TIP_ACCEPTED_ATTR, '')
      finish()
      expect(await run).toBe('confirmed')
      expect(localStorage.getItem(SIGNED_IN_MARKER)).toBeNull()
      expect(localStorage.getItem(TIP_ACCEPTED_KEY)).toBe('1')
      expect(document.documentElement.hasAttribute(TIP_ACCEPTED_ATTR)).toBe(
        true
      )
    } finally {
      finish()
      await run.catch(() => {})
    }
  })

  it('does not clear kept tip/keep return-line a second time at the end of sign-out', async () => {
    storeSession('user-a|s1')
    markSignedIn(localStorage)
    sessionStorage.setItem(
      RETURN_KEY,
      JSON.stringify({ path: '/a/article-a', top: 140, at: Date.now() })
    )
    expect(
      saveIntent(
        followIntent({
          path: '/writer-a',
          writerId: 'writer-a',
          writer: 'Writer A',
        })
      )
    ).toBe(true)

    let finish!: () => void
    const serverWait = new Promise<void>((r) => (finish = r))
    const run = signOutEverywhere(
      async () => {
        await serverWait
        localStorage.removeItem(TOKEN)
        localStorage.removeItem(REFRESH)
      },
      'user-a',
      localStorage,
      undefined,
      () => {}
    )
    try {
      expect(sessionStorage.getItem(RETURN_KEY)).toBeNull()
      expect(readIntent()).toBeNull()
      // A newer return-line written during the server wait must survive
      // settleSignedOut because 'kept tip and keep' already ran at the press.
      sessionStorage.setItem(
        RETURN_KEY,
        JSON.stringify({ path: '/g/guest-after', top: 290, at: Date.now() })
      )
      finish()
      expect(await run).toBe('confirmed')
      expect(localStorage.getItem(SIGNED_IN_MARKER)).toBeNull()
      expect(takeReturnTop('/g/guest-after')).toBe(290)
    } finally {
      finish()
      await run.catch(() => {})
    }
  })

  it('preserves new places on same-account re-sign-in and still clears on standalone settleSignedOut', async () => {
    storeSession('user-a|s1')
    markSignedIn(localStorage)
    seedReaderState('article-old', 'Old', '/a/old', 100)

    let finish!: () => void
    const serverWait = new Promise<void>((r) => (finish = r))
    const run = signOutEverywhere(
      () => serverWait,
      'user-a',
      localStorage,
      undefined,
      () => {}
    )
    try {
      expect(readPlaces()).toEqual([])
      storeSession('user-a|s2')
      seedReaderState('article-new', 'New', '/a/new', 200)
      finish()
      expect(await run).toBe('confirmed')
      expect(readPlaces().map((p) => p.articleId)).toEqual(['article-new'])
    } finally {
      finish()
      await run.catch(() => {})
    }

    // Standalone settleSignedOut (non-press retirement path) still clears.
    localStorage.removeItem(TOKEN)
    localStorage.removeItem(REFRESH)
    markRetirement(localStorage)
    expect(await settleSignedOut(localStorage)).toBe(true)
    expect(readPlaces()).toEqual([])
    expect(cookieIds(document.cookie, OPENED_COOKIE)).toEqual([])
    expect(cookieIds(document.cookie, FINISHED_COOKIE)).toEqual([])
    expect(localStorage.getItem(TIP_ACCEPTED_KEY)).toBeNull()
  })

  it('does not throw when storage refuses reads or writes', async () => {
    const blocked = {
      get length(): number {
        throw new DOMException('Blocked', 'SecurityError')
      },
      key: () => {
        throw new DOMException('Blocked', 'SecurityError')
      },
      getItem: () => {
        throw new DOMException('Blocked', 'SecurityError')
      },
      setItem: () => {
        throw new DOMException('Blocked', 'SecurityError')
      },
      removeItem: () => {
        throw new DOMException('Blocked', 'SecurityError')
      },
    }
    vi.stubGlobal('localStorage', blocked)
    vi.stubGlobal('sessionStorage', blocked)
    await expect(
      signOutEverywhere(
        async () => {},
        'user-a',
        blocked,
        undefined,
        () => {}
      )
    ).resolves.toBe('unverified')
  })
})

describe('no-press sign-in takeover in enter()', () => {
  it('clears an unsettled signed-out browser’s reading data before signIn runs while preserving the kept sign-in intent', async () => {
    // Save a valid intent before the prior session's retirement marker lands.
    expect(
      saveIntent(
        followIntent({
          path: '/writer-x',
          writerId: 'writer-x',
          writer: 'Writer X',
        })
      )
    ).toBe(true)
    expect(readIntent()?.kind).toBe('follow')
    // Prior account's session ended on the server (no token left, marker still set).
    markRetirement(localStorage)
    seedReaderState('article-a', 'Article A', '/a/article-a', 260)

    const gate = makeGate()
    let seenBeforeSignIn: {
      places: number
      opened: string[]
      finished: string[]
      returnLine: string | null
      tipMark: string | null
      intentKind: string | null
    } | null = null

    await enter(
      gate as never,
      async () => {
        seenBeforeSignIn = {
          places: readPlaces().length,
          opened: cookieIds(document.cookie, OPENED_COOKIE),
          finished: cookieIds(document.cookie, FINISHED_COOKIE),
          returnLine: sessionStorage.getItem(RETURN_KEY),
          tipMark: localStorage.getItem(TIP_ACCEPTED_KEY),
          intentKind: readIntent()?.kind ?? null,
        }
        storeSession('user-b|s2')
        gate.signInAccount = 'user-b'
        return { signingIn: true }
      },
      'password',
      { flow: 'signIn' }
    )

    expect(seenBeforeSignIn).toEqual({
      places: 0,
      opened: [],
      finished: [],
      returnLine: null,
      tipMark: null,
      intentKind: 'follow',
    })
    expect(document.documentElement.hasAttribute(TIP_ACCEPTED_ATTR)).toBe(false)
    expect(readIntent()?.kind).toBe('follow')
  })

  it('keeps a never-signed-in guest’s reading places when signing in', async () => {
    // No SIGNED_IN_MARKER: browser belonged only to a guest.
    seedReaderState('article-guest', 'Guest Article', '/g/article-guest', 190)
    const gate = makeGate()
    await enter(
      gate as never,
      async () => {
        storeSession('user-b|s2')
        gate.signInAccount = 'user-b'
        return { signingIn: true }
      },
      'password',
      { flow: 'signIn' }
    )
    expect(readPlaces().map((p) => p.articleId)).toEqual(['article-guest'])
    expect(cookieIds(document.cookie, OPENED_COOKIE)).toEqual(['article-guest'])
  })

  it('keeps a confirming reader’s reading data when enter() runs with a token already held', async () => {
    window.history.replaceState(null, '', '/you')
    storeSession('user-a|s1')
    markSignedIn(localStorage)
    seedReaderState('article-a', 'Article A', '/a/article-a', 240)

    const gate = makeGate()
    gate.bound = 'user-a'
    await enter(
      gate as never,
      async () => {
        gate.signInAccount = 'user-a'
        return { signingIn: true }
      },
      'passkey',
      { flow: 'signIn' }
    )

    expect(readPlaces().map((p) => p.articleId)).toEqual(['article-a'])
    expect(readReadingProgress().map((p) => p.id)).toEqual(['article-a'])
    expect(cookieIds(document.cookie, OPENED_COOKIE)).toEqual(['article-a'])
    expect(cookieIds(document.cookie, FINISHED_COOKIE)).toEqual(['article-a'])
    expect(sessionStorage.getItem(VISITS_KEY)).not.toBeNull()
    expect(takeReturnTop('/a/article-a')).toBe(240)
    expect(localStorage.getItem(TIP_ACCEPTED_KEY)).toBe('1')
    expect(document.documentElement.hasAttribute(TIP_ACCEPTED_ATTR)).toBe(true)
  })

  it('clears browser-wide reading data synchronously when a server-ended session retires before reload', async () => {
    storeSession('user-a|s1')
    markSignedIn(localStorage)
    seedReaderState('article-a', 'Article A', '/a/article-a', 210)
    vi.spyOn(window.location, 'reload').mockImplementation(() => {})

    const gate = makeGate()
    gate.swap = vi.fn()
    const fetchToken = vi.fn(async ({ forceRefreshToken }) => {
      if (!forceRefreshToken) return jwt('user-a|s1')
      // Server ended the session and Convex Auth cleared stored auth.
      localStorage.removeItem(TOKEN)
      localStorage.removeItem(REFRESH)
      return null
    })
    await checked(gate as never, [fetchToken, vi.fn()], {
      forceRefreshToken: false,
    })
    expect(gate.bound).toBe('user-a')

    await refreshEndedSession('user-a|s1')
    expect(readPlaces()).toEqual([])
    expect(readReadingProgress()).toEqual([])
    expect(cookieIds(document.cookie, OPENED_COOKIE)).toEqual([])
    expect(cookieIds(document.cookie, FINISHED_COOKIE)).toEqual([])
    expect(sessionStorage.getItem(VISITS_KEY)).toBeNull()
    expect(sessionStorage.getItem(RETURN_KEY)).toBeNull()
    expect(localStorage.getItem(TIP_ACCEPTED_KEY)).toBeNull()
    expect(document.documentElement.hasAttribute(TIP_ACCEPTED_ATTR)).toBe(false)
  })
})

describe('money lines isolation when A signs out while B signs in', () => {
  it('B lists none of A’s quick-tips keys, unsent tips or saved first tips, can sign with none, and nothing is sent', async () => {
    storeSession('user-a|s1')
    markSignedIn(localStorage)

    // 1. A has a quick-tips session key under A's reader scope (keyId 0).
    const db = freshDb()
    const scopeA = { tabContractId: TAB, readerAddress: READER }
    const scopeB = { tabContractId: TAB, readerAddress: READER_B }
    const pubA = await plantKey(db, scopeA, SESSION_SEED, 'noble', [0])
    const keyStore = createSessionKeyStore({ ...db, forceFallback: true })
    expect((await keyStore.list(scopeA)).map((k) => k.info.publicKey)).toEqual([
      pubA,
    ])

    // 2. A has both an unsigned and a signed unsent tip in the outbox.
    const outbox = createOutbox(localStorage)
    const now = Date.now()
    outbox.put(
      {
        requestId: 'req-a-unsigned',
        userId: 'user-a',
        articleId: 'art-a',
        passage: null,
        amountCents: 100,
        estimate: '1000000',
        createdAt: now,
        meta: {
          articleTitle: 'A draft',
          writerName: 'Writer',
          href: '/w/art-a',
        },
      },
      true
    )
    outbox.put(
      {
        requestId: 'req-a-signed',
        userId: 'user-a',
        articleId: 'art-a',
        passage: null,
        amountCents: 100,
        estimate: '1000000',
        createdAt: now,
        meta: {
          articleTitle: 'A draft',
          writerName: 'Writer',
          href: '/w/art-a',
        },
        submit: {
          prepareId: 'prep-a-1',
          receipt: {
            amount: '1000000',
            articleId: '11'.repeat(32),
            clientRef: '00'.repeat(16),
            contentHash: '22'.repeat(32),
            cumulativeAfter: '1000000',
            highlightId: null,
            seq: 1,
          },
          signature: '33'.repeat(64),
        },
      },
      true
    )
    expect(outbox.list('user-a')).toHaveLength(2)

    // 3. A has a saved first tip noted in this browser.
    expect(noteSavedTip(SAVED_TIP_ID, localStorage, now)).toBe(true)
    expect(savedTipsHere(localStorage).map((t) => t.id)).toEqual([SAVED_TIP_ID])

    // A starts signing out; while the server call waits, B signs in in Tab 2.
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    let resolveServer!: () => void
    const serverWait = new Promise<void>((r) => (resolveServer = r))
    const signOutRun = signOutEverywhere(
      () => serverWait,
      'user-a',
      localStorage,
      undefined,
      () => {}
    )

    storeSession('user-b|s2')
    resolveServer()
    expect(await signOutRun).toBe('confirmed')
    expect(localStorage.getItem(TOKEN)).toBe(jwt('user-b|s2'))

    // B lists none of A's quick-tips keys, unsent tips, or saved first tips.
    expect(await keyStore.list(scopeB)).toEqual([])
    expect(await keyStore.get(scopeB, 0)).toBeNull()
    expect(outbox.list('user-b')).toEqual([])
    expect(savedTipsHere(localStorage)).toEqual([])
    // A's saved tip is marked for drop (not active for B).
    expect(savedTipsToDrop(localStorage)).toEqual([SAVED_TIP_ID])

    // B cannot sign a tip using A's key (key_missing), and nothing is sent.
    const serverB = new FakeTabServer(new Map([[0, pubA]]), READER_B)
    const preparedForB = serverB.prepare({
      keyId: 0,
      writer: WRITER_G,
      amount: BigInt(1_000_000),
    })
    const signResult = await signTabTip(
      preparedForB,
      depsFor(db, { readerAddress: READER_B })
    )
    expect(signResult).toMatchObject({ kind: 'stop', reason: 'key_missing' })
    expect(serverB.accepted.size).toBe(0)
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})

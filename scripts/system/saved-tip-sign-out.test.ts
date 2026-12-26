// @vitest-environment happy-dom
// A saved first tip and a sign-out the server may never hear of
// (shell/signOut/savedTipNote.ts, savedTipDrop.ts): the browser keeps the
// tip's id, marks it once it has signed out, and asks for the drop until the
// server answers, whoever is signed in by then.
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import {
  SIGN_OUT_SERVER_LIMIT_MS,
  endOnThisDevice,
} from '@/shell/signOut/thisDevice'
import {
  settleSignedOut,
  signOutEverywhere,
  signOutHere,
} from '@/shell/signOut/session'
import { takeTipsLeft } from '@/shell/signOut/note'
import {
  SAVED_TIP_NOTE,
  dropSavedTips,
  forgetSavedTip,
  noteSavedTip,
  onlySavedTip,
  savedTipsHere,
  savedTipsToDrop,
} from '@/shell/signOut/savedTipNote'

const TOKEN = '__convexAuthJWT_example'
const REFRESH = '__convexAuthRefreshToken_example'
const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
const NOW = Date.UTC(2027, 0, 11, 12)
const ONE = '1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed'
const TWO = '9f8c1f0e-3c1a-4e57-8a51-0c6f3d2b7a10'

const jwt = (sub: string) =>
  `h.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.s`
const signIn = (sub = 'x|s1') => {
  localStorage.setItem(TOKEN, jwt(sub))
  localStorage.setItem(REFRESH, `${sub}-refresh`)
}
const signedIn = () => localStorage.getItem(TOKEN) !== null
const here = () => savedTipsHere().map(({ id }) => id)
const never = () => new Promise<void>(() => {})

/** Every request made, and what the server answers: null is no answer. */
let asked: { url: string; init: RequestInit }[]
let answer: 'ended' | 'sent' | 'none' | null
const askedFor = () =>
  asked.map(({ init }) => {
    const body = JSON.parse(String(init.body))
    expect(body.path).toBe('savedTips:signedOut')
    return body.args[0].requestId as string
  })

const turns = () => vi.advanceTimersByTimeAsync(0)

const signOut = (
  server: () => Promise<void>,
  storage: Storage = localStorage
) =>
  signOutEverywhere(
    server,
    'user-1',
    storage,
    async () => {},
    () => {}
  )
/** The page after the last one: its code starts afresh. */
const freshPage = async () => {
  vi.resetModules()
  return import('@/shell/signOut/savedTipNote')
}

// Code that a sign-out loads as it goes takes real time, once: load it first.
beforeAll(async () => {
  await import('@/lib/addMoney/signOut')
  await import('@/shell/signOut/savedTipDrop')
})
beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  vi.stubEnv('NEXT_PUBLIC_CONVEX_URL', 'https://backend.example')
  asked = []
  answer = 'ended'
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    asked.push({ url, init })
    if (answer === null) throw new TypeError('Failed to fetch')
    return new Response(JSON.stringify({ status: 'success', value: answer }))
  })
  vi.spyOn(window.location, 'replace').mockImplementation(() => {})
  signIn()
})
afterEach(async () => {
  // No round of this test goes on in the next one.
  answer = 'none'
  await vi.advanceTimersByTimeAsync(2 * MINUTE)
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  localStorage.clear()
  sessionStorage.clear()
})

describe('the note', () => {
  it('holds the tip’s random id, its end and the sign-out, and nothing else', async () => {
    expect(noteSavedTip(ONE)).toBe(true)
    const stored = () =>
      Object.entries({ ...localStorage }).filter(([key]) =>
        key.startsWith(SAVED_TIP_NOTE)
      )
    expect(stored()).toEqual([
      [SAVED_TIP_NOTE + ONE, JSON.stringify({ ends: NOW + 7 * DAY })],
    ])
    answer = null
    localStorage.removeItem(TOKEN)
    await settleSignedOut(localStorage, async () => {})
    expect(stored()).toEqual([
      [
        SAVED_TIP_NOTE + ONE,
        JSON.stringify({ ends: NOW + 7 * DAY, out: true }),
      ],
    ])
  })

  it('is known again when the same tip is asked for once more, and keeps its mark', async () => {
    expect(noteSavedTip(ONE)).toBe(true)
    expect(noteSavedTip(ONE)).toBe(false)
    answer = null
    const outcome = signOut(never)
    await vi.advanceTimersByTimeAsync(SIGN_OUT_SERVER_LIMIT_MS)
    expect(await outcome).toBe('this-device')
    expect(noteSavedTip(ONE)).toBe(false)
    expect([here(), savedTipsToDrop()]).toEqual([[], [ONE]])
  })

  it('goes a day after the tip’s own end, and at once when it cannot be read', () => {
    noteSavedTip(ONE)
    localStorage.setItem(SAVED_TIP_NOTE + TWO, 'not json')
    expect(here()).toEqual([ONE])
    expect(localStorage.getItem(SAVED_TIP_NOTE + TWO)).toBeNull()
    vi.setSystemTime(NOW + 8 * DAY - 1)
    expect(here()).toEqual([ONE])
    vi.setSystemTime(NOW + 8 * DAY)
    expect(here()).toEqual([])
    expect(localStorage.getItem(SAVED_TIP_NOTE + ONE)).toBeNull()
  })

  it('goes with the server’s word that another tip waits, or none, but not in its first minutes', () => {
    noteSavedTip(ONE)
    onlySavedTip(null)
    vi.setSystemTime(NOW + 10 * MINUTE - 1)
    onlySavedTip(null)
    expect(here()).toEqual([ONE])
    vi.setSystemTime(NOW + 10 * MINUTE)
    noteSavedTip(TWO)
    onlySavedTip(ONE)
    expect(here().sort()).toEqual([ONE, TWO].sort())
    onlySavedTip(null)
    expect(here()).toEqual([TWO])
  })

  it('one that a sign-out marked stays, whatever the next reader hears', async () => {
    noteSavedTip(ONE)
    answer = null
    localStorage.removeItem(TOKEN)
    await settleSignedOut(localStorage, async () => {})
    signIn('y|s2')
    vi.setSystemTime(NOW + DAY)
    onlySavedTip(null)
    expect(savedTipsToDrop()).toEqual([ONE])
  })

  it('no storage: nothing is noted, asked or thrown', async () => {
    expect(noteSavedTip(ONE, null)).toBe(false)
    forgetSavedTip(ONE, null)
    onlySavedTip(null, null)
    dropSavedTips(null)
    expect([savedTipsHere(null), savedTipsToDrop(null)]).toEqual([[], []])
    await turns()
    expect(asked).toEqual([])
  })
})

describe('every way out marks the tip, once the sign-in is gone from this browser', () => {
  beforeEach(() => void noteSavedTip(ONE))

  it('a sign-out the server answered: that answer does not prove that it ended the session', async () => {
    const outcome = await signOut(async () => {
      localStorage.removeItem(TOKEN)
      localStorage.removeItem(REFRESH)
    })
    expect(outcome).toBe('confirmed')
    await turns()
    expect(askedFor()).toEqual([ONE])
    expect([here(), savedTipsToDrop()]).toEqual([[], []])
    // Nothing for the sign-in page to say.
    expect(takeTipsLeft()).toEqual([])
  })

  it('one it never answered: the sign-in page is told which tip that was', async () => {
    answer = null
    const outcome = signOut(never)
    await vi.advanceTimersByTimeAsync(SIGN_OUT_SERVER_LIMIT_MS - 1)
    expect([here(), savedTipsToDrop()]).toEqual([[ONE], []])
    await vi.advanceTimersByTimeAsync(1)
    expect(await outcome).toBe('this-device')
    expect(savedTipsToDrop()).toEqual([ONE])
    expect(takeTipsLeft()).toEqual([ONE])
    expect(takeTipsLeft()).toEqual([])
  })

  it('“Sign out on this device”, when its code did not load', async () => {
    answer = null
    const ended = endOnThisDevice(never)
    await vi.advanceTimersByTimeAsync(SIGN_OUT_SERVER_LIMIT_MS)
    expect(await ended).toBe(true)
    expect(savedTipsToDrop()).toEqual([ONE])
    expect(takeTipsLeft()).toEqual([ONE])
  })

  it('one in another tab: this page finds itself signed out', async () => {
    localStorage.removeItem(TOKEN)
    await settleSignedOut(localStorage, async () => {})
    await turns()
    expect(askedFor()).toEqual([ONE])
  })

  it('not while a sign-in is stored: a refresh, or a sign-in the server has not confirmed yet', async () => {
    await settleSignedOut(localStorage, async () => {})
    dropSavedTips()
    await turns()
    expect([here(), savedTipsToDrop()]).toEqual([[ONE], []])
    expect(asked).toEqual([])
  })

  it('not when the sign-in could not be erased: the reader may still be here', async () => {
    const stuck = new Proxy(localStorage, {
      get(target, key) {
        if (key === 'removeItem') return () => {}
        const value = Reflect.get(target, key)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
    expect(await signOut(async () => {}, stuck)).toBe('unverified')
    await turns()
    expect(signedIn()).toBe(true)
    expect([here(), savedTipsToDrop()]).toEqual([[ONE], []])
    expect(asked).toEqual([])
    expect(takeTipsLeft()).toEqual([])
  })

  it('a newer sign-in in another tab meanwhile: this sign-out’s tip only, never that reader’s', async () => {
    answer = null
    const outcome = signOutHere(
      async () => {
        signIn('y|s9')
        noteSavedTip(TWO)
        await never()
      },
      localStorage,
      { userId: 'x' },
      async () => {},
      null
    )
    await vi.advanceTimersByTimeAsync(SIGN_OUT_SERVER_LIMIT_MS)
    expect(await outcome).toBe('this-device')
    expect([here(), savedTipsToDrop()]).toEqual([[TWO], [ONE]])
    expect(takeTipsLeft()).toEqual([ONE])
  })

  it('what the page hears while it signs out does not take the note away', async () => {
    vi.setSystemTime(NOW + DAY)
    answer = null
    const outcome = signOut(async () => {
      localStorage.removeItem(TOKEN)
      localStorage.removeItem(REFRESH)
      // The server's word to nobody.
      onlySavedTip(null)
    })
    await turns()
    expect(await outcome).toBe('confirmed')
    expect(savedTipsToDrop()).toEqual([ONE])
  })
})

describe('the server is asked until it answers', () => {
  /** Signed out with no network, the tip marked. */
  const leftOpen = async () => {
    noteSavedTip(ONE)
    answer = null
    localStorage.removeItem(TOKEN)
    localStorage.removeItem(REFRESH)
    await settleSignedOut(localStorage, async () => {})
    await turns()
    asked = []
  }

  it('with the id in the body alone, and no sign-in', async () => {
    noteSavedTip(ONE)
    localStorage.removeItem(TOKEN)
    await settleSignedOut(localStorage, async () => {})
    await turns()
    expect(asked).toHaveLength(1)
    const { url, init } = asked[0]!
    expect(url).toBe('https://backend.example/api/mutation')
    expect(init).toMatchObject({ method: 'POST', credentials: 'omit' })
    expect(JSON.stringify(init.headers)).not.toMatch(/authorization/i)
    expect(JSON.stringify(init.headers)).not.toContain(ONE)
    expect(askedFor()).toEqual([ONE])
  })

  it.each(['ended', 'sent', 'none'] as const)(
    '“%s” is an answer: the note goes, and nothing more is asked',
    async (value) => {
      await leftOpen()
      answer = value
      window.dispatchEvent(new Event('online'))
      await turns()
      expect(askedFor()).toEqual([ONE])
      expect(savedTipsToDrop()).toEqual([])
      window.dispatchEvent(new Event('online'))
      await vi.advanceTimersByTimeAsync(5 * MINUTE)
      expect(asked).toHaveLength(1)
    }
  )

  it('no answer, or one it does not know: the note stays, and it is asked each minute', async () => {
    await leftOpen()
    await vi.advanceTimersByTimeAsync(MINUTE)
    expect(askedFor()).toEqual([ONE])
    answer = 'something new' as never
    await vi.advanceTimersByTimeAsync(MINUTE)
    expect(askedFor()).toEqual([ONE, ONE])
    expect(savedTipsToDrop()).toEqual([ONE])
    answer = 'ended'
    await vi.advanceTimersByTimeAsync(MINUTE)
    expect(savedTipsToDrop()).toEqual([])
  })

  it('on a later page, also when somebody else has signed in: only the tip that was signed out of', async () => {
    await leftOpen()
    signIn('y|s2')
    noteSavedTip(TWO)
    answer = 'ended'
    const page = await freshPage()
    page.dropSavedTips()
    await vi.dynamicImportSettled()
    await turns()
    expect(askedFor()).toEqual([ONE])
    expect([here(), savedTipsToDrop()]).toEqual([[TWO], []])
  })

  it('with no note: nothing of it is asked, on any page', async () => {
    dropSavedTips()
    localStorage.removeItem(TOKEN)
    await settleSignedOut(localStorage, async () => {})
    window.dispatchEvent(new Event('online'))
    await vi.advanceTimersByTimeAsync(2 * MINUTE)
    expect(asked).toEqual([])
  })

  it('the code that asks is not even loaded, unless a tip was signed out of', async () => {
    let loads = 0
    vi.doMock('@/shell/signOut/savedTipDrop', () => {
      loads++
      return { askForSavedTips: async () => {} }
    })
    try {
      const page = await freshPage()
      page.dropSavedTips()
      page.noteSavedTip(ONE)
      page.dropSavedTips()
      await vi.dynamicImportSettled()
      expect(loads).toBe(0)
      page.signedOutOfSavedTips(localStorage, page.savedTipsHere())
      page.dropSavedTips()
      await vi.dynamicImportSettled()
      expect(loads).toBe(1)
    } finally {
      vi.doUnmock('@/shell/signOut/savedTipDrop')
    }
  })
})

describe('the page after the sign-out says how it stands', () => {
  const follow = async (tips: string[]) => {
    const said: (string | null)[] = []
    vi.resetModules()
    const { followSavedTips } = await import('@/shell/signOut/savedTipDrop')
    const stop = followSavedTips(tips, (words) => said.push(words))
    return { said, stop }
  }
  const OPEN = 'Your saved tip is not dropped yet.'

  it.each([
    ['ended', 'Your saved tip will not be sent.'],
    ['sent', 'Your saved tip was already sent.'],
    ['none', null],
  ] as const)('not dropped yet, then “%s”: %s', async (value, words) => {
    answer = null
    const { said } = await follow([ONE])
    await turns()
    expect(new Set(said)).toEqual(new Set([OPEN]))
    answer = value
    window.dispatchEvent(new Event('online'))
    await turns()
    expect(said.at(-1)).toBe(words)
  })

  it('also when another tab had the answer first and removed the note', async () => {
    const { said } = await follow([ONE])
    await turns()
    expect(savedTipsToDrop()).toEqual([])
    expect(said.at(-1)).toBe('Your saved tip will not be sent.')
  })

  it('an older note beside it says nothing of its own', async () => {
    vi.stubGlobal('fetch', async (_: string, init: RequestInit) => {
      const { requestId } = JSON.parse(String(init.body)).args[0]
      const value = requestId === ONE ? 'ended' : 'sent'
      return new Response(JSON.stringify({ status: 'success', value }))
    })
    const { said } = await follow([TWO, ONE])
    await turns()
    expect(said.at(-1)).toBe('Your saved tip will not be sent.')
  })

  it('says nothing more once it is stopped, also when another tip is answered then', async () => {
    answer = null
    const { said, stop } = await follow([ONE])
    await turns()
    const before = said.length
    stop()
    localStorage.setItem(
      SAVED_TIP_NOTE + TWO,
      JSON.stringify({ ends: NOW + DAY, out: true })
    )
    asked = []
    answer = 'ended'
    window.dispatchEvent(new Event('online'))
    await vi.advanceTimersByTimeAsync(2 * MINUTE)
    expect(askedFor()).toContain(TWO)
    expect(savedTipsToDrop()).toEqual([])
    expect(said).toHaveLength(before)
  })
})

// @vitest-environment happy-dom
// A sign-out that ends on this device while Convex Auth refreshes the
// session: the erase waits for the refresh lock, so a refresh under way, in
// this tab or another, cannot write the stored sign-in back.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  SIGNED_IN_MARKER,
  signOutEverywhere,
  signOutHere,
} from '@/shell/signOut/session'
import {
  NOTE_FRESH_MS,
  REFRESH_LOCK,
  REFRESH_LOCK_WAIT_MS,
  SIGN_OUT_SERVER_LIMIT_MS,
  endOnThisDevice,
  eraseUnderRefreshLock,
  noteSignedOutThisDevice,
  takeSignedOutThisDevice,
} from '@/shell/signOut/thisDevice'
import { REMEMBERED_WALLET_PREFIX } from '@/lib/wallet/remembered-wallet'
import { readIntent, saveIntent, tipIntent } from '@/lib/auth/intent'
import { signInSession } from '@/lib/auth/session'

const TIP = tipIntent({
  path: '/tomas/ledger',
  articleId: 'k57rdfxtrartc1e0000000000000000001',
  passage: null,
  amount: { cents: 100, display: '$1.00', short: '$1' },
  writer: 'Tomás Reyes',
})!

const TOKEN = '__convexAuthJWT_example'
const REFRESH = '__convexAuthRefreshToken_example'
const RECORD = `${REMEMBERED_WALLET_PREFIX}user1`
const WHO = { userId: 'user-1' }
const never = () => new Promise<void>(() => {})

function memoryStorage(entries: Record<string, string> = {}) {
  const map = new Map(Object.entries(entries))
  return {
    map,
    get length() {
      return map.size
    },
    key: (i: number) => [...map.keys()][i] ?? null,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, String(v)),
    removeItem: (k: string) => void map.delete(k),
  }
}
type Memory = ReturnType<typeof memoryStorage>

/**
 * Web Locks as the browser grants them, one holder at a time per name,
 * shared by every tab of the origin. `hold` is a refresh: it takes the
 * lock, writes both keys when `release` is called, then lets go.
 */
function locks() {
  const queues = new Map<string, Promise<unknown>>()
  const requested: string[] = []
  const manager = {
    request(
      name: string,
      options: { signal?: AbortSignal },
      run: () => Promise<boolean> | boolean
    ): Promise<boolean> {
      requested.push(name)
      const ahead = queues.get(name) ?? Promise.resolve()
      return new Promise<boolean>((resolve, reject) => {
        let granted = false
        options.signal?.addEventListener('abort', () => {
          if (!granted) reject(new DOMException('Aborted', 'AbortError'))
        })
        const turn = ahead.then(async () => {
          if (options.signal?.aborted) return
          granted = true
          try {
            resolve(await run())
          } catch (error) {
            reject(error)
          }
        })
        queues.set(name, turn)
      })
    },
  }
  const hold = (write: () => void) => {
    let release!: () => void
    const done = new Promise<void>((r) => (release = r))
    const ahead = queues.get(REFRESH_LOCK) ?? Promise.resolve()
    queues.set(
      REFRESH_LOCK,
      ahead.then(async () => {
        await done
        write()
      })
    )
    return release
  }
  return { manager, hold, requested }
}

const refreshWrites = (storage: Memory) => () => {
  storage.setItem(TOKEN, 'new-jwt')
  storage.setItem(REFRESH, 'new-refresh')
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  sessionStorage.clear()
})

describe('the erase waits for a refresh under way', () => {
  it('names the lock Convex Auth refreshes under', async () => {
    const lock = locks()
    await eraseUnderRefreshLock(
      memoryStorage({ [TOKEN]: 't' }),
      10,
      lock.manager
    )
    expect(lock.requested).toEqual(['__convexAuthRefreshToken'])
  })

  it('a refresh in this tab that answers after the erase began: nothing is written back', async () => {
    const lock = locks()
    vi.stubGlobal('navigator', { locks: lock.manager })
    const storage = memoryStorage({ [TOKEN]: 't', [REFRESH]: 'r' })
    // The refresh began before the sign-out and answers 300 ms later.
    const release = lock.hold(refreshWrites(storage))
    setTimeout(release, SIGN_OUT_SERVER_LIMIT_MS + 300)
    const outcome = signOutHere(never, storage, WHO, async () => {}, null)
    await vi.advanceTimersByTimeAsync(SIGN_OUT_SERVER_LIMIT_MS + 300)
    expect(await outcome).toBe('this-device')
    expect(storage.getItem(TOKEN)).toBeNull()
    expect(storage.getItem(REFRESH)).toBeNull()
  })

  it('a refresh in another tab writes the shared storage: it is erased after it', async () => {
    const lock = locks()
    const shared = memoryStorage({ [TOKEN]: 't', [REFRESH]: 'r' })
    // The other tab holds the lock; this tab's erase queues behind it.
    const release = lock.hold(refreshWrites(shared))
    const erased = eraseUnderRefreshLock(
      shared,
      REFRESH_LOCK_WAIT_MS,
      lock.manager
    )
    await vi.advanceTimersByTimeAsync(500)
    release()
    expect(await erased).toBe(true)
    expect([...shared.map.keys()]).toEqual([])
  })

  it('a refresh that outlives the wait: erased without the lock, and again as the page goes', async () => {
    const lock = locks()
    vi.stubGlobal('navigator', { locks: lock.manager })
    const storage = memoryStorage({ [TOKEN]: 't', [REFRESH]: 'r' })
    const release = lock.hold(refreshWrites(storage))
    const outcome = signOutHere(never, storage, WHO, async () => {}, null)
    await vi.advanceTimersByTimeAsync(
      SIGN_OUT_SERVER_LIMIT_MS + REFRESH_LOCK_WAIT_MS
    )
    expect(await outcome).toBe('this-device')
    expect(storage.getItem(REFRESH)).toBeNull()
    // The refresh answers late, before the page has gone.
    release()
    await vi.advanceTimersByTimeAsync(0)
    expect(storage.getItem(REFRESH)).toBe('new-refresh')
    window.dispatchEvent(new Event('pagehide'))
    expect(storage.getItem(TOKEN)).toBeNull()
    expect(storage.getItem(REFRESH)).toBeNull()
  })

  it('without Web Locks it erases at once', async () => {
    const storage = memoryStorage({ [TOKEN]: 't', [REFRESH]: 'r' })
    expect(await eraseUnderRefreshLock(storage, 10, null)).toBe(true)
    expect(storage.map.size).toBe(0)
  })
})

describe('the erase removes only the session the sign-out started with', () => {
  const jwt = (sub: string) =>
    `h.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.s`

  it('a newer session stored while the server does not answer (a sign-in in another tab) stays, also as the page goes', async () => {
    const storage = memoryStorage({ [TOKEN]: jwt('x|s1'), [REFRESH]: 'r' })
    const outcome = signOutHere(
      async () => {
        storage.setItem(TOKEN, jwt('y|s9'))
        storage.setItem(REFRESH, 'y-refresh')
        await never()
      },
      storage,
      WHO,
      async () => {},
      null
    )
    await vi.advanceTimersByTimeAsync(
      SIGN_OUT_SERVER_LIMIT_MS + REFRESH_LOCK_WAIT_MS
    )
    expect(await outcome).toBe('this-device')
    window.dispatchEvent(new Event('pagehide'))
    expect(storage.getItem(TOKEN)).toBe(jwt('y|s9'))
    expect(storage.getItem(REFRESH)).toBe('y-refresh')
  })

  it('its own session is erased; another session, even of the same account, stays', async () => {
    const storage = memoryStorage({ [TOKEN]: jwt('x|s1'), [REFRESH]: 'r' })
    expect(await eraseUnderRefreshLock(storage, 10, null, 'x|s1')).toBe(true)
    expect(storage.map.size).toBe(0)
    storage.setItem(TOKEN, jwt('x|s2'))
    expect(await eraseUnderRefreshLock(storage, 10, null, 'x|s1')).toBe(true)
    expect(storage.getItem(TOKEN)).toBe(jwt('x|s2'))
  })

  it.each([
    ['its own session', { [TOKEN]: jwt('x|s1'), [REFRESH]: 'r' }, 1],
    ['another session', { [TOKEN]: jwt('y|s9'), [REFRESH]: 'r' }, 0],
    ['none, gone already', {}, 0],
  ])(
    'says that it erased only where it did: %s stored',
    async (_which, entries, times) => {
      const erased = vi.fn()
      expect(
        await eraseUnderRefreshLock(
          memoryStorage(entries as Record<string, string>),
          10,
          locks().manager,
          'x|s1',
          erased
        )
      ).toBe(true)
      expect(erased).toHaveBeenCalledTimes(times)
    }
  )

  it('says so in the task of the erase, and not where a key stays', async () => {
    const storage = memoryStorage({ [TOKEN]: jwt('x|s1'), [REFRESH]: 'r' })
    const erased = vi.fn()
    const remove = storage.removeItem
    storage.removeItem = (key) => {
      if (key === TOKEN) remove(key)
    }
    expect(await eraseUnderRefreshLock(storage, 10, null, 'x|s1', erased)).toBe(
      false
    )
    expect(erased).not.toHaveBeenCalled()
    storage.setItem(TOKEN, jwt('x|s1'))
    storage.removeItem = remove
    void eraseUnderRefreshLock(storage, 10, null, 'x|s1', erased)
    expect(erased).toHaveBeenCalledTimes(1)
  })
})

describe('one sign-out at a time', () => {
  it('a second press while one runs gets the same outcome and signs out once', async () => {
    const storage = memoryStorage({ [TOKEN]: 't', [SIGNED_IN_MARKER]: '1' })
    const signOut = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 100))
      storage.removeItem(TOKEN)
    })
    const first = signOutHere(signOut, storage, WHO, async () => {}, null)
    const second = signOutHere(signOut, storage, WHO, async () => {}, null)
    expect(second).toBe(first)
    await vi.advanceTimersByTimeAsync(100)
    expect(await second).toBe('confirmed')
    expect(signOut).toHaveBeenCalledTimes(1)
  })
})

describe('the one sign-out every caller uses', () => {
  it('marks a legacy page signed in, so the cleanups run', async () => {
    const storage = memoryStorage({ [TOKEN]: 't', [REFRESH]: 'r' })
    const cleanups = vi.fn(async () => {})
    const outcome = await signOutEverywhere(
      async () => {
        storage.removeItem(TOKEN)
        storage.removeItem(REFRESH)
      },
      'user-1',
      storage,
      cleanups
    )
    expect(outcome).toBe('confirmed')
    expect(cleanups).toHaveBeenCalledTimes(1)
    // The marker was set before sign-out and removed by the cleanups.
    expect(storage.getItem(SIGNED_IN_MARKER)).toBeNull()
    expect(takeSignedOutThisDevice()).toBe(false)
  })

  it('notes a sign-out that ended on this device', async () => {
    const storage = memoryStorage({ [TOKEN]: 't', [REFRESH]: 'r' })
    const outcome = signOutEverywhere(never, 'user-1', storage, async () => {})
    await vi.advanceTimersByTimeAsync(SIGN_OUT_SERVER_LIMIT_MS)
    expect(await outcome).toBe('this-device')
    expect(takeSignedOutThisDevice()).toBe(true)
  })
})

describe('an answered sign-out erases under the lock too', () => {
  it("another tab's refresh that answers after the library's erase is erased after it", async () => {
    const lock = locks()
    vi.stubGlobal('navigator', { locks: lock.manager })
    const storage = memoryStorage({ [TOKEN]: 't', [REFRESH]: 'r' })
    const release = lock.hold(refreshWrites(storage))
    const outcome = signOutHere(
      async () => {
        // The library erases outside the lock.
        storage.removeItem(TOKEN)
        storage.removeItem(REFRESH)
      },
      storage,
      WHO,
      async () => {},
      null
    )
    await vi.advanceTimersByTimeAsync(300)
    release()
    expect(await outcome).toBe('confirmed')
    expect(storage.getItem(TOKEN)).toBeNull()
    expect(storage.getItem(REFRESH)).toBeNull()
  })

  it("forgets a lost passkey's id kept in this tab", async () => {
    sessionStorage.setItem(
      'quilltip:passkey:lost',
      JSON.stringify({
        id: 'AAAAAAAAAAAAAAAAAAAAAA',
        until: Date.now() + 60_000,
        at: Date.now(),
      })
    )
    const storage = memoryStorage({ [TOKEN]: 't' })
    await signOutEverywhere(
      async () => void storage.removeItem(TOKEN),
      'user-1',
      storage,
      async () => {}
    )
    expect(sessionStorage.getItem('quilltip:passkey:lost')).toBeNull()
  })

  it('settles the sign-in session and drops the kept intent', async () => {
    expect(saveIntent(TIP)).toBe(true)
    signInSession.markSignedIn()
    const storage = memoryStorage({ [TOKEN]: 't' })
    await signOutEverywhere(
      async () => void storage.removeItem(TOKEN),
      'user-1',
      storage,
      async () => {}
    )
    expect(readIntent()).toBeNull()
    expect(signInSession.confirmingSince()).toBeNull()
  })
})

describe('"Signed out on this device." is said only right after', () => {
  it('shows within a minute, once', () => {
    noteSignedOutThisDevice(1_000)
    expect(takeSignedOutThisDevice(1_000 + NOTE_FRESH_MS)).toBe(true)
    expect(takeSignedOutThisDevice(1_000 + NOTE_FRESH_MS)).toBe(false)
  })
  it('a note left from an earlier visit is dropped', () => {
    noteSignedOutThisDevice(1_000)
    expect(takeSignedOutThisDevice(1_001 + NOTE_FRESH_MS)).toBe(false)
  })
  it('an old note without a time is dropped', () => {
    sessionStorage.setItem('quilltip:signed-out-this-device', '1')
    expect(takeSignedOutThisDevice()).toBe(false)
  })
})

describe('when the sign-out code cannot load', () => {
  let replaced: string[]
  beforeEach(() => {
    replaced = []
    localStorage.clear()
    localStorage.setItem(TOKEN, 't')
    localStorage.setItem(REFRESH, 'r')
    localStorage.setItem(RECORD, '{}')
    vi.spyOn(window.location, 'replace').mockImplementation((url) => {
      replaced.push(String(url))
    })
  })
  afterEach(() => {
    vi.restoreAllMocks()
    localStorage.clear()
  })

  it('still asks the server, forgets remembered wallets, and erases', async () => {
    const signOut = vi.fn(async () => {
      localStorage.removeItem(TOKEN)
      localStorage.removeItem(REFRESH)
    })
    sessionStorage.setItem(
      'quilltip:passkey:lost',
      JSON.stringify({
        id: 'AAAAAAAAAAAAAAAAAAAAAA',
        until: Date.now() + 60_000,
        at: Date.now(),
      })
    )
    expect(await endOnThisDevice(signOut)).toBe(true)
    // A lost passkey's id kept in this tab goes too.
    expect(sessionStorage.getItem('quilltip:passkey:lost')).toBeNull()
    expect(signOut).toHaveBeenCalledTimes(1)
    expect(localStorage.getItem(RECORD)).toBeNull()
    expect(localStorage.getItem(REFRESH)).toBeNull()
    expect(replaced).toEqual(['/signin'])
    // The server answered: nothing to say on the sign-in page.
    expect(takeSignedOutThisDevice()).toBe(false)
  })

  it('goes to the sign-in page only, with the way back it was given', async () => {
    const ends = async (signedOutTo?: string) => {
      replaced = []
      expect(await endOnThisDevice(null, undefined, signedOutTo)).toBe(true)
      return replaced
    }
    expect(await ends('/signin?returnTo=%2Fyou')).toEqual([
      '/signin?returnTo=%2Fyou',
    ])
    for (const other of [
      undefined,
      '/',
      '/you',
      '/signin',
      '/signin/reset?returnTo=%2Fyou',
      '/signin_?returnTo=%2Fyou',
      '//signin?returnTo=%2Fyou',
      '/you?next=/signin?returnTo=%2Fyou',
      'https://quilltip.example/signin?returnTo=%2Fyou',
    ])
      expect(await ends(other), String(other)).toEqual(['/signin'])
  })

  it('erases under the refresh lock, after a refresh under way', async () => {
    const lock = locks()
    vi.stubGlobal('navigator', { locks: lock.manager })
    const release = lock.hold(refreshWrites(localStorage as unknown as Memory))
    const ended = endOnThisDevice(never, 100)
    await vi.advanceTimersByTimeAsync(400)
    expect(lock.requested).toEqual([REFRESH_LOCK])
    release()
    expect(await ended).toBe(true)
    expect(localStorage.getItem(TOKEN)).toBeNull()
    expect(localStorage.getItem(REFRESH)).toBeNull()
  })

  it('erases again as the page goes', async () => {
    expect(await endOnThisDevice(null)).toBe(true)
    localStorage.setItem(REFRESH, 'late')
    window.dispatchEvent(new Event('pagehide'))
    expect(localStorage.getItem(REFRESH)).toBeNull()
  })

  it('marks a legacy page signed in, settles the session and drops the kept intent', async () => {
    expect(saveIntent(TIP)).toBe(true)
    signInSession.markSignedIn()
    expect(localStorage.getItem(SIGNED_IN_MARKER)).toBeNull()
    // The marker is set before the server call, while the token is held.
    let markedFirst = false
    await endOnThisDevice(async () => {
      markedFirst = localStorage.getItem(SIGNED_IN_MARKER) === '1'
    })
    expect(markedFirst).toBe(true)
    expect(localStorage.getItem(SIGNED_IN_MARKER)).toBe('1')
    expect(readIntent()).toBeNull()
    expect(signInSession.confirmingSince()).toBeNull()
  })

  it('a second press joins the first', async () => {
    const signOut = vi.fn(never)
    const first = endOnThisDevice(signOut)
    const second = endOnThisDevice(signOut)
    expect(second).toBe(first)
    await vi.advanceTimersByTimeAsync(SIGN_OUT_SERVER_LIMIT_MS)
    expect(await first).toBe(true)
    expect(signOut).toHaveBeenCalledTimes(1)
    expect(replaced).toEqual(['/signin'])
  })

  it('a server that never answers is waited for only up to the limit', async () => {
    const ended = endOnThisDevice(never)
    await vi.advanceTimersByTimeAsync(SIGN_OUT_SERVER_LIMIT_MS - 1)
    expect(replaced).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(await ended).toBe(true)
    expect(localStorage.getItem(TOKEN)).toBeNull()
    expect(localStorage.getItem(RECORD)).toBeNull()
    expect(replaced).toEqual(['/signin'])
    expect(takeSignedOutThisDevice()).toBe(true)
  })
})

import { markRetirement } from '@/shell/signOut/retirement'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  SIGNED_IN_MARKER,
  SIGN_OUT_SERVER_LIMIT_MS,
  isSigningOut,
  markSignedIn,
  settleSignedOut,
  signOutHere,
} from '@/shell/signOut/session'
import { signInHref } from '@/shell/signIn'
import { REMEMBERED_WALLET_PREFIX } from '@/lib/wallet/remembered-wallet'

/** localStorage in memory. */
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

const TOKEN = '__convexAuthJWT_example'
const RECORD = `${REMEMBERED_WALLET_PREFIX}user1`
const KIT = '@StellarWalletsKit/activeAddress'
const WHO = { userId: 'user-1' }
const walletKeys = (storage: ReturnType<typeof memoryStorage>) =>
  [...storage.map.keys()].filter((k) => k === RECORD || k.startsWith('@'))

afterEach(() => vi.unstubAllGlobals())

describe('the signed-in marker', () => {
  it('says only that this browser was signed in', () => {
    const storage = memoryStorage({ [TOKEN]: 't' })
    markSignedIn(storage)
    expect(storage.getItem(SIGNED_IN_MARKER)).toBe('1')
  })

  it('finishes a sign-out made where the shell did not see it', async () => {
    // Signed out on a legacy page: the token is gone, the marker is not.
    const storage = memoryStorage({
      [SIGNED_IN_MARKER]: '1',
      [RECORD]: '{}',
      [KIT]: 'G...',
    })
    expect(isSigningOut(storage)).toBe(true)
    const run = vi.fn(async () => {})
    expect(await settleSignedOut(storage, run)).toBe(true)
    expect(run).toHaveBeenCalledOnce()
    expect(storage.getItem(SIGNED_IN_MARKER)).toBeNull()
    expect(walletKeys(storage)).toEqual([])
    // Once is enough.
    expect(await settleSignedOut(storage, run)).toBe(false)
    expect(run).toHaveBeenCalledOnce()
  })

  it('does nothing while a token is held', async () => {
    const storage = memoryStorage({
      [TOKEN]: 't',
      [SIGNED_IN_MARKER]: '1',
      [RECORD]: '{}',
    })
    const run = vi.fn(async () => {})
    expect(await settleSignedOut(storage, run)).toBe(false)
    expect(run).not.toHaveBeenCalled()
    expect(storage.getItem(RECORD)).toBe('{}')
  })

  it('leaves no wallet record for a signed-out browser, marker or not', async () => {
    const storage = memoryStorage({ [RECORD]: '{}', [KIT]: 'G...' })
    expect(await settleSignedOut(storage, async () => {})).toBe(false)
    expect(walletKeys(storage)).toEqual([])
  })
})

describe('a sign-out always ends on this device', () => {
  const REFRESH = '__convexAuthRefreshToken_example'

  it('a server that answers in time: confirmed, and the library erased the sign-in', async () => {
    const storage = memoryStorage({
      [TOKEN]: 't',
      [REFRESH]: 'r',
      [SIGNED_IN_MARKER]: '1',
    })
    const cleanups = vi.fn(async () => {})
    const outcome = await signOutHere(
      async () => {
        storage.removeItem(TOKEN)
        storage.removeItem(REFRESH)
      },
      storage,
      WHO,
      cleanups,
      null
    )
    expect(outcome).toBe('confirmed')
    expect(cleanups).toHaveBeenCalledTimes(1)
    expect(storage.getItem(SIGNED_IN_MARKER)).toBeNull()
  })

  it('a server that never answers: past the limit the stored sign-in is erased here, the cleanups run, and it says so', async () => {
    vi.useFakeTimers()
    try {
      const storage = memoryStorage({
        [TOKEN]: 't',
        [REFRESH]: 'r',
        [SIGNED_IN_MARKER]: '1',
        unrelated: 'kept',
      })
      const cleanups = vi.fn(async () => {})
      let settled = false
      const outcome = signOutHere(
        () => new Promise<void>(() => {}),
        storage,
        WHO,
        cleanups,
        null
      ).finally(() => (settled = true))
      await vi.advanceTimersByTimeAsync(SIGN_OUT_SERVER_LIMIT_MS - 1)
      // Still waiting for the server, the sign-in still stored.
      expect(settled).toBe(false)
      expect(storage.getItem(TOKEN)).toBe('t')
      await vi.advanceTimersByTimeAsync(1)
      expect(await outcome).toBe('this-device')
      expect([...storage.map.keys()]).toEqual(['unrelated'])
      expect(cleanups).toHaveBeenCalledTimes(1)
      expect(isSigningOut()).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps sign-out unconfirmed when storage refuses to erase the refresh token', async () => {
    const storage = memoryStorage({ [TOKEN]: 't', [REFRESH]: 'r' })
    const remove = storage.removeItem.bind(storage)
    storage.removeItem = (key: string) => {
      if (key === REFRESH) throw new Error('Read-only storage')
      remove(key)
    }
    const cleanup = vi.fn(async () => {})
    const result = await signOutHere(
      () => new Promise<void>(() => {}),
      storage,
      WHO,
      cleanup,
      null,
      1
    )
    expect(result).toBe('unverified')
    expect(storage.getItem(REFRESH)).toBe('r')
    expect(cleanup).not.toHaveBeenCalled()
    expect(isSigningOut()).toBe(false)
  })

  it('a resolved call with a retained credential stays unverified until a retry erases it', async () => {
    const storage = memoryStorage({ [REFRESH]: 'r' })
    const cleanup = vi.fn(async () => {})
    const remove = storage.removeItem
    storage.removeItem = () => {}
    const attempt = () =>
      signOutHere(async () => {}, storage, WHO, cleanup, null)
    expect(await attempt()).toBe('unverified')
    expect(cleanup).not.toHaveBeenCalled()
    expect(isSigningOut()).toBe(false)
    storage.removeItem = remove
    expect(await attempt()).toBe('confirmed')
    expect(storage.getItem(REFRESH)).toBeNull()
  })

  it('a rejected call with no stored sign-in confirms only local sign-out', async () => {
    const storage = memoryStorage({ [TOKEN]: 't', [SIGNED_IN_MARKER]: '1' })
    const outcome = await signOutHere(
      async () => {
        storage.removeItem(TOKEN)
        throw new Error('already signed out')
      },
      storage,
      WHO,
      async () => {},
      null
    )
    expect(outcome).toBe('this-device')
  })
})

describe('signing out here', () => {
  it('leaves no wallet record when a wallet writes during sign-out', async () => {
    const storage = memoryStorage({
      [TOKEN]: 't',
      [SIGNED_IN_MARKER]: '1',
      [RECORD]: '{}',
    })
    await signOutHere(
      async () => {
        storage.setItem(KIT, 'G...') // the kit's teardown, before the token goes
        storage.removeItem(TOKEN)
        storage.setItem(RECORD, '{}') // and after it
      },
      storage,
      WHO
    )
    expect(walletKeys(storage)).toEqual([])
    expect(storage.getItem(SIGNED_IN_MARKER)).toBeNull()
  })

  it('runs the actions before sign-out while the session is held, then signs out', async () => {
    const storage = memoryStorage({ [TOKEN]: 't', [SIGNED_IN_MARKER]: '1' })
    const order: string[] = []
    await signOutHere(
      async () => {
        order.push(
          `sign out (token ${storage.getItem(TOKEN) ? 'held' : 'gone'})`
        )
        storage.removeItem(TOKEN)
      },
      storage,
      WHO,
      async () => void order.push('cleanups'),
      async () => {
        order.push(`before (token ${storage.getItem(TOKEN) ? 'held' : 'gone'})`)
        return []
      }
    )
    expect(order).toEqual([
      'before (token held)',
      'sign out (token held)',
      'cleanups',
    ])
  })

  it('runs no action before sign-out when the session already ended', async () => {
    const storage = memoryStorage({ [SIGNED_IN_MARKER]: '1' })
    const before = vi.fn(async () => [])
    await signOutHere(
      async () => {},
      storage,
      WHO,
      async () => {},
      before
    )
    expect(before).not.toHaveBeenCalled()
  })

  it('signs out even when an action before it fails', async () => {
    const storage = memoryStorage({ [TOKEN]: 't', [SIGNED_IN_MARKER]: '1' })
    const signOut = vi.fn(async () => void storage.removeItem(TOKEN))
    await signOutHere(
      signOut,
      storage,
      WHO,
      async () => {},
      async () => {
        throw new Error('offline')
      }
    )
    expect(signOut).toHaveBeenCalledTimes(1)
  })

  it('gives the actions who is signing out, and the cleanups what did not finish', async () => {
    const storage = memoryStorage({ [TOKEN]: 't', [SIGNED_IN_MARKER]: '1' })
    const before = vi.fn(async () => ['quick-tip keys'])
    const run = vi.fn(async () => {})
    await signOutHere(
      async () => void storage.removeItem(TOKEN),
      storage,
      { userId: null },
      run,
      before
    )
    expect(before).toHaveBeenCalledWith({ userId: null })
    expect(run).toHaveBeenCalledWith({ unfinished: ['quick-tip keys'] })
  })

  it('tells the cleanups nothing is known on a later page', async () => {
    const storage = memoryStorage({ [SIGNED_IN_MARKER]: '1' })
    const run = vi.fn(async () => {})
    expect(await settleSignedOut(storage, run)).toBe(true)
    expect(run).toHaveBeenCalledWith({ unfinished: [] })
  })

  it('removes a record a teardown writes after sign-out on the next load', async () => {
    const storage = memoryStorage({ [TOKEN]: 't', [SIGNED_IN_MARKER]: '1' })
    await signOutHere(async () => void storage.removeItem(TOKEN), storage, WHO)
    storage.setItem(RECORD, '{}') // a late teardown
    await settleSignedOut(storage, async () => {}) // the next shell load
    expect(walletKeys(storage)).toEqual([])
  })

  it('finishes on the next page when the page changes mid sign-out', async () => {
    const page = new EventTarget()
    vi.stubGlobal('window', page)
    // A module of its own: this sign-out never ends, as the page left.
    vi.resetModules()
    const { signOutHere, settleSignedOut } =
      await import('@/shell/signOut/session')
    const storage = memoryStorage({
      [TOKEN]: 't',
      [SIGNED_IN_MARKER]: '1',
      [RECORD]: '{}',
    })
    const run = vi.fn(async () => {})
    // The token goes, then the page leaves before the server answers. (No
    // actions before sign-out here: those are tested on their own.)
    void signOutHere(
      () =>
        new Promise<void>(() => {
          storage.removeItem(TOKEN)
          storage.setItem(KIT, 'G...')
        }),
      storage,
      WHO,
      run,
      null
    )
    page.dispatchEvent(new Event('pagehide'))
    expect(walletKeys(storage)).toEqual([])
    expect(run).not.toHaveBeenCalled()
    // The next shell page.
    expect(await settleSignedOut(storage, run)).toBe(true)
    expect(run).toHaveBeenCalledOnce()
    expect(storage.getItem(SIGNED_IN_MARKER)).toBeNull()
  })

  it('writes no return path while signing out', async () => {
    const storage = memoryStorage({ [TOKEN]: 't', [SIGNED_IN_MARKER]: '1' })
    expect(signInHref('/shelf', storage)).toBe('/login?returnTo=%2Fshelf')
    expect(signInHref()).toBe('/login')
    expect(signInHref('https://evil.example/x')).toBe('/login?returnTo=%2F')
    let during = ''
    await signOutHere(
      async () => {
        during = signInHref('/shelf')
        storage.removeItem(TOKEN)
      },
      storage,
      WHO
    )
    expect(during).toBe('/login')
    expect(signInHref('/shelf', storage)).toBe('/login?returnTo=%2Fshelf')
  })
})

describe('server retirement and voluntary sign-out', () => {
  it('keeps protected keys on retirement and clears identifying records', async () => {
    const storage = memoryStorage({ [RECORD]: '{}' })
    markRetirement(storage)
    const run = vi.fn(async () => {})
    await settleSignedOut(storage, run)
    expect(run).toHaveBeenCalledWith({ unfinished: [], retired: true })
    expect(storage.map.size).toBe(0)
  })
  it('finishes explicit cleanup even if the session retires while signing out', async () => {
    const storage = memoryStorage({ [TOKEN]: 'synthetic' })
    markSignedIn(storage)
    const run = vi.fn(async () => {})
    await signOutHere(
      async () => {
        markRetirement(storage)
        storage.removeItem(TOKEN)
      },
      storage,
      WHO,
      run,
      null
    )
    expect(run).toHaveBeenCalledExactlyOnceWith({ unfinished: [] })
    expect(storage.map.size).toBe(0)
  })
})

describe('legacy tip storage at sign-out', () => {
  const legacyAndPresent = () => ({
    // Retired v1 + v2 tip entries across two accounts.
    'quilltip:pendingTipIntent': '{}',
    'quilltip:pendingArticleTipReceipts': '[]',
    'quilltip:pendingArticleTipReceipt:v2:a:b:TESTNET': '{}',
    'quilltip:xlm_usd_tip_rate_v1': '{}',
    'quilltip:tip-basket:v2:user1': '{"items":[]}',
    'quilltip:tip-basket:v2:user2': '{"items":[]}',
    'quilltip:tip-pending:v2:user1:article:a': '{"tx":"1"}',
    'quilltip:tip-pending:v2:user2:highlight:h': '{"tx":"2"}',
    // Remembered wallet (cleared by sign-out).
    [RECORD]: '{}',
    // Present keys that must stay untouched.
    'quilltip-balance-tips': '[{"requestId":"r1"}]',
    'quilltip-balance-outbox': '[{"requestId":"r0"}]',
    'qt:first-tip:left': '[{"id":"l1"}]',
    'qt:first-tip:started': '{"id":"s1"}',
    'quilltip:passkey:lost': '{"c":"ch1"}',
    'quilltip:passkey:close': '{"c":"ch1","k":"secret"}',
    'quilltip:passkey:hint': '{"at":1,"until":2}',
    'quilltip:drafts-here': '1',
    'quilltip:published-drafts:v1': '[]',
    'quilltip:draft-emergency:v1': '{"title":"Draft"}',
  })

  const expectedRemaining = [
    'qt:first-tip:left',
    'qt:first-tip:started',
    'quilltip-balance-outbox',
    'quilltip-balance-tips',
    'quilltip:draft-emergency:v1',
    'quilltip:drafts-here',
    'quilltip:passkey:close',
    'quilltip:passkey:hint',
    'quilltip:passkey:lost',
    'quilltip:published-drafts:v1',
  ]

  it('clears both accounts’ old tip entries and remembered wallet while keeping drafts, outbox, saved first tip and passkey notes', async () => {
    const storage = memoryStorage({
      [TOKEN]: 't',
      [SIGNED_IN_MARKER]: '1',
      ...legacyAndPresent(),
    })
    const outcome = await signOutHere(
      async () => void storage.removeItem(TOKEN),
      storage,
      WHO,
      async () => {},
      null
    )
    expect(outcome).toBe('confirmed')
    expect([...storage.map.keys()].sort()).toEqual(expectedRemaining)
  })

  it('clears old tip entries on an already signed-out load with no marker', async () => {
    const storage = memoryStorage(legacyAndPresent())
    expect(await settleSignedOut(storage, async () => {})).toBe(false)
    expect([...storage.map.keys()].sort()).toEqual(expectedRemaining)
  })

  it('does not stop or delay sign-out when removing an old tip key throws', async () => {
    const inner = memoryStorage({
      [TOKEN]: 't',
      [SIGNED_IN_MARKER]: '1',
      ...legacyAndPresent(),
    })
    const flaky = {
      get length() {
        return inner.length
      },
      key: (i: number) => inner.key(i),
      getItem: (k: string) => inner.getItem(k),
      setItem: (k: string, v: string) => inner.setItem(k, v),
      removeItem: (k: string) => {
        if (k === 'quilltip:tip-basket:v2:user1') throw new Error('blocked')
        inner.removeItem(k)
      },
    }
    const outcome = await signOutHere(
      async () => void inner.removeItem(TOKEN),
      flaky,
      WHO,
      async () => {},
      null
    )
    expect(outcome).toBe('confirmed')
    expect(inner.getItem('quilltip:tip-basket:v2:user2')).toBeNull()
    expect(inner.getItem('quilltip:tip-pending:v2:user1:article:a')).toBeNull()
    expect(
      inner.getItem('quilltip:tip-pending:v2:user2:highlight:h')
    ).toBeNull()
    expect(inner.getItem(RECORD)).toBeNull()
    expect(inner.getItem('quilltip:draft-emergency:v1')).toBe(
      '{"title":"Draft"}'
    )
    expect(inner.getItem('quilltip-balance-tips')).toBe('[{"requestId":"r1"}]')
  })
})

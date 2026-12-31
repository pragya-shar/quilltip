// @vitest-environment happy-dom
// One page load, one account (components/providers/AuthSessionProvider.tsx,
// lib/auth/accountMove.ts), on a real Convex client whose socket is a fake
// that records each frame the client sends. A page load takes the first
// account; a token for another account, or its own token leaving storage,
// retires it: the provider gets a client that never takes a token, the
// earlier client closes, and nothing more leaves the earlier socket.
import { makeFunctionReference } from 'convex/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GatedConvexClient } from '@/components/providers/AuthSessionProvider'

const ADDRESS = 'https://local.convex.cloud'
const KEY = `__convexAuthJWT_${ADDRESS.replace(/[^a-zA-Z0-9]/g, '')}`
const REFRESH = `__convexAuthRefreshToken_${ADDRESS.replace(/[^a-zA-Z0-9]/g, '')}`
/** What a retired page replaces (lib/auth/retiredSessionWrites.ts). */
const setItem = Storage.prototype.setItem
/** A write as a browser resolves it, through Storage.prototype: happy-dom
 * binds each method to its storage on first use. */
const store = (key: string, value: string) =>
  Storage.prototype.setItem.call(localStorage, key, value)

const token = (sub: string) =>
  `h.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.s`

/** Every socket the clients open, with the frames each sent. */
let sockets: FakeSocket[] = []
class FakeSocket {
  static CONNECTING = 0
  static OPEN = 1
  static CLOSING = 2
  static CLOSED = 3
  readyState = 0
  frames: string[] = []
  onopen?: () => void
  onclose?: (event: { code: number; reason: string }) => void
  onmessage?: unknown
  onerror?: unknown
  constructor() {
    sockets.push(this)
    setTimeout(() => {
      if (this.readyState !== 0) return
      this.readyState = 1
      this.onopen?.()
    }, 0)
  }
  send(data: string) {
    this.frames.push((JSON.parse(data) as { type: string }).type)
  }
  close() {
    this.readyState = 3
    setTimeout(() => this.onclose?.({ code: 1000, reason: '' }), 0)
  }
  addEventListener() {}
  removeEventListener() {}
}

let reloads: ReturnType<typeof vi.fn<() => void>>
let move: typeof import('@/lib/auth/accountMove')
let added: [
  string,
  EventListenerOrEventListenerObject,
  boolean | AddEventListenerOptions | undefined,
][] = []

beforeEach(async () => {
  vi.resetModules()
  sockets = []
  sessionStorage.clear()
  localStorage.clear()
  window.history.replaceState(null, '', '/write')
  reloads = vi.fn<() => void>()
  vi.spyOn(window.location, 'reload').mockImplementation(reloads)
  const add = window.addEventListener.bind(window)
  vi.spyOn(window, 'addEventListener').mockImplementation(
    (type: string, listener: EventListenerOrEventListenerObject, options?) => {
      added.push([type, listener, options])
      add(type, listener, options)
    }
  )
  move = await import('@/lib/auth/accountMove')
  // What the client loads the check through, loaded once ahead.
  await import('@/shell/signOut/session')
}, 20_000)

afterEach(() => {
  vi.restoreAllMocks()
  Storage.prototype.setItem = setItem
  for (const [type, listener, options] of added)
    window.removeEventListener(type, listener, options)
  added = []
})

const settle = () => new Promise((done) => setTimeout(done, 5))

/** A client with the fake socket, and what the provider would put in its
 * place. */
async function client() {
  const { GatedConvexClient } =
    await import('@/components/providers/AuthSessionProvider')
  const gate = new GatedConvexClient(ADDRESS, {
    webSocketConstructor: FakeSocket as unknown as typeof WebSocket,
    unsavedChangesWarning: false,
  })
  const swaps: GatedConvexClient[] = []
  gate.swap = (fresh) => swaps.push(fresh)
  return { gate, swaps }
}

/** Signs `gate` in as `sub`, the way the provider does, on an open socket. */
async function signedIn(gate: GatedConvexClient, sub: string) {
  localStorage.setItem(KEY, token(sub))
  gate.setAuth(async () => localStorage.getItem(KEY))
  // The check loads with the sign-out session module, the first time.
  await vi.waitFor(() => expect(gate.handed).toBe(token(sub)), {
    timeout: 5_000,
  })
  await settle()
}

/** What another tab's storage write looks like here. */
function storedElsewhere(value: string | null, key: string | null = KEY) {
  if (key === KEY) {
    if (value === null) localStorage.removeItem(KEY)
    else localStorage.setItem(KEY, value)
  }
  window.dispatchEvent(
    new StorageEvent('storage', {
      key,
      newValue: value,
      storageArea: localStorage,
    })
  )
}

/** The browser's \`pageshow\`, restored from the back-forward cache or not. */
const shown = (persisted: boolean) =>
  Object.assign(new Event('pageshow'), { persisted })

const closed = (gate: GatedConvexClient) =>
  (gate as unknown as { closed: boolean }).closed

describe('the account a page load takes', () => {
  it('is the first one; a refresh and a new session of it pass', async () => {
    const { gate, swaps } = await client()
    await signedIn(gate, 'x|s1')
    expect(gate.bound).toBe('x')
    await signedIn(gate, 'x|s2')
    expect(gate.bound).toBe('x')
    expect(swaps).toEqual([])
    expect(gate.retired).toBeUndefined()
  })

  it('goes on with the new session another tab stored, though the auth library still holds the one before', async () => {
    const { gate, swaps } = await client()
    localStorage.setItem(KEY, token('x|s1'))
    // The library has not read the other tab's write yet.
    gate.setAuth(async () => token('x|s1'))
    await vi.waitFor(() => expect(gate.handed).toBe(token('x|s1')))
    storedElsewhere(token('x|s2'))
    await vi.waitFor(() => expect(gate.handed).toBe(token('x|s2')))
    expect(swaps).toEqual([])
    expect(gate.retired).toBeUndefined()
  })

  it('is kept when another account is stored and no event has said so yet', async () => {
    const { gate } = await client()
    await signedIn(gate, 'x|s1')
    localStorage.setItem(KEY, token('y|s9'))
    const answer = await move.checked(gate, [async () => token('x|s1')], {
      forceRefreshToken: false,
    })
    expect(answer).toBe(token('x|s1'))
  })

  it('is never one whose token does not read', async () => {
    const { gate } = await client()
    const answer = await move.checked(gate, [async () => 'not a token'], {
      forceRefreshToken: false,
    })
    expect(answer).toBeNull()
    expect(gate.bound).toBeUndefined()
    expect(gate.retired).toBeUndefined()
  })
})

describe('a token for another account', () => {
  it('in the token fetch: the client is closed before the fetch answers, and the page loads once', async () => {
    const { gate, swaps } = await client()
    await signedIn(gate, 'x|s1')
    const order: string[] = []
    const close = gate.close.bind(gate)
    gate.close = () => {
      order.push('closed')
      return close()
    }
    const answer = move
      .checked(gate, [async () => token('y|s9')], { forceRefreshToken: true })
      .then((value) => order.push(`answered ${value}`))
    await answer
    expect(order).toEqual(['closed', 'answered null'])
    expect(swaps).toHaveLength(1)
    expect(swaps[0]!.retired).toBe(true)
    expect(swaps[0]!.bound).toBe('x')
    expect(reloads).toHaveBeenCalledTimes(1)
  })

  it('whose account does not read: retires a page that holds one', async () => {
    const { gate, swaps } = await client()
    await signedIn(gate, 'x|s1')
    const answer = await move.checked(gate, [async () => 'not a token'], {
      forceRefreshToken: true,
    })
    expect(answer).toBeNull()
    expect(swaps).toHaveLength(1)
    expect(closed(gate)).toBe(true)
  })

  it('stored by another tab, on a running socket: no frame leaves it after', async () => {
    const { gate, swaps } = await client()
    await signedIn(gate, 'x|s1')
    const socket = sockets[0]!
    expect(socket.readyState).toBe(1)
    const before = socket.frames.length
    storedElsewhere(token('y|s9'))
    expect(swaps).toHaveLength(1)
    expect(closed(gate)).toBe(true)
    // A reconnect would send again: none comes.
    window.dispatchEvent(new Event('online'))
    await settle()
    await settle()
    expect(socket.frames.slice(before)).toEqual([])
    expect(sockets).toHaveLength(1)
  })

  it('on a paused socket, with a mutation held back: nothing is ever sent', async () => {
    const { gate, swaps } = await client()
    await signedIn(gate, 'x|s1')
    const socket = sockets[0]!
    let answer!: (value: string) => void
    gate.setAuth(() => new Promise<string>((done) => (answer = done)))
    await settle()
    const before = socket.frames.length
    void gate
      .mutation(makeFunctionReference<'mutation'>('articles:createDraft'), {})
      .catch(() => {})
    localStorage.setItem(KEY, token('y|s9'))
    answer(token('y|s9'))
    await settle()
    expect(swaps).toHaveLength(1)
    expect(closed(gate)).toBe(true)
    window.dispatchEvent(new Event('online'))
    await settle()
    await settle()
    expect(socket.frames.slice(before)).toEqual([])
  })

  it('stored by another tab while the socket is paused: nothing is sent', async () => {
    const { gate, swaps } = await client()
    await signedIn(gate, 'x|s1')
    const socket = sockets[0]!
    let answer!: (value: string) => void
    gate.setAuth(() => new Promise<string>((done) => (answer = done)))
    await settle()
    const before = socket.frames.length
    storedElsewhere(token('y|s9'))
    expect(swaps).toHaveLength(1)
    answer(token('x|s1'))
    await settle()
    await settle()
    expect(socket.frames.slice(before)).toEqual([])
  })
})

describe('a retired page load', () => {
  it('a fetch under way when it is retired answers none', async () => {
    const { gate } = await client()
    await signedIn(gate, 'x|s1')
    let answer!: (value: string) => void
    const answered = move.checked(
      gate,
      [() => new Promise<string>((done) => (answer = done))],
      { forceRefreshToken: true }
    )
    storedElsewhere(token('y|s9'))
    answer(token('x|s1'))
    expect(await answered).toBeNull()
  })

  it('stores no session of its account again; another account’s is stored', async () => {
    const { gate } = await client()
    await signedIn(gate, 'x|s1')
    storedElsewhere(null)
    // A refresh under way answers.
    store(KEY, token('x|s1'))
    store(REFRESH, 'r2|s1')
    expect(localStorage.getItem(KEY)).toBeNull()
    expect(localStorage.getItem(REFRESH)).toBeNull()
    store(KEY, token('y|s9'))
    store(REFRESH, 'r1|s9')
    expect(localStorage.getItem(KEY)).toBe(token('y|s9'))
    expect(localStorage.getItem(REFRESH)).toBe('r1|s9')
  })

  it('its new client, given the token it was retired for: no second load', async () => {
    const { gate, swaps } = await client()
    await signedIn(gate, 'x|s1')
    storedElsewhere(token('y|s9'))
    expect(reloads).toHaveBeenCalledTimes(1)
    await move.checked(swaps[0]!, [async () => token('y|s9')], {
      forceRefreshToken: false,
    })
    expect(reloads).toHaveBeenCalledTimes(1)
  })

  it('its new client takes no token, of either account', async () => {
    const { gate, swaps } = await client()
    await signedIn(gate, 'x|s1')
    storedElsewhere(token('y|s9'))
    const fresh = swaps[0]!
    for (const sub of ['x|s1', 'y|s9'])
      expect(
        await move.checked(fresh, [async () => token(sub)], {
          forceRefreshToken: false,
        })
      ).toBeNull()
    expect(fresh.bound).toBe('x')
  })

  it('another account stored later (another tab): no second load', async () => {
    const { gate, swaps } = await client()
    await signedIn(gate, 'x|s1')
    storedElsewhere(null)
    expect(reloads).toHaveBeenCalledTimes(1)
    for (const sub of ['y|s9', 'x|s3']) {
      storedElsewhere(token(sub))
      expect(
        await move.checked(swaps[0]!, [async () => token(sub)], {
          forceRefreshToken: false,
        })
      ).toBeNull()
    }
    expect(reloads).toHaveBeenCalledTimes(1)
  })

  it('a refused load is not asked again: not on focus, a return to view, or a later show', async () => {
    const { gate } = await client()
    await signedIn(gate, 'x|s1')
    storedElsewhere(token('y|s9'))
    expect(reloads).toHaveBeenCalledTimes(1)
    window.dispatchEvent(new Event('focus'))
    document.dispatchEvent(new Event('visibilitychange'))
    window.dispatchEvent(shown(true))
    expect(reloads).toHaveBeenCalledTimes(1)
  })

  it('on a sign-in page: no load of its own', async () => {
    window.history.replaceState(null, '', '/signin?returnTo=%2Fwrite')
    const { gate, swaps } = await client()
    await signedIn(gate, 'x|s1')
    storedElsewhere(token('y|s9'))
    expect(swaps).toHaveLength(1)
    expect(reloads).not.toHaveBeenCalled()
  })
})

describe('what the page learns from another tab', () => {
  it('its own token removed (a sign-out there): retired, and loads once', async () => {
    const { gate, swaps } = await client()
    await signedIn(gate, 'x|s1')
    storedElsewhere(null)
    expect(swaps).toHaveLength(1)
    expect(closed(gate)).toBe(true)
    expect(reloads).toHaveBeenCalledTimes(1)
  })

  it('is acted on before any storage listener the page added later (as the auth library does)', async () => {
    const { gate } = await client()
    const seen: (boolean | undefined)[] = []
    window.addEventListener('storage', () => seen.push(gate.retired))
    await signedIn(gate, 'x|s1')
    storedElsewhere(token('y|s9'))
    expect(seen).toEqual([true])
  })

  it('a new session of the same account: taken at once, no retirement', async () => {
    const { gate, swaps } = await client()
    await signedIn(gate, 'x|s1')
    const setAuth = vi.spyOn(gate, 'setAuth')
    storedElsewhere(token('x|s2'))
    expect(setAuth).toHaveBeenCalledTimes(1)
    await settle()
    await settle()
    expect(gate.handed).toBe(token('x|s2'))
    expect(swaps).toEqual([])
  })

  it('reads the stored value, not the event, and only its own key in lasting storage', async () => {
    const { gate, swaps } = await client()
    await signedIn(gate, 'x|s1')
    const setAuth = vi.spyOn(gate, 'setAuth')
    // An event that says another account while storage still holds this one.
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: KEY,
        newValue: token('y|s9'),
        storageArea: localStorage,
      })
    )
    storedElsewhere(token('y|s9'), '__convexAuthJWT_another')
    sessionStorage.setItem(KEY, token('y|s9'))
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: KEY,
        newValue: token('y|s9'),
        storageArea: sessionStorage,
      })
    )
    expect(swaps).toEqual([])
    expect(setAuth).not.toHaveBeenCalled()
  })

  it('a page load that never held an account: nothing', async () => {
    const { gate, swaps } = await client()
    // Signed out, with the watcher on.
    await move.checked(gate, [async () => null], { forceRefreshToken: false })
    storedElsewhere(token('y|s9'))
    storedElsewhere(null)
    expect(swaps).toEqual([])
    expect(gate.retired).toBeUndefined()
  })

  it('an event for another key or storage area is no reason to read its own key', async () => {
    const { gate, swaps } = await client()
    await signedIn(gate, 'x|s1')
    // Its own key changed with no event of its own (as in this tab).
    localStorage.setItem(KEY, token('y|s9'))
    storedElsewhere(token('y|s9'), '__convexAuthJWT_another')
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: KEY,
        newValue: token('y|s9'),
        storageArea: sessionStorage,
      })
    )
    expect(swaps).toEqual([])
  })
})

describe('the sign-in entry', () => {
  let assigns: ReturnType<typeof vi.fn<(to: string | URL) => void>>
  beforeEach(() => {
    assigns = vi.fn<(to: string | URL) => void>()
    vi.spyOn(window.location, 'assign').mockImplementation(assigns)
  })

  /** Convex Auth's sign-in as this tab sees it: it stores the new session
   * itself, so no storage event arrives here. */
  const signingInAs = (sub: string, during?: () => Promise<void>) =>
    vi.fn(async () => {
      await during?.()
      localStorage.setItem(KEY, token(sub))
      return { signingIn: true }
    })

  const enter = (
    gate: GatedConvexClient,
    signIn: ReturnType<typeof signingInAs>,
    flow = 'signIn'
  ) => move.enter(gate, signIn, 'password', { flow })

  it('a page with no account and no stored session signs in, and goes on', async () => {
    const { gate } = await client()
    const signIn = signingInAs('y|s9')
    await expect(enter(gate, signIn)).resolves.toEqual({ signingIn: true })
    expect(signIn).toHaveBeenCalledTimes(1)
    expect(reloads).not.toHaveBeenCalled()
    expect(assigns).not.toHaveBeenCalled()
  })

  it('a page that holds an account signs nothing in: it loads afresh', async () => {
    const { gate } = await client()
    await signedIn(gate, 'x|s1')
    const socket = sockets[0]!
    const before = socket.frames.length
    const signIn = signingInAs('y|s9')
    await expect(enter(gate, signIn)).rejects.toThrow('moved')
    expect(signIn).not.toHaveBeenCalled()
    expect(reloads).toHaveBeenCalledTimes(1)
    expect(socket.frames.slice(before)).toEqual([])
  })

  it('a page that holds an account signs nothing in, also before it hears its session go', async () => {
    const { gate } = await client()
    await signedIn(gate, 'x|s1')
    // Removed by another tab; this page has not heard it yet.
    localStorage.removeItem(KEY)
    const signIn = signingInAs('y|s9')
    await expect(enter(gate, signIn)).rejects.toThrow('moved')
    expect(signIn).not.toHaveBeenCalled()
    expect(reloads).toHaveBeenCalledTimes(1)
  })

  it('a retired page signs nothing in, whatever it holds', async () => {
    const { gate } = await client()
    gate.retired = true
    const signIn = signingInAs('y|s9')
    await expect(enter(gate, signIn)).rejects.toThrow('moved')
    expect(signIn).not.toHaveBeenCalled()
    expect(reloads).toHaveBeenCalledTimes(1)
  })

  it('a page with a session stored by another tab signs nothing in: it loads afresh', async () => {
    const { gate } = await client()
    localStorage.setItem(KEY, token('x|s1'))
    const signIn = signingInAs('y|s9')
    await expect(enter(gate, signIn)).rejects.toThrow('moved')
    expect(signIn).not.toHaveBeenCalled()
    expect(reloads).toHaveBeenCalledTimes(1)
  })

  it('a retired editor: a full load of the same page, no sign-in', async () => {
    const { gate, swaps } = await client()
    await signedIn(gate, 'x|s1')
    storedElsewhere(null)
    expect(reloads).toHaveBeenCalledTimes(1)
    const signIn = signingInAs('y|s9')
    await expect(enter(swaps[0]!, signIn)).rejects.toThrow('moved')
    expect(signIn).not.toHaveBeenCalled()
    expect(reloads).toHaveBeenCalledTimes(2)
  })

  it('a retired sign-in page with another account stored: a full load of its target (this site only), no sign-in', async () => {
    // Kept as before: another account signed in from another tab goes straight to returnTo.
    window.history.replaceState(null, '', '/signin?returnTo=%2Fwrite')
    const { gate, swaps } = await client()
    await signedIn(gate, 'x|s1')
    storedElsewhere(token('y|s9'))
    expect(reloads).not.toHaveBeenCalled()
    const signIn = signingInAs('z|s5')
    await expect(enter(swaps[0]!, signIn)).rejects.toThrow('moved')
    expect(signIn).not.toHaveBeenCalled()
    expect(String(assigns.mock.calls[0]?.[0])).toBe(
      `${window.location.origin}/write`
    )
    window.history.replaceState(
      null,
      '',
      `/signin?returnTo=${encodeURIComponent('https://elsewhere.example/x')}`
    )
    await expect(enter(swaps[0]!, signIn)).rejects.toThrow('moved')
    expect(assigns.mock.calls[1]?.[0]).toBe('/')
  })

  it('a retired sign-in page whose session ended (empty storage): reloads /signin itself, and a password submit throws FreshSignInRequired instead of bouncing signed-out to returnTo', async () => {
    const { FreshSignInRequired } = await import('@/lib/auth/moved')
    window.history.replaceState(null, '', '/signin?returnTo=%2Fwrite')
    const { gate, swaps } = await client()
    await signedIn(gate, 'x|s1')
    storedElsewhere(null)
    expect(reloads).toHaveBeenCalledTimes(1)
    expect(assigns).not.toHaveBeenCalled()
    const signIn = signingInAs('y|s9')
    await expect(enter(swaps[0]!, signIn)).rejects.toBeInstanceOf(
      FreshSignInRequired
    )
    expect(signIn).not.toHaveBeenCalled()
    expect(assigns).not.toHaveBeenCalled()
    // A passkey press in that state reloads /signin, never assigns returnTo.
    await expect(
      move.enter(swaps[0]!, signIn, 'passkey', { flow: 'signIn' })
    ).rejects.toThrow('moved')
    expect(signIn).not.toHaveBeenCalled()
    expect(reloads).toHaveBeenCalledTimes(2)
    expect(assigns).not.toHaveBeenCalled()
  })

  it('a retired sign-in page with a damaged token in storage: never bounces to returnTo (password throws FreshSignInRequired, passkey reloads /signin)', async () => {
    const { FreshSignInRequired } = await import('@/lib/auth/moved')
    window.history.replaceState(null, '', '/signin?returnTo=%2Fwrite')
    const { gate, swaps } = await client()
    await signedIn(gate, 'x|s1')
    storedElsewhere('not-a-valid-jwt')
    expect(reloads).not.toHaveBeenCalled()
    expect(assigns).not.toHaveBeenCalled()
    const signIn = signingInAs('y|s9')
    await expect(enter(swaps[0]!, signIn)).rejects.toBeInstanceOf(
      FreshSignInRequired
    )
    expect(signIn).not.toHaveBeenCalled()
    expect(assigns).not.toHaveBeenCalled()
    await expect(
      move.enter(swaps[0]!, signIn, 'passkey', { flow: 'signIn' })
    ).rejects.toThrow('moved')
    expect(signIn).not.toHaveBeenCalled()
    expect(reloads).toHaveBeenCalledTimes(1)
    expect(assigns).not.toHaveBeenCalled()
  })

  it('a reload refused on another page does not block reloadFreshSignIn() on /signin, while a reload already started on /signin still prevents a second reload', async () => {
    window.history.replaceState(null, '', '/write/draft-1')
    const { gate } = await client()
    await signedIn(gate, 'x|s1')
    // Session ends on /write/draft-1: reloadOnce runs, writer presses Stay.
    storedElsewhere(null)
    expect(reloads).toHaveBeenCalledTimes(1)

    // Later client-side navigation lands on /signin: must still reload once.
    window.history.replaceState(null, '', '/signin?returnTo=%2Fwrite')
    expect(move.reloadFreshSignIn()).toBe(true)
    expect(reloads).toHaveBeenCalledTimes(2)

    // Once /signin itself has started reloading, a second call does not fire.
    expect(move.reloadFreshSignIn()).toBe(false)
    expect(reloads).toHaveBeenCalledTimes(2)
  })

  it('a reload refused earlier on another page does not silence loadAfresh() after a later unguarded enter() call on another route', async () => {
    window.history.replaceState(null, '', '/write/draft-1')
    const { gate, swaps } = await client()
    await signedIn(gate, 'x|s1')
    // Session ends on /write/draft-1: reloadOnce runs, writer presses Stay.
    storedElsewhere(null)
    expect(reloads).toHaveBeenCalledTimes(1)

    // Later client-side navigation to another route: unguarded enter()
    // (passkey registration) still triggers loadAfresh.
    window.history.replaceState(null, '', '/alice/post')
    const signIn = vi.fn(async () => ({ signingIn: false }))
    await expect(
      move.enter(swaps[0]!, signIn, 'passkey', { flow: 'register' })
    ).rejects.toThrow('moved')
    expect(reloads).toHaveBeenCalledTimes(2)
  })

  it('a sign-in that answers as Y on a page that took X meanwhile, with no storage event: nothing leaves X after the answer, and nothing goes on', async () => {
    const { gate, swaps } = await client()
    let before = 0
    const signIn = signingInAs('y|s9', async () => {
      await signedIn(gate, 'x|s1')
      before = sockets[0]!.frames.length
    })
    let wentOn = false
    await expect(
      enter(gate, signIn).then(() => (wentOn = true))
    ).rejects.toThrow('moved')
    await settle()
    expect(wentOn).toBe(false)
    expect(sockets[0]!.frames.slice(before)).toEqual([])
    expect(closed(gate)).toBe(true)
    expect(swaps[0]!.retired).toBe(true)
    expect(reloads).toHaveBeenCalledTimes(1)
  })

  it('the same answer on a sign-in page, which loads nothing when retired: the sign-in loads its target once', async () => {
    window.history.replaceState(null, '', '/signin?returnTo=%2Fwrite')
    const { gate } = await client()
    const signIn = signingInAs('y|s9', () => signedIn(gate, 'x|s1'))
    await expect(enter(gate, signIn)).rejects.toThrow('moved')
    expect(closed(gate)).toBe(true)
    expect(reloads).not.toHaveBeenCalled()
    expect(assigns).toHaveBeenCalledTimes(1)
    expect(String(assigns.mock.calls[0]?.[0])).toBe(
      `${window.location.origin}/write`
    )
  })

  it('the same answer for a move that loaded within the window: the retire loads nothing, so the sign-in loads once', async () => {
    sessionStorage.setItem('quilltip:account-moved', `x>y@${Date.now()}`)
    const { gate } = await client()
    const signIn = signingInAs('y|s9', () => signedIn(gate, 'x|s1'))
    await expect(enter(gate, signIn)).rejects.toThrow('moved')
    expect(closed(gate)).toBe(true)
    expect(reloads).toHaveBeenCalledTimes(1)
  })

  const register = (
    gate: GatedConvexClient,
    signIn: ReturnType<typeof signingInAs>
  ) => move.enter(gate, signIn, 'passkey', { flow: 'register' })

  it('a passkey registration on a page with no account: it signs in, and goes on', async () => {
    const { gate } = await client()
    const signIn = signingInAs('z|s5')
    await expect(register(gate, signIn)).resolves.toEqual({ signingIn: true })
    expect(signIn).toHaveBeenCalledTimes(1)
    expect(reloads).not.toHaveBeenCalled()
    expect(assigns).not.toHaveBeenCalled()
  })

  it('a passkey registration, its passkey made, on a page that holds X: it is sent, then the page is retired and loads once, and nothing goes on', async () => {
    const { gate, swaps } = await client()
    await signedIn(gate, 'x|s1')
    const signIn = signingInAs('z|s5')
    await expect(register(gate, signIn)).rejects.toThrow('moved')
    expect(signIn).toHaveBeenCalledTimes(1)
    expect(closed(gate)).toBe(true)
    expect(swaps[0]!.retired).toBe(true)
    expect(reloads).toHaveBeenCalledTimes(1)
  })

  it('a passkey registration on a retired page: it is sent, nothing goes on, and no second load', async () => {
    const { gate, swaps } = await client()
    await signedIn(gate, 'x|s1')
    storedElsewhere(null)
    expect(reloads).toHaveBeenCalledTimes(1)
    const signIn = signingInAs('z|s5')
    await expect(register(swaps[0]!, signIn)).rejects.toThrow('moved')
    expect(signIn).toHaveBeenCalledTimes(1)
    expect(reloads).toHaveBeenCalledTimes(1)
  })

  it('a passkey registration while another tab’s session is stored, the page holding none yet: it is sent, and goes on', async () => {
    const { gate } = await client()
    localStorage.setItem(KEY, token('y|s9'))
    const signIn = signingInAs('z|s5')
    await expect(register(gate, signIn)).resolves.toEqual({ signingIn: true })
    expect(signIn).toHaveBeenCalledTimes(1)
  })

  it('a passkey confirmation on a page holding X: same account takes the new session in place with no reload', async () => {
    const { gate, swaps } = await client()
    await signedIn(gate, 'x|s1')
    const signIn = signingInAs('x|s2')
    await expect(
      move.enter(gate, signIn, 'passkey', { flow: 'signIn' })
    ).resolves.toEqual({ signingIn: true })
    expect(signIn).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => expect(gate.handed).toBe(token('x|s2')))
    expect(swaps).toEqual([])
    expect(gate.retired).toBeUndefined()
    expect(reloads).not.toHaveBeenCalled()
  })

  it('a passkey confirmation on a page holding X answered as Y: retired, closed, reloads once, and nothing goes on', async () => {
    const { gate, swaps } = await client()
    await signedIn(gate, 'x|s1')
    const socket = sockets[0]!
    const before = socket.frames.length
    const signIn = signingInAs('y|s9')
    await expect(
      move.enter(gate, signIn, 'passkey', { flow: 'signIn' })
    ).rejects.toThrow('moved')
    expect(signIn).toHaveBeenCalledTimes(1)
    expect(closed(gate)).toBe(true)
    expect(swaps).toHaveLength(1)
    expect(swaps[0]!.retired).toBe(true)
    expect(gate.handed).toBe(token('x|s1'))
    expect(socket.frames.slice(before)).toEqual([])
    expect(reloads).toHaveBeenCalledTimes(1)
  })

  it('a passkey confirmation on a page holding X whose answer names no account: retired and reloads once', async () => {
    const { gate, swaps } = await client()
    await signedIn(gate, 'x|s1')
    const signIn = vi.fn(async () => {
      localStorage.setItem(KEY, 'not-a-token')
      return { signingIn: true }
    })
    await expect(
      move.enter(gate, signIn, 'passkey', { flow: 'signIn' })
    ).rejects.toThrow('moved')
    expect(closed(gate)).toBe(true)
    expect(swaps[0]!.retired).toBe(true)
    expect(reloads).toHaveBeenCalledTimes(1)
  })

  it('a passkey sign-in on a page holding X is refused before sending when storage moved, on a retired page, or on /signin', async () => {
    // Another tab stored Y (not heard yet): refused before send, Y stays.
    {
      const { gate } = await client()
      await signedIn(gate, 'x|s1')
      localStorage.setItem(KEY, token('y|s9'))
      const signIn = signingInAs('x|s2')
      await expect(
        move.enter(gate, signIn, 'passkey', { flow: 'signIn' })
      ).rejects.toThrow('moved')
      expect(signIn).not.toHaveBeenCalled()
      expect(localStorage.getItem(KEY)).toBe(token('y|s9'))
    }
    // Retired page: refused before send.
    {
      const { gate } = await client()
      await signedIn(gate, 'x|s1')
      gate.retired = true
      const signIn = signingInAs('x|s2')
      await expect(
        move.enter(gate, signIn, 'passkey', { flow: 'signIn' })
      ).rejects.toThrow('moved')
      expect(signIn).not.toHaveBeenCalled()
    }
    // /signin page holding X: refused before send, loads its target.
    {
      window.history.replaceState(null, '', '/signin?returnTo=%2Fwrite')
      const { gate } = await client()
      await signedIn(gate, 'x|s1')
      const signIn = signingInAs('x|s2')
      await expect(
        move.enter(gate, signIn, 'passkey', { flow: 'signIn' })
      ).rejects.toThrow('moved')
      expect(signIn).not.toHaveBeenCalled()
      expect(String(assigns.mock.calls.at(-1)?.[0])).toBe(
        `${window.location.origin}/write`
      )
    }
  })

  it('asking for a reset code starts no session: it goes straight through', async () => {
    const { gate } = await client()
    await signedIn(gate, 'x|s1')
    const signIn = vi.fn(async () => ({ signingIn: false }))
    await expect(enter(gate, signIn as never, 'reset')).resolves.toEqual({
      signingIn: false,
    })
    expect(reloads).not.toHaveBeenCalled()
  })

  it('a reset that lands on another account: it signs in, the page is retired, and the reset loads nothing itself', async () => {
    window.history.replaceState(null, '', '/signin/reset')
    const { gate } = await client()
    await signedIn(gate, 'x|s1')
    const signIn = signingInAs('y|s9')
    await expect(enter(gate, signIn, 'reset-verification')).rejects.toThrow(
      'moved'
    )
    expect(signIn).toHaveBeenCalledTimes(1)
    expect(closed(gate)).toBe(true)
    expect(reloads).not.toHaveBeenCalled()
    expect(assigns).not.toHaveBeenCalled()
  })
})

describe('a page shown again', () => {
  it('restored from the back-forward cache with another account stored: retired', async () => {
    const { gate, swaps } = await client()
    await signedIn(gate, 'x|s1')
    localStorage.setItem(KEY, token('y|s9'))
    window.dispatchEvent(shown(false))
    expect(swaps).toEqual([])
    window.dispatchEvent(shown(true))
    expect(swaps).toHaveLength(1)
    expect(closed(gate)).toBe(true)
  })

  it('made visible with its session gone: retired', async () => {
    const { gate, swaps } = await client()
    await signedIn(gate, 'x|s1')
    localStorage.removeItem(KEY)
    document.dispatchEvent(new Event('visibilitychange'))
    expect(swaps).toHaveLength(1)
  })

  it('a stored session that cannot be read counts as another account', async () => {
    const { gate, swaps } = await client()
    await signedIn(gate, 'x|s1')
    const read = vi.spyOn(localStorage, 'getItem').mockImplementation(() => {
      throw new Error('denied')
    })
    document.dispatchEvent(new Event('visibilitychange'))
    expect(swaps).toHaveLength(1)
    // Put back here: the storage spy outlives the file's restore.
    read.mockRestore()
  })
})

describe('a sign-out that ended', () => {
  /** The server never answers; the stored session is erased here. */
  const endedHere = async () => {
    localStorage.removeItem(KEY)
    throw new Error('no answer')
  }
  const signOut = () => import('@/shell/signOut/session')

  it('on this device only, its load refused: the page is retired first, and nothing leaves as the account after', async () => {
    const { gate, swaps } = await client()
    await signedIn(gate, 'x|s1')
    const socket = sockets[0]!
    const before = socket.frames.length
    const { signOutEverywhere } = await signOut()
    expect(
      await signOutEverywhere(endedHere, 'x', localStorage, async () => {})
    ).toBe('this-device')
    expect(swaps).toHaveLength(1)
    expect(swaps[0]!.retired).toBe(true)
    expect(closed(gate)).toBe(true)
    // The load is the sign-out's own, asked for next: none here.
    expect(reloads).not.toHaveBeenCalled()
    // The network comes back: nothing more leaves as the account.
    window.dispatchEvent(new Event('online'))
    await settle()
    await settle()
    expect(socket.frames.slice(before)).toEqual([])
    expect(sockets).toHaveLength(1)
    // The client the provider holds now takes no token, whatever it is
    // handed, and sends as nobody.
    swaps[0]!.setAuth(async () => token('x|s1'))
    void swaps[0]!
      .mutation(makeFunctionReference<'mutation'>('articles:createDraft'), {})
      .catch(() => {})
    await settle()
    await settle()
    const later = sockets.slice(1).flatMap((s) => s.frames)
    expect(later).toContain('Mutation')
    expect(later).not.toContain('Authenticate')
  })

  it('confirmed by the server: retired as well', async () => {
    const { gate, swaps } = await client()
    await signedIn(gate, 'x|s1')
    const { signOutEverywhere } = await signOut()
    expect(
      await signOutEverywhere(
        async () => localStorage.removeItem(KEY),
        'x',
        localStorage,
        async () => {}
      )
    ).toBe('confirmed')
    expect(swaps).toHaveLength(1)
    expect(closed(gate)).toBe(true)
    expect(reloads).not.toHaveBeenCalled()
  })

  it('its own session stored again after the erase: removed as it is retired, and stored no more', async () => {
    const { gate } = await client()
    await signedIn(gate, 'x|s1')
    const { signOutEverywhere } = await signOut()
    // A refresh that outlived the erase's wait answers before the page is
    // retired (here, while the cleanups run).
    const answers = async () => {
      localStorage.setItem(KEY, token('x|s1'))
      localStorage.setItem(REFRESH, 'r2|s1')
    }
    expect(
      await signOutEverywhere(
        async () => localStorage.removeItem(KEY),
        'x',
        localStorage,
        answers
      )
    ).toBe('confirmed')
    expect(localStorage.getItem(KEY)).toBeNull()
    expect(localStorage.getItem(REFRESH)).toBeNull()
    store(KEY, token('x|s1'))
    expect(localStorage.getItem(KEY)).toBeNull()
  })

  it('another session stored meanwhile (a sign-in in another tab): it stays', async () => {
    const { gate } = await client()
    await signedIn(gate, 'x|s1')
    const { signOutEverywhere } = await signOut()
    expect(
      await signOutEverywhere(
        async () => localStorage.removeItem(KEY),
        'x',
        localStorage,
        async () => storedElsewhere(token('y|s9'))
      )
    ).toBe('confirmed')
    expect(localStorage.getItem(KEY)).toBe(token('y|s9'))
  })

  it('unverified (the erase could not be confirmed): nothing is retired', async () => {
    const { gate, swaps } = await client()
    await signedIn(gate, 'x|s1')
    const stuck = {
      length: 1,
      key: () => KEY,
      getItem: (k: string) => (k === KEY ? token('x|s1') : null),
      setItem: () => {},
      removeItem: () => {
        throw new Error('Read-only storage')
      },
    }
    const { signOutEverywhere } = await signOut()
    expect(
      await signOutEverywhere(
        () => Promise.reject(new Error('no answer')),
        'x',
        stuck,
        async () => {}
      )
    ).toBe('unverified')
    expect(swaps).toEqual([])
    expect(closed(gate)).toBe(false)
  })

  it('the gallery’s, which signs nobody out: nothing is retired', async () => {
    const { gate, swaps } = await client()
    await signedIn(gate, 'x|s1')
    const { leaveHere } = await import('@/shell/signOut/signOutFlow')
    await leaveHere(async () => {}, null, true)
    expect(swaps).toEqual([])
    expect(closed(gate)).toBe(false)
  })

  it('the one that needs none of the sign-out’s code: retired before it moves', async () => {
    const { gate, swaps } = await client()
    await signedIn(gate, 'x|s1')
    const moves: number[] = []
    vi.spyOn(window.location, 'replace').mockImplementation(() =>
      moves.push(swaps.length)
    )
    const { endOnThisDevice } = await import('@/shell/signOut/thisDevice')
    expect(await endOnThisDevice(endedHere, 50)).toBe(true)
    expect(moves).toEqual([1])
    expect(closed(gate)).toBe(true)
    expect(reloads).not.toHaveBeenCalled()
  })
})

it('connects both write observers before the first authenticated call', async () => {
  const { gate } = await client()
  const failure = { data: 'SESSION_RETIRED' }
  const reject = async () => {
    throw failure
  }
  gate.action = reject
  gate.mutation = reject
  const { sessions } = await import('@/lib/auth/tokenConfirmed')
  const report = vi.spyOn(sessions!, 'report').mockImplementation(() => {})
  try {
    await signedIn(gate, 'reader|connected')
    await expect(
      gate.action(makeFunctionReference<'action'>('fixture:action'), {})
    ).rejects.toBe(failure)
    await expect(
      gate.mutation(makeFunctionReference<'mutation'>('fixture:mutation'), {})
    ).rejects.toBe(failure)
    expect(report.mock.calls).toEqual([
      ['reader|connected'],
      ['reader|connected'],
    ])
  } finally {
    await gate.close()
  }
})

describe('legacy tip storage across sign-in, ended session, and device sign-out', () => {
  const seedLegacyAndPresent = () => {
    // Retired v1 + v2 tip entries across two accounts.
    localStorage.setItem('quilltip:pendingTipIntent', '{}')
    localStorage.setItem('quilltip:pendingArticleTipReceipts', '[]')
    localStorage.setItem(
      'quilltip:pendingArticleTipReceipt:v2:a:b:TESTNET',
      '{}'
    )
    localStorage.setItem('quilltip:xlm_usd_tip_rate_v1', '{}')
    localStorage.setItem('quilltip:tip-basket:v2:u1', '{"items":[]}')
    localStorage.setItem('quilltip:tip-basket:v2:u2', '{"items":[]}')
    localStorage.setItem('quilltip:tip-pending:v2:u1:article:a', '{"tx":"1"}')
    localStorage.setItem('quilltip:tip-pending:v2:u2:highlight:h', '{"tx":"2"}')
    sessionStorage.setItem('quilltip:pendingTipIntent', '{}')
    // Present keys that must stay untouched.
    localStorage.setItem('quilltip-balance-tips', '[{"requestId":"r1"}]')
    localStorage.setItem('quilltip-balance-outbox', '[{"requestId":"r0"}]')
    localStorage.setItem('qt:first-tip:left', '[{"id":"l1"}]')
    localStorage.setItem('qt:first-tip:started', '{"id":"s1"}')
    localStorage.setItem('quilltip:saved-tip:req-1', '{"id":"req-1"}')
    localStorage.setItem('quilltip:passkey:hint', '{"at":1,"until":2}')
    localStorage.setItem('quilltip:drafts-here', '1')
    localStorage.setItem('quilltip:published-drafts:v1', '[]')
    localStorage.setItem('quilltip:draft-emergency:v1', '{"title":"Draft"}')
    sessionStorage.setItem('quilltip:passkey:lost', '{"c":"ch1"}')
    sessionStorage.setItem('quilltip:passkey:close', '{"c":"ch1","k":"secret"}')
  }

  const expectLegacyGone = () => {
    for (const key of [
      'quilltip:pendingTipIntent',
      'quilltip:pendingArticleTipReceipts',
      'quilltip:pendingArticleTipReceipt:v2:a:b:TESTNET',
      'quilltip:xlm_usd_tip_rate_v1',
      'quilltip:tip-basket:v2:u1',
      'quilltip:tip-basket:v2:u2',
      'quilltip:tip-pending:v2:u1:article:a',
      'quilltip:tip-pending:v2:u2:highlight:h',
    ]) {
      expect(localStorage.getItem(key), key).toBeNull()
    }
    expect(sessionStorage.getItem('quilltip:pendingTipIntent')).toBeNull()
  }

  const expectPresentKept = (options?: { allowPasskeyCleared?: boolean }) => {
    expect(localStorage.getItem('quilltip-balance-tips')).toBe(
      '[{"requestId":"r1"}]'
    )
    expect(localStorage.getItem('quilltip-balance-outbox')).toBe(
      '[{"requestId":"r0"}]'
    )
    expect(localStorage.getItem('qt:first-tip:left')).toBe('[{"id":"l1"}]')
    expect(localStorage.getItem('qt:first-tip:started')).toBe('{"id":"s1"}')
    expect(localStorage.getItem('quilltip:drafts-here')).toBe('1')
    expect(localStorage.getItem('quilltip:published-drafts:v1')).toBe('[]')
    expect(localStorage.getItem('quilltip:draft-emergency:v1')).toBe(
      '{"title":"Draft"}'
    )
    if (!options?.allowPasskeyCleared) {
      expect(localStorage.getItem('quilltip:saved-tip:req-1')).toBe(
        '{"id":"req-1"}'
      )
      expect(localStorage.getItem('quilltip:passkey:hint')).toBe(
        '{"at":1,"until":2}'
      )
      expect(sessionStorage.getItem('quilltip:passkey:lost')).toBe(
        '{"c":"ch1"}'
      )
      expect(sessionStorage.getItem('quilltip:passkey:close')).toBe(
        '{"c":"ch1","k":"secret"}'
      )
    }
  }

  it('clears all accounts’ old tip entries on sign-in from a signed-out browser while keeping present keys', async () => {
    const { gate } = await client()
    try {
      seedLegacyAndPresent()
      await move.enter(
        gate,
        async () => {
          localStorage.setItem(KEY, token('u1|s1'))
          localStorage.setItem(REFRESH, 'ref-1')
          return { signingIn: true }
        },
        'password',
        { flow: 'signIn' }
      )
      expectLegacyGone()
      expectPresentKept()
    } finally {
      await gate.close()
    }
  })

  it('clears all accounts’ old tip entries when a session ends on the server while keeping present keys', async () => {
    const { gate } = await client()
    try {
      seedLegacyAndPresent()
      localStorage.setItem(KEY, token('u1|s1'))
      let ended = false
      gate.setAuth(async () => {
        if (ended) {
          localStorage.removeItem(KEY)
          return null
        }
        return localStorage.getItem(KEY)
      })
      await vi.waitFor(() => expect(gate.handed).toBe(token('u1|s1')), {
        timeout: 5_000,
      })
      await settle()
      ended = true
      await move.refreshEndedSession('u1|s1')
      expectLegacyGone()
      expectPresentKept()
    } finally {
      await gate.close()
    }
  })

  it('clears all accounts’ old tip entries when another tab signs in as someone else', async () => {
    const { gate } = await client()
    try {
      await signedIn(gate, 'u1|s1')
      seedLegacyAndPresent()
      storedElsewhere(token('u2|s2'))
      await vi.waitFor(() => expect(gate.retired).toBe(true))
      expectLegacyGone()
      expectPresentKept()
    } finally {
      await gate.close()
    }
  })

  it('clears all accounts’ old tip entries when a new password signs in', async () => {
    window.history.replaceState(null, '', '/signin/reset')
    const { gate } = await client()
    try {
      seedLegacyAndPresent()
      await move.enter(
        gate,
        async () => {
          localStorage.setItem(KEY, token('u1|s1'))
          localStorage.setItem(REFRESH, 'ref-1')
          return { signingIn: true }
        },
        'password',
        { flow: 'reset-verification' }
      )
      expectLegacyGone()
      expectPresentKept()
    } finally {
      await gate.close()
    }
  })

  it('clears all accounts’ old tip entries on fallback device sign-out before leaving', async () => {
    const { gate } = await client()
    try {
      seedLegacyAndPresent()
      await signedIn(gate, 'u1|s1')
      vi.spyOn(window.location, 'replace').mockImplementation(() => {})
      const { endOnThisDevice } = await import('@/shell/signOut/thisDevice')
      expect(
        await endOnThisDevice(async () => {
          localStorage.removeItem(KEY)
        }, 50)
      ).toBe(true)
      expectLegacyGone()
      expectPresentKept({ allowPasskeyCleared: true })
    } finally {
      await gate.close()
    }
  })
})

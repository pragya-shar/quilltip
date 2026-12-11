// @vitest-environment happy-dom
// One page load, one account (components/providers/AuthSessionProvider.tsx,
// lib/auth/accountMove.ts), on a real Convex client whose socket is a fake
// that records each frame the client sends. A page load takes the first
// account; a token for another account, or its own token leaving storage,
// retires it: the provider gets a client that never takes a token, the
// earlier client closes, and nothing more leaves the earlier socket.
import { act, createElement, useState, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { useConvex, useQuery } from 'convex/react'
import { makeFunctionReference } from 'convex/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GatedConvexClient } from '@/components/providers/AuthSessionProvider'

const ADDRESS = 'https://local.convex.cloud'
const KEY = `__convexAuthJWT_${ADDRESS.replace(/[^a-zA-Z0-9]/g, '')}`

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
let added: [string, EventListenerOrEventListenerObject][] = []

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
      added.push([type, listener])
      add(type, listener, options)
    }
  )
  move = await import('@/lib/auth/accountMove')
  // What the client loads the check through, loaded once ahead.
  await import('@/shell/signOut/session')
}, 20_000)

afterEach(() => {
  vi.restoreAllMocks()
  for (const [type, listener] of added)
    window.removeEventListener(type, listener)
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

  it('a sign-in on it later (in a sheet, or another tab): it loads again, taking no token', async () => {
    const { gate, swaps } = await client()
    await signedIn(gate, 'x|s1')
    storedElsewhere(null)
    expect(reloads).toHaveBeenCalledTimes(1)
    const fresh = swaps[0]!
    const fetch = async () => localStorage.getItem(KEY)
    // Given the state it was retired with: nothing more.
    await move.checked(fresh, [fetch], { forceRefreshToken: false })
    expect(reloads).toHaveBeenCalledTimes(1)
    for (const sub of ['y|s9', 'x|s3']) {
      localStorage.setItem(KEY, token(sub))
      expect(
        await move.checked(fresh, [fetch], { forceRefreshToken: false })
      ).toBeNull()
    }
    expect(reloads).toHaveBeenCalledTimes(3)
    // A refresh of the same account: no load.
    localStorage.setItem(KEY, token('x|s4'))
    await move.checked(fresh, [fetch], { forceRefreshToken: false })
    expect(reloads).toHaveBeenCalledTimes(3)
  })

  it('a sign-in on a retired sign-in page: no load of its own (it goes back by one)', async () => {
    const { gate, swaps } = await client()
    await signedIn(gate, 'x|s1')
    storedElsewhere(null)
    window.history.replaceState(null, '', '/signin')
    localStorage.setItem(KEY, token('y|s9'))
    await move.checked(swaps[0]!, [async () => null], {
      forceRefreshToken: false,
    })
    expect(reloads).toHaveBeenCalledTimes(1)
  })

  it('a refused load is asked again when the page is next focused', async () => {
    const { gate } = await client()
    await signedIn(gate, 'x|s1')
    storedElsewhere(token('y|s9'))
    expect(reloads).toHaveBeenCalledTimes(1)
    window.dispatchEvent(new Event('focus'))
    expect(reloads).toHaveBeenCalledTimes(2)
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

describe('the provider when the page is retired', () => {
  it('re-renders with the new client: nothing below remounts and no hook meets the closed one', async () => {
    const { GatedConvexClient } =
      await import('@/components/providers/AuthSessionProvider')
    const { ConvexAuthProvider } = await import('@convex-dev/auth/react')
    function GatedAuth({
      client,
      children,
    }: {
      client: GatedConvexClient
      children: ReactNode
    }) {
      // As the app's providers hold it.
      const [current, swap] = useState(client)
      current.swap = swap
      return createElement(ConvexAuthProvider, { client: current, children })
    }
    ;(
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true
    const gate = new GatedConvexClient(ADDRESS, {
      webSocketConstructor: FakeSocket as unknown as typeof WebSocket,
      unsavedChangesWarning: false,
    })
    let created = 0
    let client: unknown = null
    function Words() {
      // Made once per mount: a remount (lost words) would make it again.
      useState(() => (created += 1))
      client = useConvex()
      useQuery(makeFunctionReference<'query'>('articles:getUserDrafts'), {})
      return null
    }
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const root = createRoot(document.createElement('div'))
    await act(async () =>
      root.render(
        createElement(GatedAuth, {
          client: gate,
          children: createElement(Words),
        })
      )
    )
    expect(client).toBe(gate)
    // The provider takes X's session the way it does, then another tab
    // stores Y's.
    await act(async () => {
      localStorage.setItem(KEY, token('x|s1'))
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: KEY,
          newValue: token('x|s1'),
          storageArea: localStorage,
        })
      )
      await settle()
    })
    // React applies the session once each act ends: as many as it takes.
    for (let i = 0; i < 50 && gate.bound !== 'x'; i++)
      await act(async () => {
        await settle()
      })
    expect(gate.bound).toBe('x')
    const socket = sockets[0]!
    expect(socket.readyState).toBe(1)
    const before = socket.frames.length
    await act(async () => {
      storedElsewhere(token('y|s9'))
      await settle()
    })
    // The provider's own cleanups on the earlier client sent nothing.
    expect(socket.frames.slice(before)).toEqual([])
    const fresh = client as GatedConvexClient
    expect(fresh).not.toBe(gate)
    expect(fresh.retired).toBe(true)
    expect(closed(gate)).toBe(true)
    expect(created).toBe(1)
    expect(errors.mock.calls.flat().join(' ')).not.toMatch(
      /already been closed/
    )
    await act(async () => root.unmount())
  })
})

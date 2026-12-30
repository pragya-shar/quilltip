// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { ConvexProvider } from 'convex/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GatedConvexClient } from '@/components/providers/AuthSessionProvider'
import { newLocalId } from '@/lib/drafts/record'
import type { DraftSession } from '@/lib/drafts/session'
import { FakeAccount, MemoryStorage, doc, freshStore } from './helpers'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const hoisted = vi.hoisted(() => ({
  store: null as Awaited<ReturnType<typeof freshStore>>['store'] | null,
  storage: null as MemoryStorage | null,
}))

vi.mock('@/lib/drafts/openStore', () => ({
  newDraftStore: async () => hoisted.store!,
  writeStore: async () => hoisted.store!,
}))

vi.mock('@/lib/drafts/deviceStore', async (original) => ({
  ...(await original<typeof import('@/lib/drafts/deviceStore')>()),
  safeLocalStorage: () => hoisted.storage!,
}))

vi.mock('@/lib/drafts/maintenance', () => ({
  holdOpen: () => () => {},
}))

vi.mock('@/hooks/write/accountPort', () => ({
  makeAccountPort: () => new FakeAccount('x'),
}))

const ADDRESS = 'https://editor-hold.convex.cloud'
const KEY = `__convexAuthJWT_${ADDRESS.replace(/[^a-zA-Z0-9]/g, '')}`
const token = (sub: string) =>
  `h.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.s`

class FakeSocket {
  static CONNECTING = 0
  static OPEN = 1
  static CLOSING = 2
  static CLOSED = 3
  readyState = 1
  closed = false
  onopen?: () => void
  onclose?: (event: { code: number; reason: string }) => void
  send() {}
  close() {
    this.closed = true
    this.readyState = 3
  }
  addEventListener() {}
  removeEventListener() {}
}

const origSetItem = Storage.prototype.setItem
let root: Root | null = null
let container: HTMLDivElement | null = null
let reloads: ReturnType<typeof vi.fn<() => void>>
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

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  sessionStorage.clear()
  localStorage.clear()
  window.history.replaceState(null, '', '/write/new')
  reloads = vi.fn<() => void>()
  vi.spyOn(window.location, 'reload').mockImplementation(reloads)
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
})

afterEach(async () => {
  if (root) {
    await act(async () => {
      root!.unmount()
    })
    root = null
  }
  container?.remove()
  container = null
  Storage.prototype.setItem = origSetItem
  for (const [type, listener, options] of addedWindow)
    window.removeEventListener(type, listener, options)
  addedWindow = []
  for (const [type, listener, options] of addedDocument)
    document.removeEventListener(type, listener, options)
  addedDocument = []
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('editor retirement reload deferral while typing', () => {
  it('closes the connection and retires at once, waits with no cutoff while the draft still changes, writes all words to the device, and only then reloads', async () => {
    vi.resetModules()
    const storage = new MemoryStorage()
    const { store } = await freshStore(storage)
    // Hold IndexedDB writes open (just like another tab holding the store).
    const baseWrite = store.write.bind(store)
    let holdStore = false
    store.write = (...args) =>
      holdStore ? new Promise(() => {}) : baseWrite(...args)
    hoisted.store = store
    hoisted.storage = storage

    const { GatedConvexClient } =
      await import('@/components/providers/AuthSessionProvider')
    const move = await import('@/lib/auth/accountMove')
    const { useDraft } = await import('@/hooks/write/useDraft')

    const gate = new GatedConvexClient(ADDRESS, {
      webSocketConstructor: FakeSocket as unknown as typeof WebSocket,
      unsavedChangesWarning: false,
    })
    const swaps: GatedConvexClient[] = []
    gate.swap = (fresh) => swaps.push(fresh)
    localStorage.setItem(KEY, token('x|s1'))
    await move.checked(gate, [async () => localStorage.getItem(KEY), vi.fn()], {
      forceRefreshToken: false,
    })
    expect(gate.bound).toBe('x')

    const localId = newLocalId()
    let liveSession: DraftSession | null = null
    let latestHolding = false
    let latestHidden = false
    function Editor({ userId }: { userId: string | null }) {
      const handle = useDraft(
        { kind: 'local', localId },
        { loading: false, userId }
      )
      liveSession = handle.session
      latestHolding = handle.holdingTyping
      latestHidden = handle.hidden
      return null
    }
    vi.useRealTimers()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root!.render(
        createElement(
          ConvexProvider,
          { client: gate },
          createElement(Editor, { userId: 'x' })
        )
      )
    })
    await vi.waitFor(() => expect(liveSession).not.toBeNull(), {
      timeout: 5_000,
    })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })

    // Initial saved words, then IndexedDB stalls.
    liveSession!.change({ title: 'Draft', doc: doc('First words.') })
    await liveSession!.flushDevice()
    holdStore = true

    // Session ends on the server and tokens leave storage: retire runs now!
    localStorage.removeItem(KEY)
    expect(move.reconcile(gate)).toBe(true)

    // Safety part is immediate: gate is retired and swapped out at once.
    expect(gate.retired).toBe(true)
    expect(swaps).toHaveLength(1)
    expect(swaps[0]!.retired).toBe(true)

    // Re-render as signed-out (the swapped client): EditorApp keeps the
    // editor mounted, under its cover, while holdingTyping is true, so that
    // no word it holds is lost. session.ownerSignedOut is already true and
    // sync is stopped.
    await act(async () => {
      root!.render(
        createElement(
          ConvexProvider,
          { client: swaps[0]! },
          createElement(Editor, { userId: null })
        )
      )
    })
    expect(liveSession!.ownerSignedOut).toBe(true)
    expect(liveSession!.syncs).toBe(false)
    expect(latestHolding).toBe(true)
    expect(latestHidden).toBe(false)

    // Reload MUST NOT have fired yet: the last change is too new.
    expect(reloads).toHaveBeenCalledTimes(0)

    // The draft changes slowly for 3.6 seconds (well past any short fixed
    // cap): every change keeps the reload waiting so no words are dropped.
    // In the page the cover is there by now and takes the keys. A change that
    // still comes is one that the editor took before, a composed letter's.
    const rest = ' Every last letter kept.'
    let text = 'First words.'
    for (let i = 0; i < rest.length; i += 2) {
      text += rest.slice(i, i + 2)
      liveSession!.change({ title: 'Draft', doc: doc(text) })
      window.dispatchEvent(new KeyboardEvent('keydown', { key: rest[i] }))
      await vi.advanceTimersByTimeAsync(300)
      expect(reloads).toHaveBeenCalledTimes(0)
      expect(latestHolding).toBe(true)
      expect(latestHidden).toBe(false)
    }

    // The changes stop: after the quiet period, all words are stored on the
    // device (emergency slot), holdingTyping clears before reload so the
    // signed-out notice replaces the surface, and reload fires once.
    let holdingAtReload = true
    let hiddenAtReload = false
    reloads.mockImplementation(() => {
      holdingAtReload = latestHolding
      hiddenAtReload = latestHidden
    })
    await vi.advanceTimersByTimeAsync(1_200)
    expect(reloads).toHaveBeenCalledTimes(1)
    expect(holdingAtReload).toBe(false)
    expect(hiddenAtReload).toBe(true)
    expect(liveSession!.needsLeaveGuard).toBe(false)
    const dump = Array.from(
      { length: storage.length },
      (_, i) => storage.getItem(storage.key(i)!) ?? ''
    ).join('\n')
    expect(dump).toContain('First words. Every last letter kept.')
  })

  it('persists words synchronously on unmount when navigating client-side to /signin and does not reload the outgoing draft path', async () => {
    vi.resetModules()
    const storage = new MemoryStorage()
    const { store } = await freshStore(storage)
    const baseWrite = store.write.bind(store)
    let holdStore = false
    store.write = (...args) =>
      holdStore ? new Promise(() => {}) : baseWrite(...args)
    hoisted.store = store
    hoisted.storage = storage

    const { GatedConvexClient } =
      await import('@/components/providers/AuthSessionProvider')
    const move = await import('@/lib/auth/accountMove')
    const { useDraft } = await import('@/hooks/write/useDraft')

    const gate = new GatedConvexClient(ADDRESS, {
      webSocketConstructor: FakeSocket as unknown as typeof WebSocket,
      unsavedChangesWarning: false,
    })
    gate.swap = () => {}
    localStorage.setItem(KEY, token('x|s2'))
    await move.checked(gate, [async () => localStorage.getItem(KEY), vi.fn()], {
      forceRefreshToken: false,
    })

    const localId = newLocalId()
    let liveSession: DraftSession | null = null
    function Editor() {
      const handle = useDraft(
        { kind: 'local', localId },
        { loading: false, userId: 'x' }
      )
      liveSession = handle.session
      return null
    }
    vi.useRealTimers()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root!.render(
        createElement(ConvexProvider, { client: gate }, createElement(Editor))
      )
    })
    await vi.waitFor(() => expect(liveSession).not.toBeNull(), {
      timeout: 5_000,
    })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })

    liveSession!.change({ title: 'Draft', doc: doc('First words.') })
    await liveSession!.flushDevice()
    holdStore = true

    localStorage.removeItem(KEY)
    expect(move.reconcile(gate)).toBe(true)
    expect(reloads).toHaveBeenCalledTimes(0)

    liveSession!.change({
      title: 'Draft',
      doc: doc('First words. Every last letter kept.'),
    })
    // Client-side navigation to /signin unmounts the editor before the quiet
    // timer fires: words are saved synchronously and SignInPage owns the reload.
    window.history.replaceState(null, '', '/signin?returnTo=%2Fwrite%2F1')
    await act(async () => {
      root!.unmount()
    })
    root = null
    await vi.advanceTimersByTimeAsync(1_500)
    expect(reloads).toHaveBeenCalledTimes(0)
    const dump = Array.from(
      { length: storage.length },
      (_, i) => storage.getItem(storage.key(i)!) ?? ''
    ).join('\n')
    expect(dump).toContain('First words. Every last letter kept.')
  })

  it('reloadFreshSignIn waits for an active beforeunload refresh guard to clear before reloading /signin', async () => {
    vi.resetModules()
    const move = await import('@/lib/auth/accountMove')
    window.history.replaceState(null, '', '/signin?returnTo=%2Fwrite%2F1')
    let refreshing = true
    const guard = (event: BeforeUnloadEvent) => {
      if (refreshing) event.preventDefault()
    }
    window.addEventListener('beforeunload', guard)
    try {
      expect(move.reloadFreshSignIn()).toBe(true)
      expect(reloads).toHaveBeenCalledTimes(0)
      await vi.advanceTimersByTimeAsync(50)
      expect(reloads).toHaveBeenCalledTimes(0)
      refreshing = false
      await vi.advanceTimersByTimeAsync(50)
      expect(reloads).toHaveBeenCalledTimes(1)
    } finally {
      window.removeEventListener('beforeunload', guard)
    }
  })

  it('reloads immediately without holding when the draft is idle and saved', async () => {
    vi.resetModules()
    const storage = new MemoryStorage()
    const { store } = await freshStore(storage)
    hoisted.store = store
    hoisted.storage = storage

    const { GatedConvexClient } =
      await import('@/components/providers/AuthSessionProvider')
    const move = await import('@/lib/auth/accountMove')
    const { useDraft } = await import('@/hooks/write/useDraft')

    const gate = new GatedConvexClient(ADDRESS, {
      webSocketConstructor: FakeSocket as unknown as typeof WebSocket,
      unsavedChangesWarning: false,
    })
    gate.swap = () => {}
    localStorage.setItem(KEY, token('x|s-idle'))
    await move.checked(gate, [async () => localStorage.getItem(KEY), vi.fn()], {
      forceRefreshToken: false,
    })

    const localId = newLocalId()
    let liveSession: DraftSession | null = null
    let latestHolding = false
    function Editor() {
      const handle = useDraft(
        { kind: 'local', localId },
        { loading: false, userId: 'x' }
      )
      liveSession = handle.session
      latestHolding = handle.holdingTyping
      return null
    }
    vi.useRealTimers()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root!.render(
        createElement(ConvexProvider, { client: gate }, createElement(Editor))
      )
    })
    await vi.waitFor(() => expect(liveSession).not.toBeNull(), {
      timeout: 5_000,
    })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })

    liveSession!.change({ title: 'Idle', doc: doc('Already saved.') })
    await liveSession!.flushDevice()
    expect(liveSession!.needsLeaveGuard).toBe(false)
    // Idle past the quiet window: no active typing and nothing unsaved.
    await vi.advanceTimersByTimeAsync(2_000)

    localStorage.removeItem(KEY)
    expect(move.reconcile(gate)).toBe(true)
    expect(latestHolding).toBe(false)
    expect(reloads).toHaveBeenCalledTimes(1)
  })

  it('reloads immediately without holding when the draft is locked', async () => {
    vi.resetModules()
    const storage = new MemoryStorage()
    const { store } = await freshStore(storage)
    hoisted.store = store
    hoisted.storage = storage

    const { GatedConvexClient } =
      await import('@/components/providers/AuthSessionProvider')
    const move = await import('@/lib/auth/accountMove')
    const { useDraft } = await import('@/hooks/write/useDraft')

    const gate = new GatedConvexClient(ADDRESS, {
      webSocketConstructor: FakeSocket as unknown as typeof WebSocket,
      unsavedChangesWarning: false,
    })
    gate.swap = () => {}
    localStorage.setItem(KEY, token('x|s-locked'))
    await move.checked(gate, [async () => localStorage.getItem(KEY), vi.fn()], {
      forceRefreshToken: false,
    })

    const localId = newLocalId()
    let liveSession: DraftSession | null = null
    let latestHolding = false
    function Editor() {
      const handle = useDraft(
        { kind: 'local', localId },
        { loading: false, userId: 'x' }
      )
      liveSession = handle.session
      latestHolding = handle.holdingTyping
      return null
    }
    vi.useRealTimers()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root!.render(
        createElement(ConvexProvider, { client: gate }, createElement(Editor))
      )
    })
    await vi.waitFor(() => expect(liveSession).not.toBeNull(), {
      timeout: 5_000,
    })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })

    liveSession!.locked = true
    expect(liveSession!.locked).toBe(true)

    localStorage.removeItem(KEY)
    expect(move.reconcile(gate)).toBe(true)
    expect(latestHolding).toBe(false)
    expect(reloads).toHaveBeenCalledTimes(1)
  })

  it('reloads immediately when another account signs in on the same browser', async () => {
    vi.resetModules()
    const storage = new MemoryStorage()
    const { store } = await freshStore(storage)
    const baseWrite = store.write.bind(store)
    let holdStore = false
    store.write = (...args) =>
      holdStore ? new Promise(() => {}) : baseWrite(...args)
    hoisted.store = store
    hoisted.storage = storage

    const { GatedConvexClient } =
      await import('@/components/providers/AuthSessionProvider')
    const move = await import('@/lib/auth/accountMove')
    const { useDraft } = await import('@/hooks/write/useDraft')

    const gate = new GatedConvexClient(ADDRESS, {
      webSocketConstructor: FakeSocket as unknown as typeof WebSocket,
      unsavedChangesWarning: false,
    })
    gate.swap = () => {}
    localStorage.setItem(KEY, token('x|s-switch'))
    await move.checked(gate, [async () => localStorage.getItem(KEY), vi.fn()], {
      forceRefreshToken: false,
    })

    const localId = newLocalId()
    let liveSession: DraftSession | null = null
    let latestHolding = false
    function Editor() {
      const handle = useDraft(
        { kind: 'local', localId },
        { loading: false, userId: 'x' }
      )
      liveSession = handle.session
      latestHolding = handle.holdingTyping
      return null
    }
    vi.useRealTimers()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root!.render(
        createElement(ConvexProvider, { client: gate }, createElement(Editor))
      )
    })
    await vi.waitFor(() => expect(liveSession).not.toBeNull(), {
      timeout: 5_000,
    })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })

    liveSession!.change({ title: 'Draft', doc: doc('Active edit.') })
    holdStore = true

    // Account B signs in on another tab: reload happens at once, never held.
    localStorage.setItem(KEY, token('y|s-other'))
    expect(move.reconcile(gate)).toBe(true)
    expect(latestHolding).toBe(false)
    expect(reloads).toHaveBeenCalledTimes(1)
  })

  it('does not extend the hold on pointer clicks or non-editing keys like Escape and Tab', async () => {
    vi.resetModules()
    const storage = new MemoryStorage()
    const { store } = await freshStore(storage)
    const baseWrite = store.write.bind(store)
    let holdStore = false
    store.write = (...args) =>
      holdStore ? new Promise(() => {}) : baseWrite(...args)
    hoisted.store = store
    hoisted.storage = storage

    const { GatedConvexClient } =
      await import('@/components/providers/AuthSessionProvider')
    const move = await import('@/lib/auth/accountMove')
    const { useDraft } = await import('@/hooks/write/useDraft')

    const gate = new GatedConvexClient(ADDRESS, {
      webSocketConstructor: FakeSocket as unknown as typeof WebSocket,
      unsavedChangesWarning: false,
    })
    gate.swap = () => {}
    localStorage.setItem(KEY, token('x|s-noise'))
    await move.checked(gate, [async () => localStorage.getItem(KEY), vi.fn()], {
      forceRefreshToken: false,
    })

    const localId = newLocalId()
    let liveSession: DraftSession | null = null
    let latestHolding = false
    function Editor() {
      const handle = useDraft(
        { kind: 'local', localId },
        { loading: false, userId: 'x' }
      )
      liveSession = handle.session
      latestHolding = handle.holdingTyping
      return null
    }
    vi.useRealTimers()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root!.render(
        createElement(ConvexProvider, { client: gate }, createElement(Editor))
      )
    })
    await vi.waitFor(() => expect(liveSession).not.toBeNull(), {
      timeout: 5_000,
    })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })

    holdStore = true
    liveSession!.change({ title: 'Draft', doc: doc('Typing now.') })

    localStorage.removeItem(KEY)
    expect(move.reconcile(gate)).toBe(true)
    expect(reloads).toHaveBeenCalledTimes(0)

    // A real edit in a draft field extends the hold; non-editing events do not.
    const field = document.createElement('textarea')
    container.appendChild(field)
    for (let i = 0; i < 2; i++) {
      field.dispatchEvent(new Event('input', { bubbles: true }))
      await vi.advanceTimersByTimeAsync(700)
      expect(reloads).toHaveBeenCalledTimes(0)
      expect(latestHolding).toBe(true)
    }

    // Non-editing events every 400 ms must NOT keep the hold alive past 1 s.
    for (let i = 0; i < 4; i++) {
      window.dispatchEvent(new Event('pointerdown'))
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }))
      await vi.advanceTimersByTimeAsync(400)
    }
    expect(latestHolding).toBe(false)
    expect(reloads).toHaveBeenCalledTimes(1)
  })

  it('bounds the flush wait when emergency storage fails and IndexedDB stalls, showing not-saved without reloading over unsaved words', async () => {
    vi.resetModules()
    const storage = new MemoryStorage()
    const { store } = await freshStore(storage)
    const baseWrite = store.write.bind(store)
    let holdStore = false
    const releaseWrites: Array<() => void> = []
    store.write = (...args) =>
      holdStore
        ? new Promise((resolve) => {
            releaseWrites.push(() => void baseWrite(...args).then(resolve))
          })
        : baseWrite(...args)
    hoisted.store = store
    hoisted.storage = storage

    const { GatedConvexClient } =
      await import('@/components/providers/AuthSessionProvider')
    const move = await import('@/lib/auth/accountMove')
    const { useDraft } = await import('@/hooks/write/useDraft')

    const gate = new GatedConvexClient(ADDRESS, {
      webSocketConstructor: FakeSocket as unknown as typeof WebSocket,
      unsavedChangesWarning: false,
    })
    const swaps: GatedConvexClient[] = []
    gate.swap = (fresh) => swaps.push(fresh)
    localStorage.setItem(KEY, token('x|s-stall'))
    await move.checked(gate, [async () => localStorage.getItem(KEY), vi.fn()], {
      forceRefreshToken: false,
    })

    const localId = newLocalId()
    let liveSession: DraftSession | null = null
    let latestHolding = false
    let latestHidden = false
    let latestSaveStalled = false
    function Editor({ userId }: { userId: string | null }) {
      const handle = useDraft(
        { kind: 'local', localId },
        { loading: false, userId }
      )
      liveSession = handle.session
      latestHolding = handle.holdingTyping
      latestHidden = handle.hidden
      latestSaveStalled = Boolean(
        (handle as { saveStalled?: boolean }).saveStalled
      )
      return null
    }
    vi.useRealTimers()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root!.render(
        createElement(
          ConvexProvider,
          { client: gate },
          createElement(Editor, { userId: 'x' })
        )
      )
    })
    await vi.waitFor(() => expect(liveSession).not.toBeNull(), {
      timeout: 5_000,
    })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })

    holdStore = true
    // Emergency storage slot also fails (e.g., quota full / blocked).
    const origStorageSet = storage.setItem.bind(storage)
    storage.setItem = () => {
      throw new DOMException('Quota exceeded', 'QuotaExceededError')
    }
    liveSession!.change({ title: 'Draft', doc: doc('Unsaved words.') })

    localStorage.removeItem(KEY)
    expect(move.reconcile(gate)).toBe(true)
    await act(async () => {
      root!.render(
        createElement(
          ConvexProvider,
          { client: swaps[0]! },
          createElement(Editor, { userId: null })
        )
      )
    })
    expect(latestHolding).toBe(true)
    expect(reloads).toHaveBeenCalledTimes(0)

    // Advance past quiet window + bounded flush wait: hold MUST end so the
    // writer sees SignedOutNotice (not-saved), and NO silent reload fires over
    // unsaved words.
    await vi.advanceTimersByTimeAsync(5_000)
    expect(latestHolding).toBe(false)
    expect(latestHidden).toBe(true)
    expect(liveSession!.status.kind === 'not-saved' || latestSaveStalled).toBe(
      true
    )
    expect(reloads).toHaveBeenCalledTimes(0)

    // Once IndexedDB and storage unstick, the draft finishes saving and
    // saveStalled clears.
    storage.setItem = origStorageSet
    holdStore = false
    for (const release of releaseWrites) release()
    await liveSession!.flushDevice()
    await vi.advanceTimersByTimeAsync(100)
    expect(liveSession!.needsLeaveGuard).toBe(false)
    expect(latestSaveStalled).toBe(false)
  })

  it('reloads /signin on client-side navigation out of a hold when another account signed in meanwhile', async () => {
    vi.resetModules()
    const storage = new MemoryStorage()
    const { store } = await freshStore(storage)
    const baseWrite = store.write.bind(store)
    let holdStore = false
    store.write = (...args) =>
      holdStore ? new Promise(() => {}) : baseWrite(...args)
    hoisted.store = store
    hoisted.storage = storage

    const { GatedConvexClient } =
      await import('@/components/providers/AuthSessionProvider')
    const move = await import('@/lib/auth/accountMove')
    const { useDraft } = await import('@/hooks/write/useDraft')

    const gate = new GatedConvexClient(ADDRESS, {
      webSocketConstructor: FakeSocket as unknown as typeof WebSocket,
      unsavedChangesWarning: false,
    })
    gate.swap = () => {}
    localStorage.setItem(KEY, token('x|s-nav'))
    await move.checked(gate, [async () => localStorage.getItem(KEY), vi.fn()], {
      forceRefreshToken: false,
    })

    const localId = newLocalId()
    let liveSession: DraftSession | null = null
    function Editor() {
      const handle = useDraft(
        { kind: 'local', localId },
        { loading: false, userId: 'x' }
      )
      liveSession = handle.session
      return null
    }
    vi.useRealTimers()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root!.render(
        createElement(ConvexProvider, { client: gate }, createElement(Editor))
      )
    })
    await vi.waitFor(() => expect(liveSession).not.toBeNull(), {
      timeout: 5_000,
    })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })

    holdStore = true
    liveSession!.change({ title: 'Draft', doc: doc('Typing...') })

    localStorage.removeItem(KEY)
    expect(move.reconcile(gate)).toBe(true)
    expect(reloads).toHaveBeenCalledTimes(0)

    // Another account signs in while the hold is active, then the writer
    // navigates client-side to /signin: SignInPage will not reload because
    // storage is non-empty, so the deferred reload must run here.
    localStorage.setItem(KEY, token('y|s-new'))
    window.history.replaceState(null, '', '/signin?returnTo=%2Fwrite%2F1')
    await act(async () => {
      root!.unmount()
    })
    root = null
    await vi.advanceTimersByTimeAsync(100)
    expect(reloads).toHaveBeenCalledTimes(1)
  })

  it('reloads immediately and keeps A’s words for A when checked() receives B’s token before any storage event', async () => {
    vi.resetModules()
    const storage = new MemoryStorage()
    const { store } = await freshStore(storage)
    const baseWrite = store.write.bind(store)
    let holdStore = false
    store.write = (...args) =>
      holdStore ? new Promise(() => {}) : baseWrite(...args)
    hoisted.store = store
    hoisted.storage = storage

    const { GatedConvexClient } =
      await import('@/components/providers/AuthSessionProvider')
    const move = await import('@/lib/auth/accountMove')
    const { useDraft } = await import('@/hooks/write/useDraft')

    const gate = new GatedConvexClient(ADDRESS, {
      webSocketConstructor: FakeSocket as unknown as typeof WebSocket,
      unsavedChangesWarning: false,
    })
    const swaps: GatedConvexClient[] = []
    gate.swap = (fresh) => swaps.push(fresh)
    localStorage.setItem(KEY, token('x|s-a'))
    await move.checked(gate, [async () => localStorage.getItem(KEY), vi.fn()], {
      forceRefreshToken: false,
    })
    expect(gate.bound).toBe('x')

    const localId = newLocalId()
    let liveSession: DraftSession | null = null
    let latestHolding = false
    let latestHidden = false
    function Editor({ userId }: { userId: string | null }) {
      const handle = useDraft(
        { kind: 'local', localId },
        { loading: false, userId }
      )
      liveSession = handle.session
      latestHolding = handle.holdingTyping
      latestHidden = handle.hidden
      return null
    }
    vi.useRealTimers()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root!.render(
        createElement(
          ConvexProvider,
          { client: gate },
          createElement(Editor, { userId: 'x' })
        )
      )
    })
    await vi.waitFor(() => expect(liveSession).not.toBeNull(), {
      timeout: 5_000,
    })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })

    holdStore = true
    liveSession!.change({
      title: 'Private A',
      doc: doc('A words typed before B arrived.'),
    })

    // Auth library hands checked() Account B's token before any storage event
    // triggers reconcile(): must reload at once, hide A's draft, and keep A's
    // words stored under A's ownerId.
    const nextToken = await move.checked(
      gate,
      [async () => token('y|s-b'), vi.fn()],
      { forceRefreshToken: true }
    )
    expect(nextToken).toBeNull()
    expect(gate.retired).toBe(true)
    expect(reloads).toHaveBeenCalledTimes(1)

    await act(async () => {
      root!.render(
        createElement(
          ConvexProvider,
          { client: swaps[0]! },
          createElement(Editor, { userId: null })
        )
      )
    })
    expect(latestHolding).toBe(false)
    expect(latestHidden).toBe(true)
    const dump = Array.from(
      { length: storage.length },
      (_, i) => storage.getItem(storage.key(i)!) ?? ''
    ).join('\n')
    expect(dump).toContain('A words typed before B arrived.')
    expect(dump).toContain('"ownerId":"x"')
  })

  it('holds and keeps every change when an idle saved draft gets one letter before retirement lands', async () => {
    vi.resetModules()
    const storage = new MemoryStorage()
    const { store } = await freshStore(storage)
    const baseWrite = store.write.bind(store)
    let holdStore = false
    store.write = (...args) =>
      holdStore ? new Promise(() => {}) : baseWrite(...args)
    hoisted.store = store
    hoisted.storage = storage

    const { GatedConvexClient } =
      await import('@/components/providers/AuthSessionProvider')
    const move = await import('@/lib/auth/accountMove')
    const { useDraft } = await import('@/hooks/write/useDraft')

    const gate = new GatedConvexClient(ADDRESS, {
      webSocketConstructor: FakeSocket as unknown as typeof WebSocket,
      unsavedChangesWarning: false,
    })
    const swaps: GatedConvexClient[] = []
    gate.swap = (fresh) => swaps.push(fresh)
    localStorage.setItem(KEY, token('x|s-old-order'))
    await move.checked(gate, [async () => localStorage.getItem(KEY), vi.fn()], {
      forceRefreshToken: false,
    })

    const localId = newLocalId()
    let liveSession: DraftSession | null = null
    let latestHolding = false
    let latestHidden = false
    function Editor({ userId }: { userId: string | null }) {
      const handle = useDraft(
        { kind: 'local', localId },
        { loading: false, userId }
      )
      liveSession = handle.session
      latestHolding = handle.holdingTyping
      latestHidden = handle.hidden
      return null
    }
    vi.useRealTimers()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root!.render(
        createElement(
          ConvexProvider,
          { client: gate },
          createElement(Editor, { userId: 'x' })
        )
      )
    })
    await vi.waitFor(() => expect(liveSession).not.toBeNull(), {
      timeout: 5_000,
    })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })

    // Draft is saved and sits idle well past the quiet window.
    liveSession!.change({ title: 'Draft', doc: doc('First words.') })
    await liveSession!.flushDevice()
    expect(liveSession!.needsLeaveGuard).toBe(false)
    await vi.advanceTimersByTimeAsync(3_000)

    // Store stalls; session ends on server, and the writer types a first
    // letter before retirement lands in the browser.
    holdStore = true
    liveSession!.change({ title: 'Draft', doc: doc('First words. E') })

    localStorage.removeItem(KEY)
    expect(move.reconcile(gate)).toBe(true)
    await act(async () => {
      root!.render(
        createElement(
          ConvexProvider,
          { client: swaps[0]! },
          createElement(Editor, { userId: null })
        )
      )
    })
    expect(reloads).toHaveBeenCalledTimes(0)
    expect(latestHolding).toBe(true)
    expect(latestHidden).toBe(false)

    // One more change comes, then none: every letter is kept on the device
    // before reload fires once.
    liveSession!.change({
      title: 'Draft',
      doc: doc('First words. Every last letter kept.'),
    })
    await vi.advanceTimersByTimeAsync(1_200)
    expect(reloads).toHaveBeenCalledTimes(1)
    expect(latestHolding).toBe(false)
    expect(latestHidden).toBe(true)
    const dump = Array.from(
      { length: storage.length },
      (_, i) => storage.getItem(storage.key(i)!) ?? ''
    ).join('\n')
    expect(dump).toContain('First words. Every last letter kept.')
  })

  it('aborts an active typing hold, flushes A’s words for A, and reloads at once when another account signs in meanwhile', async () => {
    vi.resetModules()
    const storage = new MemoryStorage()
    const { store } = await freshStore(storage)
    const baseWrite = store.write.bind(store)
    let holdStore = false
    store.write = (...args) =>
      holdStore ? new Promise(() => {}) : baseWrite(...args)
    hoisted.store = store
    hoisted.storage = storage

    const { GatedConvexClient } =
      await import('@/components/providers/AuthSessionProvider')
    const move = await import('@/lib/auth/accountMove')
    const { useDraft } = await import('@/hooks/write/useDraft')

    const gate = new GatedConvexClient(ADDRESS, {
      webSocketConstructor: FakeSocket as unknown as typeof WebSocket,
      unsavedChangesWarning: false,
    })
    const swaps: GatedConvexClient[] = []
    gate.swap = (fresh) => swaps.push(fresh)
    localStorage.setItem(KEY, token('x|s-hold-b'))
    await move.checked(gate, [async () => localStorage.getItem(KEY), vi.fn()], {
      forceRefreshToken: false,
    })

    const localId = newLocalId()
    let liveSession: DraftSession | null = null
    let latestHolding = false
    let latestHidden = false
    function Editor({ userId }: { userId: string | null }) {
      const handle = useDraft(
        { kind: 'local', localId },
        { loading: false, userId }
      )
      liveSession = handle.session
      latestHolding = handle.holdingTyping
      latestHidden = handle.hidden
      return null
    }
    vi.useRealTimers()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root!.render(
        createElement(
          ConvexProvider,
          { client: gate },
          createElement(Editor, { userId: 'x' })
        )
      )
    })
    await vi.waitFor(() => expect(liveSession).not.toBeNull(), {
      timeout: 5_000,
    })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })

    holdStore = true
    liveSession!.change({
      title: 'Hold A',
      doc: doc('Typed during sign-out hold.'),
    })

    // Tab 2 signs out -> page retires and holds while writer is typing.
    localStorage.removeItem(KEY)
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: KEY,
        newValue: null,
        storageArea: localStorage,
      })
    )
    await act(async () => {
      root!.render(
        createElement(
          ConvexProvider,
          { client: swaps[0]! },
          createElement(Editor, { userId: null })
        )
      )
    })
    expect(gate.retired).toBe(true)
    expect(latestHolding).toBe(true)
    expect(reloads).toHaveBeenCalledTimes(0)

    // While the hold is active, Tab 2 signs in as Account B: flushes A's words
    // under ownerId "x", drops the hold, and reloads at once without waiting.
    localStorage.setItem(KEY, token('y|s-b2'))
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: KEY,
        newValue: token('y|s-b2'),
        storageArea: localStorage,
      })
    )
    expect(latestHolding).toBe(false)
    expect(latestHidden).toBe(true)
    expect(reloads).toHaveBeenCalledTimes(1)
    expect(liveSession!.needsLeaveGuard).toBe(false)
    const dump = Array.from(
      { length: storage.length },
      (_, i) => storage.getItem(storage.key(i)!) ?? ''
    ).join('\n')
    expect(dump).toContain('Typed during sign-out hold.')
    expect(dump).toContain('"ownerId":"x"')
  })

  it('stalled device store plus another account signing in meanwhile asks before leaving instead of dropping words silently', async () => {
    vi.resetModules()
    const storage = new MemoryStorage()
    const { store } = await freshStore(storage)
    const baseWrite = store.write.bind(store)
    let holdStore = false
    store.write = (...args) =>
      holdStore ? new Promise(() => {}) : baseWrite(...args)
    hoisted.store = store
    hoisted.storage = storage

    const { GatedConvexClient } =
      await import('@/components/providers/AuthSessionProvider')
    const move = await import('@/lib/auth/accountMove')
    const { useDraft } = await import('@/hooks/write/useDraft')

    const gate = new GatedConvexClient(ADDRESS, {
      webSocketConstructor: FakeSocket as unknown as typeof WebSocket,
      unsavedChangesWarning: false,
    })
    const swaps: GatedConvexClient[] = []
    gate.swap = (fresh) => swaps.push(fresh)
    localStorage.setItem(KEY, token('x|s-stall-b'))
    await move.checked(gate, [async () => localStorage.getItem(KEY), vi.fn()], {
      forceRefreshToken: false,
    })

    const localId = newLocalId()
    let liveSession: DraftSession | null = null
    let latestHolding = false
    let latestHidden = false
    let latestSaveStalled = false
    function Editor({ userId }: { userId: string | null }) {
      const handle = useDraft(
        { kind: 'local', localId },
        { loading: false, userId }
      )
      liveSession = handle.session
      latestHolding = handle.holdingTyping
      latestHidden = handle.hidden
      latestSaveStalled = handle.saveStalled
      return null
    }
    vi.useRealTimers()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root!.render(
        createElement(
          ConvexProvider,
          { client: gate },
          createElement(Editor, { userId: 'x' })
        )
      )
    })
    await vi.waitFor(() => expect(liveSession).not.toBeNull(), {
      timeout: 5_000,
    })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })

    holdStore = true
    storage.setItem = () => {
      throw new DOMException('Quota exceeded', 'QuotaExceededError')
    }
    liveSession!.change({
      title: 'Stalled A',
      doc: doc('Unconfirmed words.'),
    })

    // Sign-out retires page and holds; flush times out into saveStalled (0 reloads).
    localStorage.removeItem(KEY)
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: KEY,
        newValue: null,
        storageArea: localStorage,
      })
    )
    await act(async () => {
      root!.render(
        createElement(
          ConvexProvider,
          { client: swaps[0]! },
          createElement(Editor, { userId: null })
        )
      )
    })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(latestHolding).toBe(false)
    expect(latestSaveStalled).toBe(true)
    expect(reloads).toHaveBeenCalledTimes(0)

    // Account B signs in on Tab 2: reload is requested while beforeunload still
    // guards the unconfirmed words so the browser asks before leaving.
    let unloadPrevented = false
    reloads.mockImplementation(() => {
      const ev = new Event('beforeunload', { cancelable: true })
      window.dispatchEvent(ev)
      unloadPrevented = ev.defaultPrevented
    })
    localStorage.setItem(KEY, token('y|s-b-stall'))
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: KEY,
        newValue: token('y|s-b-stall'),
        storageArea: localStorage,
      })
    )
    expect(reloads).toHaveBeenCalledTimes(1)
    expect(unloadPrevented).toBe(true)
    expect(liveSession!.needsLeaveGuard).toBe(true)
    expect(latestHidden).toBe(true)
  })

  it('keeps an active typing hold undisturbed when the same account signs back in on another tab', async () => {
    vi.resetModules()
    const storage = new MemoryStorage()
    const { store } = await freshStore(storage)
    const baseWrite = store.write.bind(store)
    let holdStore = false
    store.write = (...args) =>
      holdStore ? new Promise(() => {}) : baseWrite(...args)
    hoisted.store = store
    hoisted.storage = storage

    const { GatedConvexClient } =
      await import('@/components/providers/AuthSessionProvider')
    const move = await import('@/lib/auth/accountMove')
    const { useDraft } = await import('@/hooks/write/useDraft')

    const gate = new GatedConvexClient(ADDRESS, {
      webSocketConstructor: FakeSocket as unknown as typeof WebSocket,
      unsavedChangesWarning: false,
    })
    const swaps: GatedConvexClient[] = []
    gate.swap = (fresh) => swaps.push(fresh)
    localStorage.setItem(KEY, token('x|s-same-1'))
    await move.checked(gate, [async () => localStorage.getItem(KEY), vi.fn()], {
      forceRefreshToken: false,
    })

    const localId = newLocalId()
    let liveSession: DraftSession | null = null
    let latestHolding = false
    function Editor({ userId }: { userId: string | null }) {
      const handle = useDraft(
        { kind: 'local', localId },
        { loading: false, userId }
      )
      liveSession = handle.session
      latestHolding = handle.holdingTyping
      return null
    }
    vi.useRealTimers()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root!.render(
        createElement(
          ConvexProvider,
          { client: gate },
          createElement(Editor, { userId: 'x' })
        )
      )
    })
    await vi.waitFor(() => expect(liveSession).not.toBeNull(), {
      timeout: 5_000,
    })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })

    holdStore = true
    liveSession!.change({ title: 'Same A', doc: doc('Still typing.') })

    localStorage.removeItem(KEY)
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: KEY,
        newValue: null,
        storageArea: localStorage,
      })
    )
    await act(async () => {
      root!.render(
        createElement(
          ConvexProvider,
          { client: swaps[0]! },
          createElement(Editor, { userId: null })
        )
      )
    })
    expect(latestHolding).toBe(true)
    expect(reloads).toHaveBeenCalledTimes(0)

    // Same account A signs back in on Tab 2: nothing interrupts the hold.
    localStorage.setItem(KEY, token('x|s-same-2'))
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: KEY,
        newValue: token('x|s-same-2'),
        storageArea: localStorage,
      })
    )
    expect(latestHolding).toBe(true)
    expect(reloads).toHaveBeenCalledTimes(0)

    // Once typing stops, the normal quiet-window reload finishes once.
    await vi.advanceTimersByTimeAsync(1_200)
    expect(latestHolding).toBe(false)
    expect(reloads).toHaveBeenCalledTimes(1)
  })

  it('sign-in on /signin of a retired page still navigates to returnTo via enter(), not reloadOnce', async () => {
    vi.resetModules()
    const assign = vi.fn()
    vi.spyOn(window.location, 'assign').mockImplementation(assign)
    window.history.replaceState(null, '', '/signin?returnTo=%2Fwrite')

    const { GatedConvexClient } =
      await import('@/components/providers/AuthSessionProvider')
    const move = await import('@/lib/auth/accountMove')

    const gate = new GatedConvexClient(ADDRESS, {
      webSocketConstructor: FakeSocket as unknown as typeof WebSocket,
      unsavedChangesWarning: false,
    })
    const swaps: GatedConvexClient[] = []
    gate.swap = (fresh) => swaps.push(fresh)
    localStorage.setItem(KEY, token('x|s-signin'))
    await move.checked(gate, [async () => localStorage.getItem(KEY), vi.fn()], {
      forceRefreshToken: false,
    })

    // Another account signs in on Tab 2 while on /signin: retired, no auto-reload.
    localStorage.setItem(KEY, token('y|s-other'))
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: KEY,
        newValue: token('y|s-other'),
        storageArea: localStorage,
      })
    )
    expect(gate.retired).toBe(true)
    expect(reloads).toHaveBeenCalledTimes(0)

    // Unguarded enter() (e.g. passkey register completing on retired /signin)
    // still navigates to returnTo instead of reloading /signin.
    const signIn = vi.fn(async () => {
      localStorage.setItem(KEY, token('z|s-new'))
      return { signingIn: true }
    })
    await expect(
      move.enter(swaps[0]!, signIn, 'passkey', { flow: 'register' })
    ).rejects.toThrow('moved')
    expect(reloads).toHaveBeenCalledTimes(0)
    expect(assign).toHaveBeenCalledTimes(1)
    expect(String(assign.mock.calls[0]?.[0])).toBe(
      `${window.location.origin}/write`
    )
  })

  it('two tabs passing a session back and forth within the move window do not reload each other', async () => {
    vi.resetModules()
    // Simulate a tab that already reloaded on x>y moments ago.
    sessionStorage.setItem('quilltip:account-moved', `x>y@${Date.now()}`)
    const storage = new MemoryStorage()
    const { store } = await freshStore(storage)
    const baseWrite = store.write.bind(store)
    let holdStore = false
    store.write = (...args) =>
      holdStore ? new Promise(() => {}) : baseWrite(...args)
    hoisted.store = store
    hoisted.storage = storage

    const { GatedConvexClient } =
      await import('@/components/providers/AuthSessionProvider')
    const move = await import('@/lib/auth/accountMove')
    const { useDraft } = await import('@/hooks/write/useDraft')

    const gate = new GatedConvexClient(ADDRESS, {
      webSocketConstructor: FakeSocket as unknown as typeof WebSocket,
      unsavedChangesWarning: false,
    })
    gate.swap = () => {}
    localStorage.setItem(KEY, token('x|s-ping'))
    await move.checked(gate, [async () => localStorage.getItem(KEY), vi.fn()], {
      forceRefreshToken: false,
    })

    const localId = newLocalId()
    let liveSession: DraftSession | null = null
    function Editor({ userId }: { userId: string | null }) {
      const handle = useDraft(
        { kind: 'local', localId },
        { loading: false, userId }
      )
      liveSession = handle.session
      return null
    }
    vi.useRealTimers()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root!.render(
        createElement(
          ConvexProvider,
          { client: gate },
          createElement(Editor, { userId: 'x' })
        )
      )
    })
    await vi.waitFor(() => expect(liveSession).not.toBeNull(), {
      timeout: 5_000,
    })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })

    holdStore = true
    liveSession!.change({ title: 'Ping', doc: doc('Active edit.') })

    localStorage.removeItem(KEY)
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: KEY,
        newValue: null,
        storageArea: localStorage,
      })
    )
    // Now Account B appears again within ACCOUNT_MOVE_WINDOW_MS: words flush,
    // hold drops, and reloadOnce suppresses a bounce-loop reload.
    localStorage.setItem(KEY, token('y|s-pong'))
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: KEY,
        newValue: token('y|s-pong'),
        storageArea: localStorage,
      })
    )
    expect(reloads).toHaveBeenCalledTimes(0)
  })
})

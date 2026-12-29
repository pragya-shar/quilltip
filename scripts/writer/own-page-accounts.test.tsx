// @vitest-environment happy-dom
// A writer's page that is open while another tab signs in as somebody else,
// or signs out: the app's own root provider and payments shell, on a socket
// whose server is a stand-in. A page load has one account. It lets that
// account go, and what was pressed for it, and loads again for the next.
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Id } from '@/convex/_generated/dataModel'
import type { paymentsStore as PaymentsStore } from '@/lib/payments/store'

const ADDRESS = 'https://local.convex.cloud'
const PLACE = ADDRESS.replace(/[^a-zA-Z0-9]/g, '')
const KEY = `__convexAuthJWT_${PLACE}`
const REFRESH = `__convexAuthRefreshToken_${PLACE}`
const WRITER = 'w1' as Id<'users'>
const token = (sub: string) => {
  const now = Math.floor(Date.now() / 1000)
  const claims = { sub, iat: now, exp: now + 3600 }
  return `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`
}
/** A session's own refresh: new tokens for the account the token names. */
const renew = async (_: unknown, init: { body: string }) => {
  const { args } = JSON.parse(init.body) as {
    args: { refreshToken?: string }[]
  }
  const sub = args[0]?.refreshToken
  return Response.json({
    status: 'success',
    value: { tokens: sub ? { token: token(sub), refreshToken: sub } : null },
    logLines: [],
  })
}
/** The session that this browser holds. */
const hold = (sub: string | null) => {
  if (sub === null) {
    localStorage.removeItem(REFRESH)
    localStorage.removeItem(KEY)
    return
  }
  localStorage.setItem(REFRESH, sub)
  localStorage.setItem(KEY, token(sub))
}

const version = (identity: number) => ({
  querySet: 0,
  identity,
  ts: 'AAAAAAAAAAA=',
})
let sockets: FakeSocket[] = []
class FakeSocket {
  static CONNECTING = 0
  static OPEN = 1
  static CLOSING = 2
  static CLOSED = 3
  readyState = 0
  frames: string[] = []
  identity = 0
  onopen?: () => void
  onclose?: (event: { code: number; reason: string }) => void
  onmessage?: (event: { data: string }) => void
  constructor() {
    sockets.push(this)
    setTimeout(() => {
      if (this.readyState !== 0) return
      this.readyState = 1
      this.onopen?.()
    }, 0)
  }
  send(data: string) {
    const { type } = JSON.parse(data) as { type: string }
    this.frames.push(type)
    if (type === 'Authenticate') setTimeout(() => this.accept(), 0)
  }
  accept() {
    this.onmessage?.({
      data: JSON.stringify({
        type: 'Transition',
        startVersion: version(this.identity),
        endVersion: version(++this.identity),
        modifications: [],
        clientClockSkew: 0,
      }),
    })
  }
  close() {
    this.readyState = 3
    setTimeout(() => this.onclose?.({ code: 1000, reason: '' }), 0)
  }
  addEventListener() {}
  removeEventListener() {}
}

const pass = ({ children }: { children?: ReactNode }) => children ?? null
vi.mock('next/navigation', () => ({ usePathname: () => '/writer' }))
vi.mock('next/dynamic', () => ({ default: () => () => null }))
vi.mock('@/shell/SignOutWatch', () => ({ SignOutWatch: () => null }))
vi.mock('@/shell/signOut/liveViewer', () => ({ LiveSignOutViewer: pass }))

const setItem = Storage.prototype.setItem
let host: HTMLElement
let root: Root
let store: typeof PaymentsStore
let reloads: ReturnType<typeof vi.fn<() => void>>
/** What the page said of its reader, each change once. */
let said: string[]

beforeEach(() => {
  vi.resetModules()
  sockets = []
  said = []
  localStorage.clear()
  sessionStorage.clear()
  window.history.replaceState(null, '', '/writer')
  reloads = vi.fn<() => void>()
  vi.spyOn(window.location, 'reload').mockImplementation(reloads)
  vi.stubEnv('NEXT_PUBLIC_CONVEX_URL', ADDRESS)
  vi.stubGlobal('WebSocket', FakeSocket)
  vi.stubGlobal('fetch', renew)
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: { request: (_: string, run: () => unknown) => run() },
  })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  Storage.prototype.setItem = setItem
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

const settle = () =>
  act(async () => {
    await new Promise((done) => setTimeout(done, 5))
  })
const until = (check: () => void) =>
  vi.waitFor(async () => {
    await settle()
    check()
  })

/** The writer's page in a browser that holds the session `sub`. */
async function open(sub: string) {
  hold(sub)
  await import('@/shell/signOut/session')
  const { AppProviders } = await import('@/shell/AppProviders')
  const { PaymentsShell, engineCode } =
    await import('@/components/payments/PaymentsShell')
  const { EditProfile } = await import('@/components/writer/EditProfile')
  const { OthersOnly } = await import('@/components/writer/OthersOnly')
  const { useOwnPage } = await import('@/components/writer/useOwnPage')
  const { shellRuntime } = await import('@/lib/payments/runtime')
  store = (await import('@/lib/payments/store')).paymentsStore
  // The engine is still on its way: a press waits for it.
  engineCode.load = () => new Promise(() => {})
  const target = { kind: 'article', articleId: 'a1' } as never
  const meta = { articleTitle: 'An article', writerName: 'W' } as never
  function Bar() {
    const tip = shellRuntime.useTip(target, meta, 'dock')
    return <button onClick={() => void tip.tip()}>Tip</button>
  }
  function Said() {
    const own = useOwnPage(WRITER)
    const now = own === undefined ? 'not known' : own ? 'writer' : 'reader'
    if (said.at(-1) !== now) said.push(now)
    return null
  }
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  await act(async () =>
    root.render(
      <AppProviders>
        <PaymentsShell />
        <Said />
        <EditProfile userId={WRITER} />
        <OthersOnly userId={WRITER}>
          <Bar />
        </OthersOnly>
      </AppProviders>
    )
  )
}
const inAnotherTab = (sub: string | null) =>
  act(async () => {
    hold(sub)
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: KEY,
        newValue: localStorage.getItem(KEY),
        storageArea: localStorage,
      })
    )
    await new Promise((done) => setTimeout(done, 5))
  })
const bar = () =>
  [...host.querySelectorAll('button')].find((b) => b.textContent === 'Tip')
const waiting = () => Object.values(store.get().queuedTaps).map((t) => t.pair)

it.each([
  ['the writer signs in there', 'w1|s2'],
  ['a third account signs in there', 'u2|s2'],
  ['the reader signs out there', null],
])('lets a reader’s waiting press go: %s', async (_, next) => {
  await open('u1|s1')
  await until(() => expect(store.get().auth).toBe('signed-in'))
  await act(async () => bar()!.click())
  expect(waiting()).toEqual(['u1|s1'])
  const socket = sockets.at(-1)!
  const sent = socket.frames.length
  await inAnotherTab(next)
  await settle()
  expect(waiting()).toEqual([])
  expect(socket.frames.slice(sent)).toEqual([])
  expect(reloads).toHaveBeenCalledTimes(1)
  // A press now, before the page has loaded again, waits for nobody.
  await act(async () => bar()?.click())
  expect(waiting()).toEqual([])
  expect(said).not.toContain('writer')
})

it.each([
  ['a reader signs in there', 'u1|s2'],
  ['the writer signs out there', null],
])('takes the writer’s edit away at once: %s', async (_, next) => {
  await open('w1|s1')
  await until(() => expect(host.textContent).toBe('Edit profile'))
  // First as the server drew it, for a reader.
  expect(said).toEqual(['reader', 'not known', 'writer'])
  await inAnotherTab(next)
  expect(host.textContent).not.toContain('Edit profile')
  expect(reloads).toHaveBeenCalledTimes(1)
})

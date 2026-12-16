// @vitest-environment happy-dom
// The app's two root providers (shell/AppProviders.tsx and the legacy
// components/providers/Providers.tsx), mounted as they are, with their own
// module client on a fake socket. When the page load is retired
// (lib/auth/accountMove.ts) the provider takes the new client without
// remounting what is below it, and a later mount on the same page load
// never starts a client that could take another account.
import { act, createElement, useState, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { useConvex } from 'convex/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GatedConvexClient } from '@/components/providers/AuthSessionProvider'

const ADDRESS = 'https://local.convex.cloud'
const KEY = `__convexAuthJWT_${ADDRESS.replace(/[^a-zA-Z0-9]/g, '')}`

const token = (sub: string) =>
  `h.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.s`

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

const pass = ({ children }: { children?: ReactNode }) => children ?? null
vi.mock('next/navigation', () => ({ usePathname: () => '/write' }))
vi.mock('next/dynamic', () => ({ default: () => () => null }))
vi.mock('@/shell/SignOutWatch', () => ({ SignOutWatch: () => null }))
vi.mock('@/shell/signOut/liveViewer', () => ({ LiveSignOutViewer: pass }))
vi.mock('@/shell/liveBalance', () => ({ useLiveBalance: () => null }))
vi.mock('@/components/theme/ThemeProvider', () => ({ ThemeProvider: pass }))
vi.mock('@/components/providers/WalletActivationContext', () => ({
  WalletActivationProvider: pass,
}))
vi.mock('@/components/providers/WalletProvider', () => ({
  WalletProvider: pass,
}))
vi.mock('@/components/error/ErrorBoundary', () => ({ ErrorBoundary: pass }))

const settle = () => new Promise((done) => setTimeout(done, 5))

beforeEach(() => {
  vi.resetModules()
  sockets = []
  localStorage.clear()
  sessionStorage.clear()
  window.history.replaceState(null, '', '/write')
  vi.spyOn(window.location, 'reload').mockImplementation(() => {})
  vi.stubEnv('NEXT_PUBLIC_CONVEX_URL', ADDRESS)
  vi.stubGlobal('WebSocket', FakeSocket)
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

function storedElsewhere(value: string | null) {
  if (value === null) localStorage.removeItem(KEY)
  else localStorage.setItem(KEY, value)
  window.dispatchEvent(
    new StorageEvent('storage', {
      key: KEY,
      newValue: value,
      storageArea: localStorage,
    })
  )
}

const ROOTS = {
  shell: async () => (await import('@/shell/AppProviders')).AppProviders,
  legacy: async () =>
    (await import('@/components/providers/Providers')).default,
}

describe.each(Object.keys(ROOTS) as (keyof typeof ROOTS)[])(
  'the %s root provider',
  (name) => {
    async function mounted() {
      await import('@/shell/signOut/session')
      const Root = (await ROOTS[name]()) as (props: {
        children: ReactNode
      }) => ReactNode
      const seen = { client: null as GatedConvexClient | null, created: 0 }
      function Words() {
        // Made once per mount: a remount (lost words) would make it again.
        useState(() => (seen.created += 1))
        seen.client = useConvex() as GatedConvexClient
        return null
      }
      const root = createRoot(document.createElement('div'))
      const render = () =>
        act(async () =>
          root.render(createElement(Root, { children: createElement(Words) }))
        )
      await render()
      return { seen, root, render }
    }

    async function boundToX(seen: { client: GatedConvexClient | null }) {
      const gate = seen.client!
      await act(async () => {
        storedElsewhere(token('x|s1'))
        await settle()
      })
      // React applies the session once each act ends: as many as it takes.
      for (let i = 0; i < 100 && gate.bound !== 'x'; i++)
        await act(async () => {
          await settle()
        })
      expect(gate.bound).toBe('x')
      return gate
    }

    it.each([
      ['another account stored', token('y|s9')],
      ['its session removed (a sign-out in another tab)', null],
    ])(
      'takes the new client when the page is retired (%s): nothing below remounts, the old socket sends nothing',
      async (_, stored) => {
        const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
        const { seen, root } = await mounted()
        const gate = await boundToX(seen)
        const socket = sockets[0]!
        const before = socket.frames.length
        await act(async () => {
          storedElsewhere(stored)
          await settle()
        })
        expect(socket.frames.slice(before)).toEqual([])
        expect(seen.client).not.toBe(gate)
        expect(seen.client!.retired).toBe(true)
        expect(seen.created).toBe(1)
        expect(errors.mock.calls.flat().join(' ')).not.toMatch(
          /already been closed/
        )
        await act(async () => root.unmount())
      }
    )

    it('mounted again on a retired page load: never a client that can take an account', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const first = await mounted()
      await boundToX(first.seen)
      await act(async () => {
        storedElsewhere(token('y|s9'))
        await settle()
      })
      await act(async () => first.root.unmount())
      const again = await mounted().catch(() => null)
      const client = again?.seen.client
      expect(client === null || client === undefined || client.retired).toBe(
        true
      )
      if (again) await act(async () => again.root.unmount())
    })
  }
)

// @vitest-environment happy-dom
// How the sign-in page goes back (components/signin/useGoBack.ts): inside
// the app for a page load that holds no account, or holds the one now
// signed in; by a full load for one that held another account, which the
// sign-in retires (lib/auth/accountMove.ts).
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  bound: undefined as string | undefined,
  retired: undefined as boolean | undefined,
  stored: null as string | null,
  keepsToken: false,
  waits: [] as unknown[],
  pushed: [] as string[],
  left: [] as string[],
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: (target: string) => h.pushed.push(`push ${target}`),
    replace: (target: string) => h.pushed.push(`replace ${target}`),
  }),
}))
vi.mock('convex/react', () => ({
  useConvex: () => ({
    bound: h.bound,
    retired: h.retired,
    keepsToken: h.keepsToken,
  }),
}))
vi.mock('@/lib/auth/accountMove', () => ({ storedAccount: () => h.stored }))
vi.mock('@/lib/auth/leaveWhenQuiet', () => ({
  leaveWhenQuiet: (
    leave: () => void,
    limitMs: number,
    _page: unknown,
    awaitGuardMs: number
  ) => {
    h.waits.push({ limitMs, awaitGuardMs })
    leave()
  },
}))

const { useGoBack } = await import('@/components/signin/useGoBack')

beforeEach(() => {
  Object.assign(h, {
    bound: undefined,
    retired: undefined,
    stored: null,
    keepsToken: false,
    waits: [],
    pushed: [],
    left: [],
  })
  vi.spyOn(window.location, 'assign').mockImplementation((target) =>
    h.left.push(`assign ${String(target)}`)
  )
  vi.spyOn(window.location, 'replace').mockImplementation((target) =>
    h.left.push(`replace ${String(target)}`)
  )
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
})

function goBackWith(plan: Parameters<typeof useGoBack>[0]) {
  let goBack!: ReturnType<typeof useGoBack>
  function Page() {
    goBack = useGoBack(plan)
    return null
  }
  act(() =>
    createRoot(document.createElement('div')).render(createElement(Page))
  )
  return goBack
}

const inApp = { kind: 'in-app', target: '/write' } as const

const settle = () => new Promise((done) => setTimeout(done, 20))

describe('going back after a sign-in', () => {
  it('a page load that holds no account: inside the app', () => {
    const goBack = goBackWith(inApp)
    goBack('push')
    goBack('replace')
    expect(h.pushed).toEqual(['push /write', 'replace /write'])
    expect(h.left).toEqual([])
  })

  it('one that holds the account now signed in: inside the app', async () => {
    Object.assign(h, { bound: 'x', stored: 'x' })
    const goBack = goBackWith(inApp)
    goBack('push')
    await vi.waitFor(() => expect(h.pushed).toEqual(['push /write']))
    await settle()
    expect(h.pushed).toEqual(['push /write'])
    expect(h.left).toEqual([])
  })

  it('one that holds another account than the one now signed in: a full load', async () => {
    Object.assign(h, { bound: 'x', stored: 'y' })
    const goBack = goBackWith(inApp)
    goBack('push')
    goBack('replace')
    await vi.waitFor(() =>
      expect(h.left).toEqual(['assign /write', 'replace /write'])
    )
    await settle()
    expect(h.left).toEqual(['assign /write', 'replace /write'])
    expect(h.pushed).toEqual([])
  })

  it('one already retired: a full load, whatever is stored', async () => {
    Object.assign(h, { bound: 'x', stored: 'x', retired: true })
    const goBack = goBackWith(inApp)
    goBack('push')
    await vi.waitFor(() => expect(h.left).toEqual(['assign /write']))
    await settle()
    expect(h.left).toEqual(['assign /write'])
    expect(h.pushed).toEqual([])
  })

  it('a page outside the new app: a full load either way', () => {
    const goBack = goBackWith({
      kind: 'full-load',
      target: '/legacy',
      limitMs: 2000,
      awaitGuardMs: 600,
    })
    goBack('push')
    expect(h.left).toEqual(['assign /legacy'])
    // It started with a stored token: the new one is refreshed first.
    expect(h.waits).toEqual([{ limitMs: 2000, awaitGuardMs: 600 }])
  })

  it('a full load from a page that started signed out waits for no refresh, since none follows', () => {
    h.keepsToken = true
    const goBack = goBackWith({
      kind: 'full-load',
      target: '/legacy',
      limitMs: 2000,
      awaitGuardMs: 600,
    })
    goBack('push')
    expect(h.left).toEqual(['assign /legacy'])
    expect(h.waits).toEqual([{ limitMs: 2000, awaitGuardMs: 0 }])
  })
})

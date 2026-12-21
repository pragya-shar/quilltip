// @vitest-environment happy-dom
// Exercise the standalone page with the real account gate and a synthetic SDK.
vi.mock('@/components/signin/signin.css', () => ({}))
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { it, expect, vi } from 'vitest'
const h = vi.hoisted(() => ({
  gate: { url: 'https://fixture.test', bound: null, retired: false },
  send: vi.fn(async (_provider: string, _params: { flow: string }) => {
    throw new Error('fixture stop')
  }),
  back: vi.fn(),
}))
vi.mock('convex/react', () => ({ useConvex: () => h.gate }))
vi.mock('@convex-dev/auth/react', () => ({
  useAuthActions: () => ({ signIn: h.send }),
}))
vi.mock('@/components/signin/useGoBack', () => ({ useGoBack: () => h.back }))
vi.mock('@/hooks/auth/useAuthPhase', () => ({
  useAuthPhase: () => 'signed-out',
}))
vi.mock('@/components/signin/PasskeyChoice', () => ({
  PasskeyChoice: () => null,
}))
vi.mock('@/lib/convex/useQueryState', () => ({
  useQueryState: () => ({ status: 'success', data: false }),
}))
vi.mock('@/hooks/auth/usePasskeySupported', () => ({
  usePasskeySupported: () => false,
}))
vi.mock('@/lib/auth/afterSignIn', () => ({ runAfterSignIn: async () => [] }))
vi.mock(
  '@/shell/signOut/session',
  async () => await import('@/lib/auth/accountMove')
)
vi.stubEnv('NEXT_PUBLIC_SIGN_IN_PATH', '/signin')
const { SignInPage } = await import('@/components/signin/SignInPage')
vi.unstubAllEnvs()
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
const key = '__convexAuthJWT_httpsfixturetest'
const marker = 'inert-fixture-marker'
const stopped = 'This page is out of date. Your password was not sent.'
it.each([
  ['sign-in', 'clean', null],
  ['sign-in', 'stored', stopped],
  ['create', 'stored', stopped],
  [
    'create',
    'after signup',
    'This page is out of date. Load sign-in again to continue.',
  ],
  [
    'sign-in',
    'unreadable',
    'Quilltip can’t read this browser’s storage, which signing in needs. Your password was not sent. Allow site storage for Quilltip, then load sign-in again.',
  ],
] as const)(
  'standalone %s with storage %s',
  async (initialMode, state, message) => {
    window.history.replaceState(null, '', '/signin?returnTo=%2Fpocket')
    localStorage.clear()
    h.send.mockClear()
    h.back.mockClear()
    if (state === 'stored') localStorage.setItem(key, marker)
    if (state === 'after signup')
      h.send.mockImplementationOnce(async () => {
        localStorage.setItem(key, marker)
        throw Object.assign(new Error('existing account'), {
          data: 'EMAIL_IN_USE',
        })
      })
    const assign = vi
      .spyOn(window.location, 'assign')
      .mockImplementation(() => {})
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    const get = localStorage.getItem.bind(localStorage)
    const read = vi
      .spyOn(localStorage, 'getItem')
      .mockImplementation((name) => {
        if (state === 'unreadable' && name === key)
          throw new Error('storage unavailable')
        return get(name)
      })
    try {
      await act(async () =>
        root.render(
          createElement(SignInPage, {
            initialMode,
            returnTo: '/pocket',
            plan: { kind: 'in-app', target: '/pocket' },
            passkeyRegistration: false,
            children: null,
          })
        )
      )
      host.querySelector<HTMLInputElement>('input[name=email]')!.value =
        'reader@example.test'
      const password = host.querySelector<HTMLInputElement>(
        'input[name=password]'
      )!
      password.value = 'Synthetic-example-2'
      await act(async () => {
        host.querySelector<HTMLButtonElement>('button[type=submit]')!.click()
        await vi.dynamicImportSettled()
      })
      expect(h.back).not.toHaveBeenCalled()
      expect(h.send.mock.calls.map(([, params]) => params.flow)).toEqual(
        state === 'clean'
          ? ['signIn']
          : state === 'after signup'
            ? ['signUp']
            : []
      )
      expect(assign).not.toHaveBeenCalled()
      if (message) {
        expect(password.value).toBe('')
        if (state === 'after signup')
          expect(host.textContent).not.toContain('Your password was not sent.')
        expect(host.textContent).toContain(message)
        const fresh = host.querySelector<HTMLAnchorElement>(
          'a[href^="/signin?"]'
        )
        expect(fresh?.textContent).toBe('Load sign-in again')
        expect(fresh?.getAttribute('href')).toBe('/signin?returnTo=%2Fpocket')
        if (state !== 'unreadable') expect(get(key)).toBe(marker)
      }
    } finally {
      act(() => root.unmount())
      host.remove()
      read.mockRestore()
      localStorage.clear()
      assign.mockRestore()
    }
  }
)

it.each(['sign-in', 'create'] as const)(
  'a lost %s reply leaves only a safe GET with the sentence intact',
  async (initialMode) => {
    const host = document.createElement('div')
    const root = createRoot(host)
    h.send.mockClear()
    h.back.mockClear()
    h.send.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    const target = '/article#sentence-4'
    try {
      await act(async () =>
        root.render(
          createElement(SignInPage, {
            initialMode,
            returnTo: target,
            plan: { kind: 'in-app', target },
            passkeyRegistration: false,
            children: null,
          })
        )
      )
      host.querySelector<HTMLInputElement>('input[name=email]')!.value =
        'reader@example.test'
      const password = host.querySelector<HTMLInputElement>(
        'input[name=password]'
      )!
      password.value = 'Synthetic-example-2'
      await act(async () => {
        host
          .querySelector('form')!
          .dispatchEvent(
            new Event('submit', { bubbles: true, cancelable: true })
          )
        await vi.dynamicImportSettled()
      })
      expect(h.send).toHaveBeenCalledTimes(1)
      expect(h.back).not.toHaveBeenCalled()
      expect(password.value).toBe('')
      expect(host.textContent).toContain(
        initialMode === 'create'
          ? 'We couldn’t confirm whether your account was created. Check your connection, then reload to see.'
          : 'We couldn’t confirm whether you signed in.'
      )
      expect(host.querySelector('form')).toBeNull()
      expect(host.querySelector('a')?.getAttribute('href')).toBe(
        '/signin?returnTo=%2Farticle%23sentence-4'
      )
    } finally {
      act(() => root.unmount())
    }
  }
)

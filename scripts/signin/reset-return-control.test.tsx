// @vitest-environment happy-dom
// Exercise the standalone page with the real account gate and a synthetic SDK.
vi.mock('@/components/signin/signin.css', () => ({}))
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { it, expect, vi } from 'vitest'
const h = vi.hoisted(() => ({
  gate: { url: 'https://fixture.test', bound: null, retired: false },
  send: vi.fn(async () => {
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
it.each([false, true])(
  'standalone submit, retained marker %s',
  async (retained) => {
    window.history.replaceState(null, '', '/signin?returnTo=%2Fpocket')
    localStorage.clear()
    h.send.mockClear()
    if (retained)
      localStorage.setItem(
        '__convexAuthJWT_httpsfixturetest',
        'inert-fixture-marker'
      )
    const assign = vi
      .spyOn(window.location, 'assign')
      .mockImplementation(() => {})
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    try {
      await act(async () =>
        root.render(
          createElement(SignInPage, {
            initialMode: 'sign-in',
            returnTo: '/pocket',
            plan: { kind: 'in-app', target: '/pocket' },
            passkeyRegistration: false,
            children: null,
          })
        )
      )
      host.querySelector<HTMLInputElement>('input[name=email]')!.value =
        'reader@example.test'
      host.querySelector<HTMLInputElement>('input[name=password]')!.value =
        'Synthetic-example-2'
      await act(async () => {
        host.querySelector<HTMLButtonElement>('button[type=submit]')!.click()
        await vi.dynamicImportSettled()
      })
      expect(h.back).not.toHaveBeenCalled()
      expect(h.send).toHaveBeenCalledTimes(retained ? 0 : 1)
      // Product expectation: never silently navigate to Today on an unsent submit.
      expect(assign).not.toHaveBeenCalled()
      if (retained) {
        expect(host.textContent).toContain('Your password was not sent.')
        const fresh = host.querySelector<HTMLAnchorElement>(
          'a[href^="/signin?"]'
        )
        expect(fresh?.textContent).toBe('Start a fresh sign-in')
        expect(fresh?.getAttribute('href')).toBe('/signin?returnTo=%2Fpocket')
        expect(
          host.querySelector<HTMLInputElement>('input[name=password]')?.value ??
            ''
        ).toBe('')
        expect(localStorage.getItem('__convexAuthJWT_httpsfixturetest')).toBe(
          'inert-fixture-marker'
        )
      }
    } finally {
      act(() => root.unmount())
      host.remove()
      localStorage.clear()
      assign.mockRestore()
    }
  }
)

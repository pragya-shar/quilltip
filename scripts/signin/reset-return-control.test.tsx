// @vitest-environment happy-dom
// Exercise the standalone page with the real account gate and a synthetic SDK.
vi.mock('@/components/signin/signin.css', () => ({}))
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { it, expect, vi } from 'vitest'
const h = vi.hoisted(() => ({
  gate: { url: 'https://fixture.test', bound: null, retired: false },
  send: vi.fn(
    async (
      _provider: string,
      _params: { flow: string; email?: string; password?: string }
    ): Promise<{ signingIn: boolean }> => {
      throw new Error('fixture stop')
    }
  ),
  back: vi.fn(),
  mark: vi.fn(),
  phase: 'signed-out',
}))
vi.mock('convex/react', () => ({ useConvex: () => h.gate }))
vi.mock('@convex-dev/auth/react', () => ({
  useAuthActions: () => ({ signIn: h.send }),
}))
vi.mock('@/components/signin/useGoBack', () => ({ useGoBack: () => h.back }))
vi.mock('@/hooks/auth/useAuthPhase', () => ({
  useAuthPhase: () => h.phase,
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
vi.mock('@/lib/auth/intentStore', async (original) => ({
  ...(await original<typeof import('@/lib/auth/intentStore')>()),
  markIntentSignedIn: h.mark,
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
const tokenFor = (account: string) =>
  `x.${btoa(JSON.stringify({ sub: `${account}|session` }))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')}.y`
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
          ? 'We couldn’t confirm whether your account was created. Reload, then create it again with the same email and password. If it was made, you’ll be signed in.'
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

it.each(['confirmed', 'lost', 'dismissed'] as const)(
  'after reloading and creating again with the same details, the existing account sign-in is %s',
  async (outcome) => {
    const host = document.createElement('div')
    const root = createRoot(host)
    const details = {
      email: 'reader@example.test',
      password: 'Synthetic-example-2',
    }
    const draw = () =>
      root.render(
        createElement(SignInPage, {
          initialMode: 'create',
          returnTo: '/pocket',
          plan: { kind: 'in-app', target: '/pocket' },
          passkeyRegistration: false,
          children: null,
        })
      )
    const press = async () => {
      host.querySelector<HTMLInputElement>('input[name=email]')!.value =
        details.email
      const field = host.querySelector<HTMLInputElement>(
        'input[name=password]'
      )!
      field.value = details.password
      await act(async () => {
        host
          .querySelector('form')!
          .dispatchEvent(
            new Event('submit', { bubbles: true, cancelable: true })
          )
        await vi.dynamicImportSettled()
      })
      return field
    }
    h.send.mockClear()
    h.mark.mockClear()
    h.back.mockClear()
    let finish!: () => void
    h.send
      .mockRejectedValueOnce(new TypeError('connection lost'))
      .mockRejectedValueOnce({ data: 'EMAIL_IN_USE' })
      .mockImplementationOnce(async () => {
        await new Promise<void>((resolve) => {
          finish = resolve
        })
        if (outcome === 'lost') throw new TypeError('connection lost')
        localStorage.setItem(key, tokenFor('u1'))
        return { signingIn: true, signedInAccount: 'u1' }
      })
    try {
      await act(async () => draw())
      await press()
      expect(host.textContent).toContain('Reload, then create it again')
      expect(h.send).toHaveBeenCalledTimes(1)
      act(() => root.render(null))
      await act(async () => draw())
      const field = await press()
      expect(h.send.mock.calls.map(([, params]) => params)).toEqual(
        ['signUp', 'signUp', 'signIn'].map((flow) => ({ ...details, flow }))
      )
      expect(h.mark).not.toHaveBeenCalled()
      if (outcome === 'dismissed') act(() => root.render(null))
      await act(async () => finish())
      if (outcome === 'confirmed') {
        expect(host.textContent).toContain('Checking your sign-in…')
        h.phase = 'signed-in'
        await act(async () => draw())
        expect(h.mark.mock.calls).toEqual([['u1']])
        expect(h.back).toHaveBeenCalledExactlyOnceWith('push')
      } else {
        expect(h.mark).not.toHaveBeenCalled()
        expect(h.back).not.toHaveBeenCalled()
        if (outcome === 'lost') {
          expect(field.value).toBe('')
          expect(host.textContent).toContain(
            'We couldn’t confirm whether you signed in.'
          )
          expect(host.querySelector('form')).toBeNull()
          expect(host.querySelector('a')?.textContent).toBe('Reload and check')
        }
      }
      expect(h.send).toHaveBeenCalledTimes(3)
    } finally {
      h.phase = 'signed-out'
      localStorage.clear()
      act(() => root.unmount())
    }
  }
)

it('reloads /signin once when mounted on a retired client with empty storage, and hides the form only once reload starts (never on a refused or skipped reload)', async () => {
  window.history.replaceState(null, '', '/write/draft-1')
  localStorage.clear()
  const move = await import('@/lib/auth/accountMove')
  const reload = vi
    .spyOn(window.location, 'reload')
    .mockImplementation(() => {})
  // A reload refused on another page (e.g. unsaved draft beforeunload Stay)
  // sets reloading on that route and must not block /signin later.
  expect(move.reloadOnce('x>null', null, () => window.location.reload())).toBe(
    true
  )
  expect(reload).toHaveBeenCalledTimes(1)

  window.history.replaceState(null, '', '/signin?returnTo=%2Fpocket')
  const host = document.createElement('div')
  const root = createRoot(host)
  h.gate.retired = true
  try {
    // First mount on /signin after the refused reload on /write: starts a
    // real reload and only then hides the form.
    await act(async () => {
      root.render(
        createElement(SignInPage, {
          initialMode: 'sign-in',
          returnTo: '/pocket',
          plan: { kind: 'in-app', target: '/pocket' },
          passkeyRegistration: false,
          children: null,
        })
      )
      await vi.dynamicImportSettled()
    })
    expect(reload).toHaveBeenCalledTimes(2)
    expect(host.querySelector('form')).toBeNull()

    // If a reload does not start (already reloading on /signin so
    // reloadFreshSignIn() returns false), the form is never hidden blank.
    const host2 = document.createElement('div')
    const root2 = createRoot(host2)
    try {
      await act(async () => {
        root2.render(
          createElement(SignInPage, {
            initialMode: 'sign-in',
            returnTo: '/pocket',
            plan: { kind: 'in-app', target: '/pocket' },
            passkeyRegistration: false,
            children: null,
          })
        )
        await vi.dynamicImportSettled()
      })
      expect(reload).toHaveBeenCalledTimes(2)
      expect(host2.querySelector('form')).not.toBeNull()
      expect(
        host2.querySelector('.qt-signin-page__live')?.getAttribute('data-state')
      ).not.toBe('leaving')
    } finally {
      act(() => root2.unmount())
    }
  } finally {
    h.gate.retired = false
    act(() => root.unmount())
    reload.mockRestore()
  }
})

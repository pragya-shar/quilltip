// @vitest-environment happy-dom
// The steps after a sign-in act for the user that sign-in signed in
// (components/signin/SignInForm.tsx): the form reads that user when its
// own sign-in finishes, so a sign-in another tab makes before the steps
// run never becomes theirs.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  phase: 'signed-out' as 'signed-out' | 'signed-in',
  account: 'reader-x' as string | null,
  runs: [] as unknown[][],
  /** The steps do not answer (a held key request). */
  hold: false,
}))

vi.mock('@/components/signin/signin.css', () => ({}))
vi.mock('@/lib/convex/useQueryState', () => ({
  useQueryState: () => ({ status: 'success', data: false }),
}))
vi.mock('@/hooks/auth/useAuthPhase', () => ({
  useAuthPhase: () => state.phase,
}))
vi.mock('@/hooks/auth/usePasskeySupported', () => ({
  usePasskeySupported: () => false,
}))
vi.mock('@/components/auth/useEarlySubmit', () => ({
  useEarlySubmit: () => ({}),
}))
vi.mock('@/lib/auth/afterSignIn', () => ({
  runAfterSignIn: async (...args: unknown[]) => {
    state.runs.push(args)
    if (state.hold) await new Promise(() => {})
    return []
  },
}))
vi.mock('@/hooks/auth/usePasswordAuth', () => ({
  usePasswordAuth: () => ({
    pending: false,
    submit: async () => ({ ok: true, account: state.account }),
  }),
}))
vi.mock('@/hooks/auth/usePasskeyAuth', () => ({
  usePasskeyAuth: () => ({ pending: false, state: 'ready', run: vi.fn() }),
}))

const { SignInForm } = await import('@/components/signin/SignInForm')
const { tokenKey } = await import('@/lib/payments/store')
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

/** A session token as Convex Auth stores it: `sub` is "user|session". */
const tokenFor = (user: string) =>
  `x.${btoa(JSON.stringify({ sub: `${user}|s1` }))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')}.y`

let root: Root
let host: HTMLDivElement
beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_CONVEX_URL', 'https://deployment.invalid')
  state.phase = 'signed-out'
  state.account = 'reader-x'
  state.runs = []
  state.hold = false
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  window.localStorage.clear()
  vi.unstubAllEnvs()
})

const draw = () =>
  act(() =>
    root.render(
      createElement(SignInForm, {
        initialMode: 'sign-in',
        onSignedIn: () => {},
      })
    )
  )

describe('the steps after a sign-in', () => {
  it("get the user this form's sign-in signed in, not one another tab signs in before they run", async () => {
    await draw()
    // This form's sign-in stores its reader's token, then answers.
    window.localStorage.setItem(tokenKey()!, tokenFor('reader-x'))
    const email = host.querySelector('input[name="email"]') as HTMLInputElement
    const password = host.querySelector(
      'input[name="password"]'
    ) as HTMLInputElement
    email.value = 'reader@example.com'
    password.value = 'Correct1horse'
    await act(async () => {
      host
        .querySelector('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    // Another tab signs someone else in before the backend confirms.
    window.localStorage.setItem(tokenKey()!, tokenFor('reader-y'))
    state.phase = 'signed-in'
    await draw()
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0))
    })
    expect(state.runs.map((args) => args[1])).toEqual([{ user: 'reader-x' }])
  })

  it('get no user when none could be read as the sign-in finished, never whoever is signed in later', async () => {
    state.account = null
    await draw()
    const email = host.querySelector('input[name="email"]') as HTMLInputElement
    const password = host.querySelector(
      'input[name="password"]'
    ) as HTMLInputElement
    email.value = 'reader@example.com'
    password.value = 'Correct1horse'
    // No token stored yet when this form's sign-in answers.
    await act(async () => {
      host
        .querySelector('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    window.localStorage.setItem(tokenKey()!, tokenFor('reader-y'))
    state.phase = 'signed-in'
    await draw()
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0))
    })
    expect(state.runs.map((args) => args[1])).toEqual([{ user: null }])
  })

  it('signed out in another tab while its steps are held: the form says so at once, not after its wait', async () => {
    state.hold = true
    await draw()
    window.localStorage.setItem(tokenKey()!, tokenFor('reader-x'))
    const email = host.querySelector('input[name="email"]') as HTMLInputElement
    const password = host.querySelector(
      'input[name="password"]'
    ) as HTMLInputElement
    email.value = 'reader@example.com'
    password.value = 'Correct1horse'
    await act(async () => {
      host
        .querySelector('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    state.phase = 'signed-in'
    await draw()
    // Another tab signs out: the token goes, and this tab hears of it.
    window.localStorage.removeItem(tokenKey()!)
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', { key: tokenKey()! }))
    })
    expect(host.textContent).toContain(
      'This browser was signed out in another tab, so you are not signed in here.'
    )
  })

  it('another account signed in from another tab while its steps are held: the form says so at once', async () => {
    state.hold = true
    await draw()
    window.localStorage.setItem(tokenKey()!, tokenFor('reader-x'))
    const email = host.querySelector('input[name="email"]') as HTMLInputElement
    const password = host.querySelector(
      'input[name="password"]'
    ) as HTMLInputElement
    email.value = 'reader@example.com'
    password.value = 'Correct1horse'
    await act(async () => {
      host
        .querySelector('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    state.phase = 'signed-in'
    await draw()
    window.localStorage.setItem(tokenKey()!, tokenFor('reader-y'))
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', { key: tokenKey()! }))
    })
    expect(host.textContent).toContain(
      'Another account was signed in on this browser in another tab, so this sign-in stopped here.'
    )
  })

  it('signed out in another tab before its watch began: the form says so as the watch starts', async () => {
    state.hold = true
    await draw()
    window.localStorage.setItem(tokenKey()!, tokenFor('reader-x'))
    const email = host.querySelector('input[name="email"]') as HTMLInputElement
    const password = host.querySelector(
      'input[name="password"]'
    ) as HTMLInputElement
    email.value = 'reader@example.com'
    password.value = 'Correct1horse'
    await act(async () => {
      host
        .querySelector('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      // The sign-in answers and the form notes its reader; before the
      // form's watch begins, another tab signs out (no event reaches it).
      await Promise.resolve()
      await Promise.resolve()
      window.localStorage.removeItem(tokenKey()!)
    })
    expect(host.textContent).toContain(
      'This browser was signed out in another tab, so you are not signed in here.'
    )
  })

  it("a refresh of the same reader's token, or another key changing, says nothing", async () => {
    state.hold = true
    await draw()
    window.localStorage.setItem(tokenKey()!, tokenFor('reader-x'))
    const email = host.querySelector('input[name="email"]') as HTMLInputElement
    const password = host.querySelector(
      'input[name="password"]'
    ) as HTMLInputElement
    email.value = 'reader@example.com'
    password.value = 'Correct1horse'
    await act(async () => {
      host
        .querySelector('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    state.phase = 'signed-in'
    await draw()
    window.localStorage.setItem(tokenKey()!, tokenFor('reader-x'))
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', { key: tokenKey()! }))
      window.dispatchEvent(new StorageEvent('storage', { key: 'qt:other' }))
    })
    expect(host.textContent).not.toMatch(/another tab/)
  })
})

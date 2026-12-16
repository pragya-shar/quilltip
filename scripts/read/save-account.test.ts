// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { PasskeyFailure, PasskeyResult } from '@/lib/passkey/ceremony'

// The receipt's way to an account: the passkey prompt from its own press,
// and, where no passkey can be made, the form it says it opens.
const passkey = vi.hoisted(() => ({
  supported: true,
  state: 'ready',
  run: vi.fn(),
  toast: vi.fn(),
}))
vi.mock('@/hooks/auth/usePasskeySupported', () => ({
  usePasskeySupported: () => passkey.supported,
}))
vi.mock('@/hooks/auth/usePasskeyAuth', () => ({
  usePasskeyAuth: (kind: string) => {
    expect(kind).toBe('register')
    return { run: passkey.run, pending: false, state: passkey.state }
  },
}))
vi.mock('@/system/toast', () => ({ showToast: passkey.toast }))

const { SaveAccount } = await import('@/components/read/SaveAccount')

let root: Root
let host: HTMLElement
const onForm = vi.fn()
beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  passkey.supported = true
  passkey.state = 'ready'
  passkey.run.mockReset()
  passkey.toast.mockReset()
  onForm.mockReset()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const draw = () =>
  act(() => root.render(createElement(SaveAccount, { onForm })))
const button = () => host.querySelector('button')!
const press = () => act(async () => button().click())
const status = () => host.querySelector('[role="status"]')!.textContent
/** What a press agrees to, as it is on screen. */
const terms = () =>
  host.querySelector('a[href="/terms"]')?.parentElement?.textContent
const answers = (result: PasskeyResult) =>
  passkey.run.mockReturnValue(Promise.resolve(result))

it('a press opens the prompt itself, and the page says the account is saved', async () => {
  answers({ ok: true, credentialId: 'p1' })
  draw()
  expect(button().textContent).toContain('Save with a passkey')
  await press()
  expect(passkey.run).toHaveBeenCalledTimes(1)
  expect(onForm).not.toHaveBeenCalled()
  expect(passkey.toast).toHaveBeenCalledWith({
    title: 'Your account is saved.',
    tone: 'done',
  })
})

it.each<[string, PasskeyFailure, RegExp]>([
  [
    'cancelled',
    { kind: 'cancelled' },
    /No account was made. Your tip was sent/,
  ],
  ['offline', { kind: 'offline' }, /You are offline/],
  [
    'a full network',
    { kind: 'refused', code: 'PASSKEY_NETWORK_FULL' },
    /No new account right now/,
  ],
  [
    'anything else',
    { kind: 'refused', code: 'PASSKEY_FAILED' },
    /did not work. Try again/,
  ],
])('%s: why, and the same press again', async (_name, failure, words) => {
  answers({ ok: false, failure })
  draw()
  await press()
  expect(status()).toMatch(words)
  expect(button().textContent).toMatch(words)
  // No longer than the line it replaces: the receipt keeps its size.
  expect(status()!.length).toBeLessThanOrEqual(
    'Makes your account. No email, no password.'.length
  )
  expect(button().textContent).toContain('Save with a passkey')
  // The same press makes an account: what it agrees to is still there.
  expect(terms()).toBe('By saving you agree to the Terms.')
  await press()
  expect(passkey.run).toHaveBeenCalledTimes(2)
})

it('an outcome nobody knows leads to the sign-in, never to a second passkey', async () => {
  answers({ ok: false, failure: { kind: 'unknown' }, credentialId: 'p1' })
  draw()
  await press()
  expect(status()).toContain('Not confirmed')
  expect(button().textContent).toContain('Sign in with your passkey')
  expect(status()!.length).toBeLessThanOrEqual(
    'Makes your account. No email, no password.'.length
  )
  // No account is made by that press: what it agreed to is unseen, in its
  // place.
  expect(
    host.querySelector('.qt-receipt__terms')!.hasAttribute('data-off')
  ).toBe(true)
  await press()
  expect(passkey.run).toHaveBeenCalledTimes(1)
  expect(onForm).toHaveBeenCalledExactlyOnceWith('sign-in')
})

it('a press before the challenge is here says so', async () => {
  passkey.state = 'loading'
  passkey.run.mockReturnValue(null)
  draw()
  await press()
  expect(status()).toBe('Getting ready. Press again in a moment.')
  expect(terms()).toBe('By saving you agree to the Terms.')
})

it.each([
  ['this browser', () => void (passkey.supported = false)],
  ['this page', () => void (passkey.state = 'unavailable')],
])('no passkey on %s: it names the form it opens', async (_name, set) => {
  set()
  draw()
  expect(button().textContent).toBe(
    'Save with an accountWith your email and a password.'
  )
  expect(host.querySelector('.qt-receipt__terms')).toBeNull()
  await press()
  expect(passkey.run).not.toHaveBeenCalled()
  expect(onForm).toHaveBeenCalledExactlyOnceWith('create')
})

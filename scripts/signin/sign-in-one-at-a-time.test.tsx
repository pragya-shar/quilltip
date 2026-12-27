// @vitest-environment happy-dom
// The sign-in form starts one sign-in at a time
// (components/signin/SignInForm.tsx with PasskeyChoice): while an email
// sign-in or create is on its way, the passkey and the mode switch do
// nothing; while a passkey sign-in is on its way, the email form and the
// mode switch do nothing. Otherwise one account could get what another
// sign-in was for.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EMAIL_MAX_LENGTH } from '@/convex/lib/email'
import { AUTH_MESSAGES } from '@/lib/auth/authErrors'
import { PASSKEY_HINT_MS, PASSKEY_LOOK } from '@/lib/passkey/promptWait'

const auth = vi.hoisted(() => ({
  phase: 'signed-out',
  mark: vi.fn(),
  after: vi.fn(async () => []),
  submits: [] as string[],
  release: null as null | ((ok: boolean) => void),
}))
const passkey = vi.hoisted(() => ({
  runs: 0,
  release: null as null | ((ok?: boolean, instant?: boolean) => void),
}))

vi.mock('@/components/signin/signin.css', () => ({}))
vi.mock('@/lib/convex/useQueryState', () => ({
  useQueryState: () => ({ status: 'success', data: false }),
}))
vi.mock('@/hooks/auth/useAuthPhase', () => ({
  useAuthPhase: () => auth.phase,
}))
vi.mock('@/hooks/auth/usePasskeySupported', () => ({
  usePasskeySupported: () => true,
}))
vi.mock('@/components/auth/useEarlySubmit', () => ({
  useEarlySubmit: () => ({}),
}))
vi.mock('@/lib/auth/afterSignIn', () => ({ runAfterSignIn: auth.after }))
vi.mock('@/lib/auth/intentStore', async (original) => ({
  ...(await original<typeof import('@/lib/auth/intentStore')>()),
  markIntentSignedIn: auth.mark,
}))
vi.mock('@/hooks/auth/usePasswordAuth', async () => {
  const { useState } = await import('react')
  return {
    usePasswordAuth: () => {
      const [pending, setPending] = useState(false)
      return {
        pending,
        submit: (mode: string) => {
          auth.submits.push(mode)
          setPending(true)
          return new Promise((resolve) => {
            auth.release = (ok) => {
              setPending(false)
              resolve(
                ok
                  ? { ok: true }
                  : {
                      ok: false,
                      failure: { code: 'invalid', field: null, message: 'x' },
                    }
              )
            }
          })
        },
      }
    },
  }
})
vi.mock('@/hooks/auth/usePasskeyAuth', async () => {
  const { useState } = await import('react')
  return {
    usePasskeyAuth: () => {
      const [pending, setPending] = useState(false)
      return {
        pending,
        state: 'ready',
        cancel: () => {
          passkey.release?.()
          return true
        },
        run: () => {
          passkey.runs += 1
          setPending(true)
          return new Promise((resolve) => {
            passkey.release = (ok = false, instant = false) => {
              setPending(false)
              resolve(
                ok
                  ? { ok: true }
                  : {
                      ok: false,
                      failure: { kind: 'cancelled' },
                      ...(instant ? { instant: true } : null),
                    }
              )
            }
          })
        },
      }
    },
  }
})

const { default: Sheet } = await import('@/components/signin/sheets/SignIn')
const { SignInForm } = await import('@/components/signin/SignInForm')
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLDivElement
beforeEach(() => {
  auth.mark.mockClear()
  auth.after.mockClear()
  auth.phase = 'signed-out'
  auth.submits = []
  auth.release = null
  passkey.runs = 0
  passkey.release = null
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const draw = (initialMode: 'sign-in' | 'create') =>
  act(() =>
    root.render(
      createElement(SignInForm, { initialMode, onSignedIn: () => {} })
    )
  )
const button = (name: string) =>
  [...host.querySelectorAll('button')].find(
    (b) =>
      b.textContent?.trim().startsWith(name) ||
      b.getAttribute('aria-label') === name
  ) as HTMLButtonElement | undefined
const submitButton = () =>
  host.querySelector('button[type="submit"]') as HTMLButtonElement
async function fillAndSend(address?: string) {
  const email = host.querySelector('input[name="email"]') as HTMLInputElement
  const password = host.querySelector(
    'input[name="password"]'
  ) as HTMLInputElement
  email.value = address ?? 'reader@example.com'
  password.value = 'Correct1horse'
  await act(async () => {
    host
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  })
}
const click = (el: HTMLElement | undefined) =>
  act(async () => {
    el!.click()
  })

describe('the create email limit', () => {
  const domain = '@example.test'
  const atLimit = 'a'.repeat(EMAIL_MAX_LENGTH - domain.length) + domain

  it('accepts the exact limit after trimming', async () => {
    draw('create')
    await fillAndSend(` ${atLimit} `)
    expect(auth.submits).toEqual(['create'])
  })

  it('shows the server’s length message before submitting an over-limit address', async () => {
    draw('create')
    await fillAndSend('a' + atLimit)
    expect(auth.submits).toEqual([])
    expect(host.textContent).toContain(AUTH_MESSAGES.emailTooLong)
    expect(document.activeElement).toBe(
      host.querySelector('input[name="email"]')
    )
  })

  it('matches the server’s plausibility limit if lowercasing expands the address', async () => {
    draw('create')
    await fillAndSend('İ' + atLimit.slice(1))
    expect(auth.submits).toEqual([])
    expect(host.textContent).toContain(AUTH_MESSAGES.invalidEmail)
  })

  it('uses the server plausibility rule for forbidden punctuation', async () => {
    draw('create')
    await fillAndSend('fixture,reader@example.test')
    expect(auth.submits).toEqual([])
    expect(host.textContent).toContain(AUTH_MESSAGES.invalidEmail)
  })

  it('submits an existing account address above the limit in sign-in mode', async () => {
    draw('sign-in')
    await fillAndSend('a' + atLimit)
    expect(auth.submits).toEqual(['sign-in'])
    expect(host.textContent).not.toContain(AUTH_MESSAGES.emailTooLong)
  })
})

describe('one sign-in at a time', () => {
  it('while an email sign-in waits, the passkey and the mode switch do nothing', async () => {
    draw('sign-in')
    await fillAndSend()
    expect(auth.submits).toEqual(['sign-in'])
    const key = button('Sign in with a passkey')
    expect(key?.getAttribute('aria-disabled')).toBe('true')
    await click(key)
    expect(passkey.runs).toBe(0)
    const other = button('Create an account')
    expect(other?.getAttribute('aria-disabled')).toBe('true')
    await click(other)
    expect(submitButton().textContent).toContain('Sign in')
    await act(async () => auth.release!(false))
    await click(button('Sign in with a passkey'))
    expect(passkey.runs).toBe(1)
  })

  it('while a create waits, the mode switch does nothing', async () => {
    draw('create')
    await fillAndSend()
    expect(auth.submits).toEqual(['create'])
    await click(button('I have an account'))
    expect(submitButton().textContent).toContain('Create account')
    expect(button('Sign in with a passkey')).toBeUndefined()
  })

  it('while a passkey sign-in waits, the email form and the mode switch do nothing', async () => {
    draw('sign-in')
    await click(button('Sign in with a passkey'))
    expect(passkey.runs).toBe(1)
    expect(submitButton().getAttribute('aria-disabled')).toBe('true')
    await fillAndSend()
    expect(auth.submits).toEqual([])
    const other = button('Create an account')
    expect(other?.getAttribute('aria-disabled')).toBe('true')
    await click(other)
    expect(submitButton().textContent).toContain('Sign in')
    // Once it ends, the email form works again.
    await act(async () => passkey.release!())
    await fillAndSend()
    expect(auth.submits).toEqual(['sign-in'])
  })
})

describe('a passkey prompt nobody answers', () => {
  it('says where to look after a few seconds, and Cancel gives the form back', async () => {
    vi.useFakeTimers()
    try {
      draw('sign-in')
      await act(async () => button('Sign in with a passkey')!.click())
      expect(host.textContent).not.toContain(PASSKEY_LOOK)
      await act(async () => vi.advanceTimersByTime(PASSKEY_HINT_MS))
      expect(host.querySelector('[role="status"]')?.textContent).toContain(
        PASSKEY_LOOK
      )
      await act(async () => button('Cancel')!.click())
      expect(host.textContent).not.toContain(PASSKEY_LOOK)
      expect(button('Cancel')).toBeUndefined()
      await act(async () => button('Sign in with a passkey')!.click())
      expect(passkey.runs).toBe(2)
    } finally {
      vi.useRealTimers()
    }
  })
})

it.each(['sign-in', 'create'] as const)(
  'announces a slow %s once per threshold without another submission',
  async (mode) => {
    vi.useFakeTimers()
    try {
      draw(mode)
      await fillAndSend()
      const status = () =>
        host.querySelector('[role=status][aria-live=polite]')?.textContent
      const advance = async (ms: number) => {
        await act(async () => {
          vi.advanceTimersByTime(ms)
        })
      }
      const initial =
        mode === 'create' ? 'Creating your account…' : 'Signing in…'
      expect(status()).toBe(initial)
      await advance(3999)
      expect(status()).toBe(initial)
      await advance(1)
      const slow =
        'This is taking a little longer. You don’t need to press again.'
      expect(status()).toBe(slow)
      await fillAndSend()
      await advance(20999)
      expect(status()).toBe(slow)
      await advance(1)
      expect(status()).toBe(
        'Still waiting for Quilltip. You can keep this page open, or check your connection.'
      )
      await advance(30000)
      expect(auth.submits).toEqual([mode])
      const field = host.querySelector<HTMLInputElement>(
        'input[name=password]'
      )!
      await act(async () => auth.release!(true))
      expect(host.textContent).toContain('Checking your sign-in…')
      await advance(14999)
      expect(host.textContent).toContain('Checking your sign-in…')
      await advance(1)
      expect(field.value).toBe('')
      expect(host.textContent).toContain('Reload and check')
      expect(host.querySelector('form')).toBeNull()
      expect(auth.submits).toEqual([mode])
    } finally {
      vi.useRealTimers()
    }
  }
)

it.each(['dismiss', 'change', 'refusal'])(
  'stops waiting on %s and ignores stale progress',
  async (reason) => {
    vi.useFakeTimers()
    try {
      draw('sign-in')
      await fillAndSend()
      const originalField = host.querySelector<HTMLInputElement>(
        'input[name=password]'
      )!
      expect(originalField.value).not.toBe('')
      if (reason === 'dismiss') act(() => root.render(null))
      if (reason === 'change')
        act(() => {
          window.dispatchEvent(new StorageEvent('storage', { key: null }))
        })
      await act(async () => auth.release!(reason !== 'refusal'))
      await act(async () => {
        vi.advanceTimersByTime(26000)
      })
      expect(host.textContent).not.toMatch(
        /Still waiting|Checking your sign-in|Reload and check/
      )
      if (reason === 'change') {
        expect(host.textContent).toContain('Your session changed')
        expect(originalField.value).toBe('')
      }
      if (reason === 'refusal')
        expect(host.querySelector('form')).not.toBeNull()
      expect(auth.submits).toEqual(['sign-in'])
    } finally {
      vi.useRealTimers()
    }
  }
)

it('returns once after a slow answer and backend confirmation', async () => {
  vi.useFakeTimers()
  const back = vi.fn()
  const render = () =>
    root.render(createElement(SignInForm, { onSignedIn: back }))
  try {
    act(render)
    await fillAndSend()
    await act(async () => {
      vi.advanceTimersByTime(25001)
    })
    await act(async () => auth.release!(true))
    expect(back).not.toHaveBeenCalled()
    auth.phase = 'signed-in'
    await act(async () => render())
    await act(async () => {
      vi.advanceTimersByTime(30000)
      render()
    })
    expect(back).toHaveBeenCalledTimes(1)
    expect(host.textContent).not.toContain('Reload and check')
  } finally {
    vi.useRealTimers()
  }
})

it('a late success while the sheet is closing cannot mark or run another account’s intent', async () => {
  const close = vi.fn()
  const props = { mode: 'create' as const }
  const show = (open: boolean) =>
    root.render(createElement(Sheet, { open, close, props }))
  act(() => show(true))
  await fillAndSend()
  act(() => show(false))
  // The shell keeps the body mounted during the exit animation.
  expect(host.querySelector('form')).not.toBeNull()
  auth.phase = 'signed-in'
  await act(async () => auth.release!(true))
  expect(auth.mark).not.toHaveBeenCalled()
  expect(auth.after).not.toHaveBeenCalled()
  expect(close).not.toHaveBeenCalled()
})

it.each([true, false])(
  'a passkey success marks the intent only while the sheet is open (open %s)',
  async (open) => {
    const close = vi.fn()
    const props = { mode: 'sign-in' as const }
    const show = (visible: boolean) =>
      root.render(createElement(Sheet, { open: visible, close, props }))
    act(() => show(true))
    await click(button('Sign in with a passkey'))
    expect(passkey.runs).toBe(1)
    act(() => show(open))
    expect(host.querySelector('form')).not.toBeNull()
    auth.phase = 'signed-in'
    await act(async () => passkey.release!(true))
    expect(auth.mark).toHaveBeenCalledTimes(open ? 1 : 0)
    expect(auth.after).toHaveBeenCalledTimes(open ? 1 : 0)
    expect(close).toHaveBeenCalledTimes(open ? 1 : 0)
  }
)

it('this tab’s own successful storage write does not show the other-tab warning', async () => {
  vi.stubEnv('NEXT_PUBLIC_CONVEX_URL', 'https://fixture.test')
  const key = '__convexAuthJWT_httpsfixturetest'
  const close = vi.fn()
  const show = () =>
    root.render(
      createElement(Sheet, { open: true, close, props: { mode: 'sign-in' } })
    )
  try {
    act(show)
    await fillAndSend()
    // The SDK writes in this window. Only sibling windows receive the
    // browser storage event. Dispatching a token event here models a peer.
    localStorage.setItem(key, 'inert-own-write')
    await act(async () => auth.release!(true))
    expect(host.textContent).not.toContain('Your session changed')
    expect(host.textContent).toContain('Checking your sign-in…')
    auth.phase = 'signed-in'
    await act(async () => show())
    expect(auth.mark).toHaveBeenCalledTimes(1)
    expect(close).toHaveBeenCalledTimes(1)
  } finally {
    localStorage.removeItem(key)
    vi.unstubAllEnvs()
  }
})

describe('instant passkey refusal line clears on email submit', () => {
  const UNUSED_LINE =
    'No passkey was used, so you are not signed in. Tap to try again, or use your email.'

  async function triggerInstantRefusal() {
    draw('sign-in')
    await click(button('Sign in with a passkey'))
    await act(async () => passkey.release!(false, true))
    expect(host.querySelector('#signin-passkey-note')?.textContent).toBe(
      UNUSED_LINE
    )
  }

  it('stays during typing/focus, then clears on submit and leaves only the wrong-password notice', async () => {
    await triggerInstantRefusal()

    // Focus and typing must not clear the line (otherwise the fields below jump
    // up under the reader's finger).
    const email = host.querySelector('input[name="email"]') as HTMLInputElement
    const password = host.querySelector(
      'input[name="password"]'
    ) as HTMLInputElement
    await act(async () => {
      email.focus()
      email.value = 'reader@example.com'
      email.dispatchEvent(new Event('input', { bubbles: true }))
      password.focus()
      password.value = 'Wrong1password'
      password.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(host.querySelector('#signin-passkey-note')?.textContent).toBe(
      UNUSED_LINE
    )

    // Submitting clears the line right away while "Signing in…" runs.
    await act(async () => {
      host
        .querySelector('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(host.textContent).toContain('Signing in…')
    expect(host.querySelector('#signin-passkey-note')).toBeNull()

    // After the wrong-password failure returns, only the form's notice is shown.
    await act(async () => auth.release!(false))
    expect(host.querySelector('.qt-signin__notice')?.textContent).toContain('x')
    expect(host.querySelector('#signin-passkey-note')).toBeNull()
  })

  it('clears while "Signing in…" runs for a right password', async () => {
    await triggerInstantRefusal()

    await fillAndSend()
    expect(host.textContent).toContain('Signing in…')
    expect(host.querySelector('#signin-passkey-note')).toBeNull()

    await act(async () => auth.release!(true))
    expect(host.querySelector('#signin-passkey-note')).toBeNull()
  })

  it('clears when an email submit fails client validation, without hiding a later refusal', async () => {
    await triggerInstantRefusal()

    // Submit empty fields: blocked stays false, field errors appear, and the
    // passkey line clears so two messages never stand together.
    await act(async () => {
      host
        .querySelector('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(auth.submits).toEqual([])
    expect(host.textContent).toContain('Enter your email.')
    expect(host.querySelector('#signin-passkey-note')).toBeNull()

    // A later instant passkey refusal still shows its line.
    await click(button('Sign in with a passkey'))
    await act(async () => passkey.release!(false, true))
    expect(host.querySelector('#signin-passkey-note')?.textContent).toBe(
      UNUSED_LINE
    )
  })
})

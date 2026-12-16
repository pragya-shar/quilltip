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
  submits: [] as string[],
  release: null as null | ((ok: boolean) => void),
}))
const passkey = vi.hoisted(() => ({
  runs: 0,
  release: null as null | (() => void),
}))

vi.mock('@/components/signin/signin.css', () => ({}))
vi.mock('@/lib/convex/useQueryState', () => ({
  useQueryState: () => ({ status: 'success', data: false }),
}))
vi.mock('@/hooks/auth/useAuthPhase', () => ({
  useAuthPhase: () => 'signed-out',
}))
vi.mock('@/hooks/auth/usePasskeySupported', () => ({
  usePasskeySupported: () => true,
}))
vi.mock('@/components/auth/useEarlySubmit', () => ({
  useEarlySubmit: () => ({}),
}))
vi.mock('@/lib/auth/afterSignIn', () => ({ runAfterSignIn: async () => [] }))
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
            passkey.release = () => {
              setPending(false)
              resolve({ ok: false, failure: { kind: 'cancelled' } })
            }
          })
        },
      }
    },
  }
})

const { SignInForm } = await import('@/components/signin/SignInForm')
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLDivElement
beforeEach(() => {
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

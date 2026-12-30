// @vitest-environment happy-dom
// The session around a password reset (hooks/auth/usePasswordReset.ts):
// asking for a code leaves the session as it is; a valid code signs this
// browser in, and the reset signs out again, waiting no longer than any
// sign-out, so the journey ends with signing in with the new password; a
// reset that retires a page holding another account signs out all the
// same; a refused code signs nothing out.
import {
  act,
  createElement,
  StrictMode,
  useEffect,
  useLayoutEffect,
} from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  steps: [] as string[],
  fail: null as unknown,
  delay: null as Promise<void> | null,
  moved: false,
  signOutAnswers: true,
}))

vi.mock('@/components/signin/signin.css', () => ({}))
vi.mock('convex/react', () => ({
  useConvex: () => ({ url: 'https://local.convex.cloud' }),
}))

// The entry as it is, except that a page holding another account is
// retired by the reset's sign-in (scripts/auth/account-gate.test.ts).
vi.mock('@/shell/signOut/session', async () => {
  const move = await import('@/lib/auth/accountMove')
  const turn = await import('@/lib/auth/pressTurn')
  const thisDevice = await import('@/shell/signOut/thisDevice')
  return {
    enter: async (...args: Parameters<typeof move.enter>) => {
      const result = await move.enter(...args)
      if (h.moved) throw new move.AccountMoved()
      return result
    },
    signedOut: () => {
      h.steps.push('signedOut')
    },
    takeResetSession: move.takeResetSession,
    recordSignOutTurn: turn.recordSignOutTurn,
    endDroppedSession: turn.endDroppedSession,
    eraseUnderRefreshLock: thisDevice.eraseUnderRefreshLock,
  }
})

vi.mock('@convex-dev/auth/react', () => ({
  useAuthActions: () => ({
    signIn: async (_provider: string, params: { flow: string }) => {
      h.steps.push(`signIn ${params.flow}`)
      if (h.delay) await h.delay
      if (h.fail) throw h.fail
      return { signingIn: params.flow === 'reset-verification' }
    },
    signOut: async () => {
      h.steps.push('signOut')
      if (!h.signOutAnswers) await new Promise(() => {})
    },
  }),
}))

const { usePasswordReset } = await import('@/hooks/auth/usePasswordReset')
const { SIGN_OUT_SERVER_LIMIT_MS } = await import('@/shell/signOut/thisDevice')
const { ResetPassword } = await import('@/components/signin/ResetPassword')
const { resetVerifyErrorCopy } = await import('@/lib/auth/passwordReset')

let reset: ReturnType<typeof usePasswordReset>
function Screen() {
  reset = usePasswordReset()
  return null
}

let root: Root
beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  Object.assign(h, {
    steps: [],
    fail: null,
    moved: false,
    signOutAnswers: true,
  })
  root = createRoot(document.createElement('div'))
  act(() => root.render(createElement(Screen)))
})

afterEach(() => {
  act(() => root.unmount())
})

const details = {
  email: 'reader@example.test',
  code: '12345678',
  password: 'a new password 1',
}

describe('a password reset', () => {
  it('keeps a fill after the link is read but before the code form commits', () => {
    const container = document.createElement('div')
    const formRoot = createRoot(container)
    const previous = location.href
    function LateFill() {
      // Parent effects run after the child's fragment read, before React
      // commits the queued step change. Autofill need not fire an input event.
      useEffect(() => {
        expect(location.hash).toBe('')
        expect(container.querySelector('#reset-code')).toBeNull()
        container.querySelector<HTMLInputElement>('#reset-email')!.value =
          details.email
      }, [])
      return createElement(ResetPassword)
    }
    try {
      history.replaceState(null, '', '/signin/reset#code=12345678')
      act(() => formRoot.render(createElement(LateFill)))
      expect(container.querySelector('#reset-code')).not.toBeNull()
      expect(
        container.querySelector<HTMLInputElement>('#reset-email')?.value ===
          details.email
      ).toBe(true)
    } finally {
      act(() => formRoot.unmount())
      history.replaceState(null, '', previous)
    }
  })

  it('keeps the email already filled when a reset link opens the code step', () => {
    const container = document.createElement('div')
    const formRoot = createRoot(container)
    const previous = location.href
    function EarlyFill() {
      useLayoutEffect(() => {
        container.querySelector<HTMLInputElement>('#reset-email')!.value =
          details.email
      }, [])
      return createElement(ResetPassword)
    }
    try {
      history.replaceState(null, '', '/signin/reset#code=12345678')
      act(() =>
        formRoot.render(
          createElement(StrictMode, null, createElement(EarlyFill))
        )
      )
      expect(
        container.querySelector<HTMLInputElement>('#reset-code')?.value
      ).toBe(details.code)
      expect(location.hash).toBe('')
      expect(
        container.querySelector<HTMLInputElement>('#reset-email')?.value
      ).toBe(details.email)
    } finally {
      act(() => formRoot.unmount())
      history.replaceState(null, '', previous)
    }
  })

  it.each([false, true])(
    'shows the same code step, including a legacy request limit (%s)',
    async (limited) => {
      const container = document.createElement('div')
      const formRoot = createRoot(container)
      try {
        if (limited)
          h.fail = Object.assign(new Error('limited'), {
            data: 'PASSWORD_RESET_RATE_LIMITED',
          })
        act(() => formRoot.render(createElement(ResetPassword)))
        container.querySelector('input')!.value = details.email
        await act(async () => {
          container
            .querySelector('form')!
            .dispatchEvent(
              new Event('submit', { bubbles: true, cancelable: true })
            )
          await vi.dynamicImportSettled()
        })
        expect(container.textContent).toContain(
          'If this email has an account and we can send a code, check your inbox. Delivery may take a few minutes.'
        )
        expect(container.textContent).not.toMatch(
          /too many reset requests|wait an hour/i
        )
        act(() => container.querySelector('button')!.click())
        expect(container.querySelector('#reset-code')).toBeTruthy()
      } finally {
        act(() => formRoot.unmount())
      }
    }
  )

  it('asking for a code signs nothing out', async () => {
    expect(await reset.requestCode(details.email)).toBe('sent')
    expect(h.steps).toEqual(['signIn reset'])
  })

  it('a valid code: signed in by the reset, then signed out and retired', async () => {
    expect(await reset.setNewPassword(details)).toBe('done')
    expect(h.steps).toEqual([
      'signIn reset-verification',
      'signOut',
      'signedOut',
    ])
  })

  it('a valid code on a page that held another account: retired, and signed out all the same', async () => {
    h.moved = true
    expect(await reset.setNewPassword(details)).toBe('done')
    expect(h.steps).toEqual([
      'signIn reset-verification',
      'signOut',
      'signedOut',
    ])
  })

  it('a sign-out the server does not answer: done after the sign-out limit', async () => {
    vi.useFakeTimers()
    try {
      h.signOutAnswers = false
      let outcome: unknown = null
      void reset.setNewPassword(details).then((done) => (outcome = done))
      await vi.advanceTimersByTimeAsync(SIGN_OUT_SERVER_LIMIT_MS - 1)
      expect(outcome).toBeNull()
      await vi.advanceTimersByTimeAsync(1)
      expect(outcome).toBe('done')
    } finally {
      vi.useRealTimers()
    }
  })

  it('a refused code: no sign-out', async () => {
    h.fail = Object.assign(new Error('refused'), {
      data: 'PASSWORD_RESET_INVALID_CODE',
    })
    expect(await reset.setNewPassword(details)).toMatchObject({
      field: 'code',
    })
    expect(h.steps).toEqual(['signIn reset-verification'])
  })

  it('a refused code while the browser says it is offline: the code decides', async () => {
    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      get: () => false,
    })
    try {
      expect(navigator.onLine).toBe(false)
      h.fail = Object.assign(new TypeError('refused'), {
        data: 'PASSWORD_RESET_INVALID_CODE',
      })
      expect(await reset.setNewPassword(details)).toEqual({
        field: 'code',
        message: resetVerifyErrorCopy('PASSWORD_RESET_INVALID_CODE'),
      })
      h.fail = Object.assign(new Error('refused'), {
        data: 'PASSWORD_RESET_RATE_LIMITED',
      })
      expect(await reset.requestCode(details.email)).toBe('sent')
      // With no code, the connection sentence stays.
      h.fail = new Error('x')
      expect(await reset.requestCode(details.email)).toEqual({
        field: null,
        message:
          'We couldn’t confirm whether a code was sent. Check your email before you ask for another.',
      })
    } finally {
      // The page's own answer again (Navigator's).
      delete (navigator as { onLine?: boolean }).onLine
    }
  })
})

it('a slow password save announces the wait and a lost answer never replays the code', async () => {
  const container = document.createElement('div')
  const formRoot = createRoot(container)
  const previous = location.href
  let finish!: () => void
  h.delay = new Promise<void>((resolve) => {
    finish = resolve
  })
  h.fail = new Error('connection lost')
  vi.useFakeTimers()
  try {
    history.replaceState(null, '', '/signin/reset#code=12345678')
    act(() =>
      formRoot.render(createElement(ResetPassword, { returnTo: '/pocket' }))
    )
    container.querySelector<HTMLInputElement>('#reset-email')!.value =
      details.email
    const password =
      container.querySelector<HTMLInputElement>('#reset-password')!
    password.value = details.password
    const code = container.querySelector<HTMLInputElement>('#reset-code')!
    await act(async () => {
      container
        .querySelector('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      await vi.dynamicImportSettled()
    })
    expect(container.textContent).toContain('Saving your password…')
    await act(async () => {
      vi.advanceTimersByTime(4000)
    })
    expect(container.textContent).toContain('You don’t need to press again.')
    await act(async () => {
      vi.advanceTimersByTime(21000)
    })
    expect(container.textContent).toContain('Still waiting for Quilltip.')
    await act(async () => finish())
    expect(container.textContent).toContain(
      'couldn’t confirm whether your password changed'
    )
    expect(code.value).toBe('')
    expect(password.value).toBe('')
    expect(container.querySelector('form')).toBeNull()
    expect(h.steps).toEqual(['signIn reset-verification'])
  } finally {
    h.delay = null
    vi.useRealTimers()
    act(() => formRoot.unmount())
    history.replaceState(null, '', previous)
  }
})

it('a lost code request never says that no mail went out', async () => {
  h.fail = new Error('connection lost')
  expect(await reset.requestCode(details.email)).toEqual({
    field: null,
    message:
      'We couldn’t confirm whether a code was sent. Check your email before you ask for another.',
  })
  expect(h.steps).toEqual(['signIn reset'])
})

it('a refused code ends saving and both progress timers while the form stays open', async () => {
  const container = document.createElement('div')
  const formRoot = createRoot(container)
  const previous = location.href
  let finish!: () => void
  h.delay = new Promise<void>((resolve) => {
    finish = resolve
  })
  h.fail = { data: 'PASSWORD_RESET_INVALID_CODE' }
  vi.useFakeTimers()
  try {
    history.replaceState(null, '', '/signin/reset#code=12345678')
    act(() => formRoot.render(createElement(ResetPassword)))
    container.querySelector<HTMLInputElement>('#reset-email')!.value =
      details.email
    container.querySelector<HTMLInputElement>('#reset-password')!.value =
      details.password
    await act(async () => {
      container
        .querySelector('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      await vi.dynamicImportSettled()
    })
    expect(container.textContent).toContain('Saving your password…')
    expect(
      container.querySelector<HTMLButtonElement>(
        'button.qt-signin__text-button'
      )?.disabled
    ).toBe(true)
    await act(async () => finish())
    expect(container.textContent).toContain(
      resetVerifyErrorCopy('PASSWORD_RESET_INVALID_CODE')
    )
    expect(container.querySelector('form')).not.toBeNull()
    expect(container.textContent).not.toContain('Saving your password…')
    await act(async () => {
      vi.advanceTimersByTime(25001)
    })
    expect(container.textContent).not.toMatch(
      /Still waiting|taking a little longer/
    )
    expect(h.steps).toEqual(['signIn reset-verification'])
  } finally {
    h.delay = null
    vi.useRealTimers()
    act(() => formRoot.unmount())
    history.replaceState(null, '', previous)
  }
})

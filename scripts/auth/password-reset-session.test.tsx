// @vitest-environment happy-dom
// A password reset asked for with a session held here
// (hooks/auth/usePasswordReset.ts): the code is sent after the sign-out
// first, and the reset screen says this browser is signed out; a switch
// that stopped says what is still true; a failure after the sign-out says
// the person is signed out here.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  held: false,
  calls: [] as Record<string, unknown>[],
  fail: null as unknown,
}))

vi.mock('@convex-dev/auth/react', () => ({
  useAuthActions: () => ({ signIn: async () => {}, signOut: async () => {} }),
}))
vi.mock('@/hooks/auth/useSignInAfterSignOut', () => {
  const signIn = Object.assign(
    async (_provider: string, params: Record<string, unknown>) => {
      h.calls.push(params)
      if (h.fail) throw h.fail
      return { signingIn: false }
    },
    { held: () => h.held }
  )
  return { useSignInAfterSignOut: () => signIn }
})

const { usePasswordReset } = await import('@/hooks/auth/usePasswordReset')
const { NOW_SIGNED_OUT, SWITCH_STOPPED } = await import('@/lib/auth/authErrors')
const { SignOutUnfinished } = await import('@/lib/auth/signOutFirst')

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
  Object.assign(h, { held: false, calls: [], fail: null })
  root = createRoot(document.createElement('div'))
  act(() => root.render(createElement(Screen)))
})
afterEach(() => act(() => root.unmount()))

const ask = () => act(() => reset.requestCode(' r@example.test '))

describe('asking for a reset code', () => {
  it('with no session here: sent', async () => {
    expect(await ask()).toBe('sent')
    expect(h.calls).toEqual([{ email: 'r@example.test', flow: 'reset' }])
  })

  it('with a session here: sent after the sign-out, and the screen is told', async () => {
    h.held = true
    expect(await ask()).toBe('sent-signed-out')
  })

  it('a sign-out that did not end: the copy says what is still true', async () => {
    h.held = true
    h.fail = new SignOutUnfinished(true)
    expect(await ask()).toEqual({
      field: null,
      message: SWITCH_STOPPED.signedIn,
    })
    h.fail = new SignOutUnfinished(false)
    expect(await ask()).toEqual({
      field: null,
      message: SWITCH_STOPPED.signedOut,
    })
  })

  it('a failure after the sign-out: the copy adds that this browser is signed out', async () => {
    h.held = true
    h.fail = Object.assign(new Error('refused'), { signedOutFirst: true })
    const said = await ask()
    expect((said as { message: string }).message.endsWith(NOW_SIGNED_OUT)).toBe(
      true
    )
  })
})

describe('setting the new password', () => {
  it('a wrong code after the sign-out: the field error adds that this browser is signed out', async () => {
    h.fail = Object.assign(new Error('bad code'), {
      data: 'PASSWORD_RESET_INVALID_CODE',
      signedOutFirst: true,
    })
    const said = await act(() =>
      reset.setNewPassword({
        email: 'r@example.test',
        code: '00000000',
        password: 'a long new password',
      })
    )
    expect(said).toMatchObject({ field: 'code' })
    expect((said as { message: string }).message.endsWith(NOW_SIGNED_OUT)).toBe(
      true
    )
  })
})

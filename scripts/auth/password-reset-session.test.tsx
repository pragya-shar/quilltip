// @vitest-environment happy-dom
// The session around a password reset (hooks/auth/usePasswordReset.ts):
// asking for a code leaves the session as it is; a valid code signs this
// browser in, and the reset signs out again, so the journey ends with
// signing in with the new password; a refused code signs nothing out.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  steps: [] as string[],
  fail: null as unknown,
}))

vi.mock('@convex-dev/auth/react', () => ({
  useAuthActions: () => ({
    signIn: async (_provider: string, params: { flow: string }) => {
      h.steps.push(`signIn ${params.flow}`)
      if (h.fail) throw h.fail
      return { signingIn: params.flow === 'reset-verification' }
    },
    signOut: async () => {
      h.steps.push('signOut')
    },
  }),
}))

const { usePasswordReset } = await import('@/hooks/auth/usePasswordReset')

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
  Object.assign(h, { steps: [], fail: null })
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
  it('asking for a code signs nothing out', async () => {
    expect(await reset.requestCode(details.email)).toBe('sent')
    expect(h.steps).toEqual(['signIn reset'])
  })

  it('a valid code: signed in by the reset, then signed out again', async () => {
    expect(await reset.setNewPassword(details)).toBe('done')
    expect(h.steps).toEqual(['signIn reset-verification', 'signOut'])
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
})

// @vitest-environment happy-dom
// The first tip's sign-in on a page load that may already have held an
// account (components/newcomer/live/LiveBridge.tsx): a sign-in that ends as
// another account fails, so the flow starts no tip on this page, which is
// retired and loads again as that account.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  stored: null as string | null,
  joined: null as null | {
    signIn: (provider: 'passkey', params: Record<string, string>) => unknown
  },
}))

vi.mock('@/components/newcomer/live/storedToken', () => ({
  sessionToken: () => h.stored,
}))
vi.mock('@/components/newcomer/live/services', () => ({
  joinLiveServices: (deps: typeof h.joined) => (h.joined = deps),
}))
vi.mock('@convex-dev/auth/react', () => ({
  useAuthActions: () => ({
    signIn: async (_provider: string, params: Record<string, string>) => {
      h.stored = token(params.sub!)
      return { signingIn: true }
    },
  }),
  useAuthToken: () => null,
}))
vi.mock('convex/react', () => ({ useConvex: () => ({ bound: 'x' }) }))

const { default: LiveBridge, signInHere } =
  await import('@/components/newcomer/live/LiveBridge')
const { NewcomerError } = await import('@/components/newcomer/services')

function token(sub: string) {
  return `h.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.s`
}

beforeEach(() => {
  h.stored = null
})

const signedIn =
  (sub: string | null, signingIn = true) =>
  async () => {
    h.stored = sub && token(sub)
    return { signingIn }
  }

describe('the first tip’s sign-in', () => {
  it('on a page load that held no account: as it answered', async () => {
    await expect(signInHere({}, signedIn('y|s1'))).resolves.toEqual({
      signingIn: true,
    })
  })

  it('as the account the page load holds: as it answered', async () => {
    await expect(signInHere({ bound: 'x' }, signedIn('x|s2'))).resolves.toEqual(
      { signingIn: true }
    )
  })

  it('as another account: fails, so no tip starts here', async () => {
    const failed = signInHere({ bound: 'x' }, signedIn('y|s1'))
    await expect(failed).rejects.toBeInstanceOf(NewcomerError)
    await expect(failed).rejects.toMatchObject({ kind: 'failed' })
  })

  it('with a token whose account does not read: fails', async () => {
    const failed = signInHere({ bound: 'x' }, async () => {
      h.stored = 'not a token'
      return { signingIn: true }
    })
    await expect(failed).rejects.toBeInstanceOf(NewcomerError)
  })

  it('a passkey made here (a new account): its sign-in goes on', async () => {
    await expect(
      signInHere({ bound: 'x' }, signedIn('y|s1'), true)
    ).resolves.toEqual({ signingIn: true })
  })

  it('a step that signs nothing in yet (the passkey challenge): as it answered', async () => {
    await expect(
      signInHere({ bound: 'x' }, signedIn(null, false))
    ).resolves.toEqual({ signingIn: false })
  })
})

describe('the sign-in the bridge hands the live services', () => {
  it('is checked: another account fails, a passkey made here goes on', async () => {
    ;(
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true
    const root = createRoot(document.createElement('div'))
    await act(async () => root.render(createElement(LiveBridge)))
    const signIn = h.joined!.signIn
    await expect(
      signIn('passkey', { flow: 'signIn', sub: 'y|s1' }) as Promise<unknown>
    ).rejects.toBeInstanceOf(NewcomerError)
    await expect(
      signIn('passkey', { flow: 'register', sub: 'y|s2' }) as Promise<unknown>
    ).resolves.toEqual({ signingIn: true })
    await act(async () => root.unmount())
  })
})

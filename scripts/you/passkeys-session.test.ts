// @vitest-environment happy-dom
// The passkeys sheet of a session that cannot change the passkeys
// (components/you/passkeys/PasskeysBody.tsx): what it says, and the way out
// of that session and back, with the reads and the sign-out stood in.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { ProfileView } from '../../hooks/profile/useProfile'
import type { QueryState } from '../../lib/convex/useQueryState'
import type { MyPasskeys } from '../../lib/passkey/backupAnswers'
import type { SignOutOutcome } from '../../shell/signOut/session'

const at = vi.hoisted(() => ({
  mine: { status: 'pending' } as unknown,
  profile: { status: 'loading' } as unknown,
  supported: true,
  signOut: vi.fn(async () => {}),
}))
vi.mock('convex/react', () => ({ useConvex: () => ({}) }))
vi.mock('@convex-dev/auth/react', () => ({
  useAuthActions: () => ({ signOut: at.signOut }),
}))
vi.mock('@/lib/convex/useQueryState', () => ({ useQueryState: () => at.mine }))
vi.mock('@/hooks/profile/useProfile', () => ({ useProfile: () => at.profile }))
vi.mock('@/lib/passkey/support', async (whole) => ({
  ...(await whole<object>()),
  passkeysSupported: () => at.supported,
}))

const { LivePasskeys } =
  await import('../../components/you/passkeys/LivePasskeys')
const { setSignOutFlowLoader } =
  await import('../../shell/signOut/loadSignOutFlow')
const { UNVERIFIED_SIGN_OUT } = await import('../../shell/signOut/thisDevice')
const { SIGN_IN_PATH } = await import('../../shell/navigation')
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const FIRST: MyPasskeys = {
  addEnabled: true,
  passkeys: [{ id: 'a', here: true, tested: true, addedAt: 0 }],
  now: null,
}
const profile = (passkeys: boolean) =>
  ({
    status: 'ready',
    passkeys: passkeys ? { addEnabled: true, state: 'one' } : null,
  }) as unknown as ProfileView
const read = (data: MyPasskeys | null): QueryState<MyPasskeys | null> => ({
  status: 'success',
  data,
})

let root: Root
let host: HTMLDivElement
beforeEach(() => {
  at.mine = read(null)
  at.profile = profile(true)
  at.supported = true
  at.signOut.mockReset()
  at.signOut.mockImplementation(async () => {})
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  setSignOutFlowLoader(() => import('../../shell/signOut/signOutFlow'))
  vi.restoreAllMocks()
})

const draw = () => act(() => root.render(createElement(LivePasskeys)))
const buttons = () =>
  [...host.querySelectorAll('button')].map((b) => b.textContent)
const press = (name: string) =>
  act(async () => {
    ;[...host.querySelectorAll('button')]
      .find((b) => b.textContent === name)!
      .click()
    await new Promise((r) => setTimeout(r, 20))
  })

const WITHOUT = 'You are signed in without a passkey.'
const OUT_AND_IN =
  'To see or change your passkeys, sign out. Then sign in with a passkey you still have, here or on another device.'
const NO_PASSKEYS_HERE =
  'This browser cannot use passkeys. Open Quilltip in Safari or Chrome.'
const UNREAD = 'Your passkeys could not be read.'

describe('a session made with an email and a password', () => {
  test('is told how to get to its passkeys, with the way out of it', () => {
    draw()
    expect(host.textContent).toContain(`${WITHOUT} ${OUT_AND_IN}`)
    expect(buttons()).toEqual(['Sign out'])
  })

  test('is not sent away where no passkey can be used', () => {
    at.supported = false
    draw()
    expect(host.textContent).toBe(`${WITHOUT} ${NO_PASSKEYS_HERE}`)
  })
})

describe('no passkeys to show', () => {
  test('a read that failed is not called a sign-in without a passkey', () => {
    at.mine = { status: 'error', error: new Error('timed out') }
    draw()
    expect(host.textContent).toBe(UNREAD)
  })

  // Adding was switched off while the sheet of a single passkey was open.
  test('nor is an account that has nothing to change any more', () => {
    at.mine = read(FIRST)
    draw()
    expect(buttons()).toContain('Add a backup passkey')
    at.mine = read(null)
    at.profile = profile(false)
    draw()
    expect(host.textContent).toBe(UNREAD)
  })

  test('nothing is said before the profile is read', () => {
    at.profile = { status: 'loading' }
    draw()
    expect(host.textContent).toBe('')
    expect(host.querySelector('[aria-busy="true"]')).not.toBeNull()
  })
})

describe('the way out and back', () => {
  let outcome: SignOutOutcome
  /** Ends the session on this page, as Convex Auth does before the rest of a
   * sign-out is done. */
  const sessionEnds = () => {
    at.mine = read(null)
    at.profile = { status: 'signed-out' }
    root.render(createElement(LivePasskeys))
  }
  let assign: ReturnType<typeof vi.spyOn>
  beforeEach(() => {
    outcome = 'confirmed'
    at.signOut.mockImplementation(async () => sessionEnds())
    assign = vi.spyOn(window.location, 'assign').mockImplementation(() => {})
    setSignOutFlowLoader(
      async () =>
        ({
          checkSignOut: async () => ({ userId: 'user-kim', sentences: [] }),
          leaveHere: async (signOut: () => Promise<void>) => {
            await signOut()
            return outcome
          },
          SignOutDialog: () => null,
        }) as never
    )
  })

  test('goes to the sign-in page, and from there to You', async () => {
    sessionStorage.setItem('quilltip:sign-in-intent', '{}')
    draw()
    await press('Sign out')
    expect(at.signOut).toHaveBeenCalledTimes(1)
    expect(assign).toHaveBeenCalledWith(`${SIGN_IN_PATH}?returnTo=%2Fyou`)
    expect(sessionStorage.getItem('quilltip:sign-in-intent')).toBeNull()
    // Until the page goes, nothing else is said.
    expect(host.textContent).toContain(WITHOUT)
    expect(host.textContent).not.toContain(UNREAD)
  })

  test('a sign-out that cannot be confirmed says so, and is tried again', async () => {
    outcome = 'unverified'
    draw()
    await press('Sign out')
    expect(assign).not.toHaveBeenCalled()
    expect(host.textContent).toContain(UNVERIFIED_SIGN_OUT)
    outcome = 'confirmed'
    await press('Sign out')
    expect(assign).toHaveBeenCalledWith(`${SIGN_IN_PATH}?returnTo=%2Fyou`)
  })
})

// @vitest-environment happy-dom
// The passkeys sheet of a session that cannot change the passkeys
// (components/you/passkeys/PasskeysBody.tsx): what it says, and the way out
// of that session and back, with the reads and the sign-out stood in.
import { getFunctionName } from 'convex/server'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { QueryState } from '../../lib/convex/useQueryState'
import {
  SETTLE_MS,
  watchPointer,
} from '../../hooks/addMoney/useSettlingPresses'
import { SELF_CLOSE_HOLD_MS } from '../../system/pressGuard'
import type { MyPasskeys } from '../../lib/passkey/backupAnswers'
import type { PasskeysRead } from '../../components/you/passkeys/source'
import type { SignOutOutcome } from '../../shell/signOut/session'

const at = vi.hoisted(() => ({
  mine: { status: 'pending' } as unknown,
  user: { status: 'pending' } as unknown,
  supported: true,
  signOut: vi.fn(async () => {}),
}))
vi.mock('convex/react', () => ({ useConvex: () => ({}) }))
vi.mock('@convex-dev/auth/react', () => ({
  useAuthActions: () => ({ signOut: at.signOut }),
}))
vi.mock('@/lib/convex/useQueryState', () => ({
  useQueryState: (query: never) =>
    getFunctionName(query) === 'users:getCurrentUser' ? at.user : at.mine,
}))
vi.mock('@/lib/passkey/support', async (whole) => ({
  ...(await whole<object>()),
  passkeysSupported: () => at.supported,
}))

const { LivePasskeys } =
  await import('../../components/you/passkeys/LivePasskeys')
const { PasskeysBody } =
  await import('../../components/you/passkeys/PasskeysBody')
const { passkeysFixture } = await import('../../e2e/fixtures/you/passkeys')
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
const read = <T>(data: T): QueryState<T> => ({ status: 'success', data })
const FAILED = { status: 'error', error: new Error('timed out') }
/** The profile, with what it says of the passkeys. */
const WITH_PASSKEYS = read({
  username: 'kim',
  passkeyBackup: { addEnabled: true, state: 'one' },
})

let root: Root
let host: HTMLDivElement
/** The page's time. It only goes on, as the last press is remembered. */
let clock = 0
beforeEach(() => {
  clock += 5000 // no press of the case before counts any more
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.spyOn(performance, 'now').mockImplementation(() => clock)
  at.mine = read(null)
  at.user = WITH_PASSKEYS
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
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const draw = () => act(() => root.render(createElement(LivePasskeys)))
const buttons = () =>
  [...host.querySelectorAll('button')].map((b) => b.textContent)
const wait = async (ms: number) => {
  for (let left = ms; left > 0; left -= 20)
    await act(async () => {
      const step = Math.min(left, 20)
      clock += step
      await vi.advanceTimersByTimeAsync(step)
    })
}
const press = async (name: string) => {
  await act(async () =>
    [...host.querySelectorAll('button')]
      .find((b) => b.textContent === name)!
      .click()
  )
  await wait(20)
}
/** A press as a finger makes it: the hold lets a key's click through. */
const finger = (on: Element) =>
  act(async () => {
    for (const type of ['pointerdown', 'pointerup'])
      on.dispatchEvent(new PointerEvent(type, { bubbles: true }))
    on.dispatchEvent(
      new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 })
    )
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

describe('the second press of a double press on the row', () => {
  // The hold knows the presses since the first sheet with one was drawn.
  beforeEach(() => watchPointer())

  test.each([
    { read: 60, then: 80, out: false },
    { read: 60, then: 300, out: false },
    { read: 200, then: 100, out: false },
    // The read took long, and the finger comes just as it ends.
    { read: 1200, then: 30, out: false },
    { read: 60, then: 1300, out: true },
    // A later opening has its answer already, and waits for nothing.
    { read: 0, then: 80, out: false },
    { read: 0, then: 300, out: false },
    { read: 0, then: 1300, out: true },
  ])(
    'the read takes $read ms and the press comes $then ms later: signed out is $out',
    async ({ read: takes, then, out }) => {
      setSignOutFlowLoader(
        async () =>
          ({
            checkSignOut: async () => ({ userId: 'user-kim', sentences: [] }),
            leaveHere: async (signOut: () => Promise<void>) => {
              await signOut()
              return 'unverified'
            },
            SignOutDialog: () => null,
          }) as never
      )
      const row = document.body.appendChild(document.createElement('button'))
      await finger(row)
      if (takes) {
        at.mine = { status: 'pending' }
        draw()
        await wait(takes)
      }
      at.mine = read(null)
      draw()
      await wait(then)
      await finger(host.querySelector('button')!)
      await wait(50)
      row.remove()
      expect(at.signOut).toHaveBeenCalledTimes(out ? 1 : 0)
    }
  )
})

describe('no passkeys to show', () => {
  test('a read that failed is not called a sign-in without a passkey', () => {
    at.mine = FAILED
    draw()
    expect(host.textContent).toBe(UNREAD)
  })

  test('nor is one beside a profile that could not be read', () => {
    at.user = FAILED
    draw()
    expect(host.textContent).toBe(UNREAD)
    // With the passkeys here, the profile is not needed.
    at.mine = read(FIRST)
    draw()
    expect(buttons()).toContain('Add a backup passkey')
  })

  // Adding was switched off while the sheet of a single passkey was open.
  test('nor is an account that has nothing to change any more', () => {
    at.mine = read(FIRST)
    draw()
    expect(buttons()).toContain('Add a backup passkey')
    at.mine = read(null)
    at.user = read({ username: 'kim' })
    draw()
    expect(host.textContent).toBe(UNREAD)
  })

  test('nothing is said before the profile is read', () => {
    at.user = { status: 'pending' }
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
    at.user = read(null)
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

/** The screens that ask for another sign-in, on an account of the fixture. */
const SCREENS = {
  'a session made with a password': { state: 'two', via: [] },
  'a session that ended before an add': {
    state: 'one',
    via: ['Add a backup passkey'],
  },
  'one that ended as a backup was added': {
    state: 'one',
    via: [
      'Add a backup passkey',
      'Create the backup passkey',
      'Use the new passkey',
      'Approve the backup passkey',
    ],
  },
} as const

describe.each(Object.entries(SCREENS))('Sign out on %s', (name, at0) => {
  const withPassword = name === 'a session made with a password'
  /** What this session is answered now, in place of the fixture's. */
  let gone: PasskeysRead | null
  /** Holds what the control asks before it signs out. */
  let check: { sentences: string[]; wait: Promise<void>; go: () => void }
  let outcome: SignOutOutcome
  let ends: () => void
  let source: ReturnType<typeof passkeysFixture>
  let assign: ReturnType<typeof vi.spyOn>

  const show = () =>
    act(() => root.render(createElement(PasskeysBody, { source })))
  const answer = (read: PasskeysRead | null) => {
    gone = read
    show()
  }
  const newerWord = () =>
    act(() => window.__passkeys.set({ now: { kind: 'waiting' } }))
  /** A newer word with a button that asks for a passkey. */
  const newerButton = () =>
    act(() =>
      window.__passkeys.set({
        now: {
          kind: 'next_step',
          doneCount: 1,
          totalToday: 3,
          remainingTomorrow: 0,
          nextUsesEndDate: false,
        },
      })
    )
  /** A finger on that button does nothing for so long after it came, though
   * its prompt is ready, and then it does. */
  const holdsAFinger = async (ms: number) => {
    const asked = window.__passkeys.asked()
    const button = host.querySelector('button')!
    expect(button.textContent).toBe('Approve step 2 of 3')
    await wait(ms - 50)
    expect(button.getAttribute('aria-disabled')).toBeNull()
    await finger(button)
    await wait(20)
    expect(window.__passkeys.asked()).toEqual(asked)
    await wait(1000)
    await finger(button)
    await wait(20)
    expect(window.__passkeys.asked()).toEqual([...asked, 'remove'])
  }

  beforeEach(async () => {
    gone = null
    outcome = 'confirmed'
    ends = () => {}
    let go = () => {}
    const waits = new Promise<void>((r) => (go = r))
    check = { sentences: [], wait: waits, go }
    assign = vi.spyOn(window.location, 'assign').mockImplementation(() => {})
    setSignOutFlowLoader(
      async () =>
        ({
          checkSignOut: async () => {
            await check.wait
            return { userId: 'user-kim', sentences: check.sentences }
          },
          leaveHere: async (signOut: () => Promise<void>) => {
            await signOut()
            return outcome
          },
          SignOutDialog: ({ onStay }: { onStay: () => void }) =>
            createElement('button', { onClick: onStay }, 'Stay'),
        }) as never
    )
    at.signOut.mockImplementation(async () => ends())
    const fixture = passkeysFixture(at0.state, () => {}, withPassword)
    source = {
      ...fixture,
      usePasskeys: () => {
        const read = fixture.usePasskeys()
        return gone ?? read
      },
    }
    show()
    for (const button of at0.via) {
      if (button === at0.via.at(-1) && at0.via.length === 1)
        window.__passkeys.readyNext({ answer: { kind: 'sign_in_again' } })
      await press(button)
      await wait(150)
    }
    if (at0.via.length > 1) {
      window.__passkeys.readyNext({ answer: { kind: 'sign_in_again' } })
      act(() => window.__passkeys.land())
      await wait(150)
    }
  })

  test('stands alone: there is nothing else to press', () => {
    expect(buttons()).toEqual(['Sign out'])
    expect(host.textContent).toMatch(/sign out/i)
  })

  test('from its press on, no newer word puts another screen there', async () => {
    const text = host.textContent
    await press('Sign out')
    // The sign-out has not begun yet, only what it asks before.
    expect(at.signOut).not.toHaveBeenCalled()
    newerWord()
    expect(host.textContent).toBe(text)
    expect(buttons()).toEqual(['Sign out'])
    ends = () => answer({ status: 'loading' })
    check.go()
    await wait(20)
    expect(assign).toHaveBeenCalledWith(`${SIGN_IN_PATH}?returnTo=%2Fyou`)
    // Until the page goes.
    answer({ status: 'unread' })
    answer(null)
    expect(host.textContent).toBe(text)
    expect(buttons()).toEqual(['Sign out'])
  })

  test('where the person stays, the sheet is read again', async () => {
    check.sentences = ['A saved tip is here.']
    check.go()
    await press('Sign out')
    newerWord()
    expect(buttons()).toEqual(['Sign out', 'Stay'])
    await press('Stay')
    expect(at.signOut).not.toHaveBeenCalled()
    if (withPassword) return expect(buttons()).toEqual(['Sign out'])
    expect(host.textContent).toContain('Waiting for Stellar testnet')
    // With the control gone, nothing of it is kept.
    answer({ status: 'unread' })
    expect(host.textContent).toBe(UNREAD)
  })

  test('one that did not go through, with the session still here, is read again', async () => {
    outcome = 'unverified'
    check.go()
    await press('Sign out')
    expect(host.textContent).toContain(UNVERIFIED_SIGN_OUT)
    expect(buttons()).toEqual(['Sign out'])
    newerWord()
    if (withPassword) expect(buttons()).toEqual(['Sign out'])
    else expect(host.textContent).toContain('Waiting for Stellar testnet')
  })

  test.skipIf(withPassword)(
    'what comes with Stay takes no press that was on its way',
    async () => {
      check.sentences = ['A saved tip is here.']
      check.go()
      await press('Sign out')
      newerButton()
      expect(buttons()).toEqual(['Sign out', 'Stay'])
      await wait(1000) // the hold of the screen itself is over
      await finger(host.querySelectorAll('button')[1]!)
      await holdsAFinger(SETTLE_MS)
    }
  )

  test.skipIf(withPassword).each([
    { ms: 200, held: SETTLE_MS },
    // Nobody pressed just before, so nobody expects it.
    { ms: 1300, held: SELF_CLOSE_HOLD_MS },
  ])(
    'nor does what comes $ms ms after the press, as the sign-out fails',
    async ({ ms, held }) => {
      outcome = 'unverified'
      check.go()
      let fails = () => {}
      at.signOut.mockImplementation(
        () => new Promise((done) => (fails = done as () => void))
      )
      await wait(1000)
      await finger(host.querySelector('button')!)
      newerButton()
      await wait(ms)
      expect(buttons()).toEqual(['Sign out'])
      await act(async () => fails())
      await holdsAFinger(held)
    }
  )

  test('one that nobody can confirm keeps the control alone, until the session answers', async () => {
    outcome = 'unverified'
    ends = () => answer({ status: 'unread' })
    check.go()
    await press('Sign out')
    expect(host.textContent).toContain(UNVERIFIED_SIGN_OUT)
    expect(host.textContent).not.toContain(UNREAD)
    expect(buttons()).toEqual(['Sign out'])
    // The same press tries again.
    await press('Sign out')
    expect(at.signOut).toHaveBeenCalledTimes(2)
    // The session was here after all: what it says now is shown.
    newerWord()
    expect(buttons()).toEqual(['Sign out'])
    answer(null)
    if (withPassword) expect(buttons()).toEqual(['Sign out'])
    else expect(host.textContent).toContain('Waiting for Stellar testnet')
  })

  test('a session that ends before any press leaves the control, and a new opening reads anew', async () => {
    const text = host.textContent
    for (const status of ['loading', 'unread'] as const) {
      answer({ status })
      expect(host.textContent).toBe(text)
      expect(buttons()).toEqual(['Sign out'])
    }
    act(() => root.unmount())
    root = createRoot(host)
    show()
    expect(host.textContent).toBe(UNREAD)
  })

  test('a sheet closed during it, and opened again, reads what is so then', async () => {
    await press('Sign out')
    act(() => root.unmount())
    root = createRoot(host)
    newerWord()
    show()
    if (withPassword) expect(host.textContent).toContain(WITHOUT)
    else expect(host.textContent).toContain('Waiting for Stellar testnet')
    // What was pressed goes on.
    check.go()
    await wait(20)
    expect(assign).toHaveBeenCalledWith(`${SIGN_IN_PATH}?returnTo=%2Fyou`)
  })
})

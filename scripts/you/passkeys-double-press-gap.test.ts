// @vitest-environment happy-dom
// Unit check for e2e/helpers/underPointWait.ts and the double-press hold in
// PasskeysBody (e2e/you-passkeys.spec.ts:473): waits until "Sign out" sits
// under the press point (never before the gap), records the actual gap, fails
// with its own words past 1,000 ms, and stays red if the product hold is gone.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  SHEET_UNDER_POINT_LIMIT_MS,
  waitUntilUnderPoint,
} from '../../e2e/helpers/underPointWait'
import type {
  PasskeysRead,
  PasskeysSource,
} from '../../components/you/passkeys/source'

const hoisted = vi.hoisted(() => ({
  signOut: vi.fn(async () => {}),
}))

vi.mock('@/lib/passkey/support', async (whole) => ({
  ...(await whole<object>()),
  passkeysSupported: () => true,
}))

vi.mock('@/shell/signOut/SignOutControl', () => ({
  SignOutControl: ({ signOut }: { signOut: () => Promise<void> }) =>
    createElement(
      'button',
      { type: 'button', onClick: () => void signOut() },
      'Sign out'
    ),
}))

const { PasskeysBody } =
  await import('../../components/you/passkeys/PasskeysBody')
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLDivElement
let clock = 0

beforeEach(() => {
  clock += 5_000
  vi.spyOn(performance, 'now').mockImplementation(() => clock)
  hoisted.signOut.mockReset()
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.restoreAllMocks()
})

// Neither state here asks for anything.
const noAnswer = () => new Promise<never>(() => {})

function makeSource(read: PasskeysRead): PasskeysSource {
  return {
    usePasskeys: () => read,
    ready: noAnswer,
    press: noAnswer,
    look: noAnswer,
    letGo: () => {},
    useSignOut: () => hoisted.signOut,
  }
}

describe('waitUntilUnderPoint (e2e/you-passkeys.spec.ts double press)', () => {
  it('never fires before minGapMs even when Sign out is already under the point, and records the actual gap', async () => {
    let t = 1_000
    const sleeps: number[] = []
    const actual = await waitUntilUnderPoint({
      x: 42,
      y: 280,
      label: 'Sign out',
      minGapMs: 200,
      startedAt: t,
      now: () => t,
      sleep: async (ms) => {
        sleeps.push(ms)
        t += ms
      },
      read: async () => 'Sign out',
    })
    expect(sleeps).toEqual([200])
    expect(actual).toBe(200)
  })

  it('waits past minGapMs on a slow sheet until Sign out lands under the point and records the real gap', async () => {
    let t = 2_000
    const actual = await waitUntilUnderPoint({
      x: 42,
      y: 280,
      label: 'Sign out',
      minGapMs: 200,
      pollMs: 15,
      startedAt: t,
      now: () => t,
      sleep: async (ms) => {
        t += ms
      },
      read: async () => (t - 2_000 >= 260 ? 'Sign out' : 'Passkeys'),
    })
    expect(actual).toBe(260)
  })

  it('fails with its own words when the sheet takes longer than 1,000 ms to place Sign out under the point', async () => {
    let t = 3_000
    await expect(
      waitUntilUnderPoint({
        x: 42.4,
        y: 280.6,
        label: 'Sign out',
        minGapMs: 200,
        limitMs: SHEET_UNDER_POINT_LIMIT_MS,
        pollMs: 25,
        startedAt: t,
        now: () => t,
        sleep: async (ms) => {
          t += ms
        },
        read: async () => 'Passkeys',
      })
    ).rejects.toThrow(
      'The passkeys sheet did not place "Sign out" under (42, 281) within 1000 ms of the first press (elapsed 1000 ms; under point: Passkeys).'
    )
  })

  it('blocks a second pointer press on PasskeysBody Sign out when the sheet lands late (260 ms), proving the product hold stays under test', async () => {
    const start = clock
    let renderedSignOut = false
    act(() => {
      root.render(
        createElement(PasskeysBody, {
          source: makeSource({ status: 'loading' }),
        })
      )
    })

    const actual = await waitUntilUnderPoint({
      x: 42,
      y: 280,
      label: 'Sign out',
      minGapMs: 200,
      pollMs: 15,
      startedAt: start,
      now: () => clock,
      sleep: async (ms) => {
        clock += ms
        if (!renderedSignOut && clock - start >= 260) {
          renderedSignOut = true
          act(() => {
            root.render(
              createElement(PasskeysBody, {
                source: makeSource({ status: 'no-passkey-used' }),
              })
            )
          })
        }
      },
      read: async () => host.querySelector('button')?.textContent ?? undefined,
    })

    expect(actual).toBe(260)
    const button = host.querySelector('button')!
    expect(button.textContent).toBe('Sign out')
    // Pointer click right when Sign out lands under the point (inside the
    // 1,000 ms self-close hold): must be swallowed by PasskeysBody's guard.
    const click = new MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      detail: 1,
    })
    Object.defineProperty(click, 'timeStamp', { value: clock })
    act(() => {
      button.dispatchEvent(click)
    })
    expect(hoisted.signOut).not.toHaveBeenCalled()
  })
})

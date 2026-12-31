// @vitest-environment happy-dom
/**
 * The passkeys sheet stays after its own "Sign out", to say how that ended
 * (shell/sheets/sheetOwner.ts). So it hides the passkeys itself: no name and
 * no date of one is in the page while the sign-in is checked, after a
 * sign-out, or once another account is signed in. The read is the real one
 * (lib/convex/useQueryState.ts); each client answers for its own session.
 */
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getFunctionName } from 'convex/server'
import {
  PrivateView,
  VisiblePair,
  type Visibility,
} from '@/lib/auth/privateView'
import type { MyPasskeys } from '@/lib/passkey/backupAnswers'

const at = vi.hoisted(() => ({
  /** What the page's present client answers; null: nothing yet. */
  mine: null as unknown,
}))
vi.mock('convex/react', () => ({
  useConvex: () => ({}),
  useQuery_experimental: ({ query, args }: { query: never; args: unknown }) => {
    if (args === 'skip' || at.mine === null) return { status: 'pending' }
    return getFunctionName(query) === 'users:getCurrentUser'
      ? { status: 'success', data: { username: 'kim' } }
      : { status: 'success', data: at.mine }
  },
}))
vi.mock('@convex-dev/auth/react', () => ({
  useAuthActions: () => ({ signOut: async () => {} }),
}))
vi.mock('@/lib/passkey/support', async (whole) => ({
  ...(await whole<object>()),
  passkeysSupported: () => true,
}))

const { LivePasskeys } = await import('@/components/you/passkeys/LivePasskeys')
const { screenOf } = await import('@/components/you/passkeys/screens')
const { FLOW_START } = await import('@/components/you/passkeys/flow')
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const MINE: MyPasskeys = {
  addEnabled: true,
  passkeys: [
    { id: 'a', here: true, tested: true, addedAt: Date.UTC(2026, 2, 3, 12) },
    { id: 'b', here: false, tested: true, addedAt: Date.UTC(2026, 4, 6, 12) },
  ],
  now: null,
}
const DATES = /March 3, 2026|May 6, 2026/

let root: Root
beforeEach(() => {
  at.mine = MINE
  root = createRoot(document.body.appendChild(document.createElement('div')))
})
afterEach(async () => {
  await act(async () => root.unmount())
  document.body.replaceChildren()
})
const draw = (view: Visibility, pair: string | null) =>
  root.render(
    h(
      VisiblePair.Provider,
      { value: pair },
      h(PrivateView.Provider, { value: view }, h(LivePasskeys))
    )
  )
const atOnce = (view: Visibility, pair: string | null) => {
  const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  env.IS_REACT_ACT_ENVIRONMENT = false
  flushSync(() => draw(view, pair))
  env.IS_REACT_ACT_ENVIRONMENT = true
}
const page = () => document.body.innerHTML

describe('the passkeys of an account that is not here', () => {
  beforeEach(async () => {
    await act(async () => draw('current', 'kim|1'))
    expect(page()).toMatch(DATES)
    expect(document.querySelectorAll('li').length).toBeGreaterThan(0)
  })
  const expectNone = () => {
    expect(page()).not.toMatch(DATES)
    expect(document.querySelectorAll('li')).toHaveLength(0)
  }

  it('are not in the page while the sign-in is checked, and come back', async () => {
    atOnce('checking', 'kim|1')
    expectNone()
    await act(async () => draw('current', 'kim|1'))
    expect(page()).toMatch(DATES)
  })

  it('are not in the page from the commit of a sign-out', () => {
    // The page reads by a new client, which holds no session.
    at.mine = null
    atOnce('signed-out', null)
    expectNone()
  })

  it('are not in the page of another account', async () => {
    at.mine = null
    atOnce('current', 'theo|2')
    expectNone()
  })
})

it('no screen that asks for a sign-out names a passkey', () => {
  const kinds = [
    'sign_in_again',
    'retry_now',
    'retry_later',
    'retry_tomorrow',
    'already_two',
    'cannot_here',
    'busy',
    'unclear',
  ] as const
  const seen = new Set<string>()
  for (const place of ['home', 'review', 'create'] as const)
    for (const kind of kinds)
      for (const about of ['test', null] as const) {
        const flow = {
          ...FLOW_START,
          place,
          about,
          said: { kind, lostStillWorks: false },
        } as unknown as Parameters<typeof screenOf>[1]
        const screen = screenOf(MINE, flow)
        if (!screen.main || !('sign' in screen.main.does)) continue
        seen.add(screen.key)
        expect(screen.rows).toEqual([])
        expect(screen.lines.join(' ')).not.toMatch(DATES)
      }
  expect(seen.size).toBeGreaterThan(0)
})

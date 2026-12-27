// @vitest-environment happy-dom
// The reader's tips on one article, as the tip bar reads them: only the
// answer for the account signed in now is passed on.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { getFunctionName } from 'convex/server'

const backend = vi.hoisted(() => ({
  signedIn: true,
  me: { _id: 'u1' } as { _id: string } | null | undefined,
  recent: undefined as
    | { userId: string; outcomes: unknown[]; more: boolean }
    | null
    | undefined,
  asked: [] as [string, unknown][],
}))
vi.mock('convex/react', () => ({
  useConvexAuth: () => ({
    isLoading: false,
    isAuthenticated: backend.signedIn,
  }),
  useQuery_experimental: ({ query, args }: { query: never; args: unknown }) => {
    const name = getFunctionName(query)
    backend.asked.push([name, args])
    const data = name === 'users:getCurrentUser' ? backend.me : backend.recent
    return args === 'skip' || data === undefined
      ? { status: 'pending' }
      : { status: 'success', data }
  },
}))

const { RecentOutcomesRead } =
  await import('@/components/read/RecentOutcomesRead')

;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
const seen: unknown[] = []
const onOutcomes = (outcomes: unknown) => void seen.push(outcomes)
function draw() {
  root ??= createRoot(document.createElement('div'))
  act(() =>
    root!.render(
      createElement(RecentOutcomesRead, {
        articleId: 'a1' as never,
        onOutcomes,
      })
    )
  )
  return seen.at(-1)
}

afterEach(() => {
  act(() => root?.unmount())
  root = null
  seen.length = 0
  backend.asked.length = 0
  Object.assign(backend, {
    signedIn: true,
    me: { _id: 'u1' },
    recent: undefined,
  })
})

const TIP = { requestId: 'r1', articleId: 'a1', amountCents: 100 }

describe("the reader's tips on this article", () => {
  it('are read for this article, and passed on once they answer', () => {
    expect(draw()).toBeUndefined()
    expect(backend.asked).toContainEqual([
      'tabs:recentTipOutcomes',
      { articleId: 'a1' },
    ])
    backend.recent = { userId: 'u1', outcomes: [TIP], more: false }
    expect(draw()).toEqual([TIP])
  })

  it('signed out, nothing is asked and nothing is known', () => {
    backend.recent = { userId: 'u1', outcomes: [TIP], more: false }
    expect(draw()).toEqual([TIP])
    backend.signedIn = false
    expect(draw()).toBeUndefined()
    expect(backend.asked.slice(-2)).toContainEqual([
      'tabs:recentTipOutcomes',
      'skip',
    ])
  })

  it("after a change of account, the earlier reader's answer is dropped until the new one's comes", () => {
    backend.recent = { userId: 'u1', outcomes: [TIP], more: false }
    expect(draw()).toEqual([TIP])
    // The account changed; the answer on the page is still the earlier one.
    backend.me = { _id: 'u2' }
    expect(draw()).toBeUndefined()
    // Nor while the new account is not known yet.
    backend.me = undefined
    expect(draw()).toBeUndefined()
    backend.me = { _id: 'u2' }
    backend.recent = { userId: 'u2', outcomes: [], more: false }
    expect(draw()).toEqual([])
  })
})

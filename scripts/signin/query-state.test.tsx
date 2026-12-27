// @vitest-environment happy-dom
// useQueryState (lib/convex/useQueryState.ts) over convex's real React
// hooks, with a stand-in client: an error answer comes back as a state and
// is never thrown during render, which is what keeps the sign-in screen up
// when the backend has no such function.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/convex/_generated/api'
import {
  ConvexProvider,
  type ConvexReactClient,
  usePaginatedQuery,
} from 'convex/react'
import { makeFunctionReference } from 'convex/server'
import { useQueryState, type QueryState } from '@/lib/convex/useQueryState'

const QUERY = makeFunctionReference<'query', Record<string, never>, boolean>(
  'passkeys:registrationIsOpen'
)

let answer: () => unknown
const watchQuery = vi.fn(() => ({
  onUpdate: () => () => {},
  localQueryResult: () => answer(),
  journal: () => undefined,
}))
const client = { watchQuery } as unknown as ConvexReactClient

let root: Root
let container: HTMLElement
let seen: QueryState<boolean>[]
beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  seen = []
  watchQuery.mockClear()
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

function Reader({ skip }: { skip?: boolean }) {
  seen.push(useQueryState(QUERY, skip ? 'skip' : {}))
  return null
}
const render = (skip?: boolean) =>
  act(() => {
    root.render(
      createElement(ConvexProvider, { client }, createElement(Reader, { skip }))
    )
  })

describe('useQueryState', () => {
  it('an error is a state, not a throw', () => {
    answer = () => {
      throw new Error('Could not find public function')
    }
    expect(() => render()).not.toThrow()
    const last = seen.at(-1)!
    expect(last.status).toBe('error')
    expect(last.status === 'error' && last.error.message).toContain(
      'Could not find public function'
    )
  })
  it('no answer yet is pending', () => {
    answer = () => undefined
    render()
    expect(seen.at(-1)).toEqual({ status: 'pending' })
  })
  it('an answer is success with its data', () => {
    answer = () => true
    render()
    expect(seen.at(-1)).toEqual({ status: 'success', data: true })
  })
  it("'skip' reads nothing and is pending", () => {
    answer = () => true
    render(true)
    expect(seen.at(-1)).toEqual({ status: 'pending' })
    expect(watchQuery).not.toHaveBeenCalled()
  })
})

it('suppresses blocked reads and reports session end without a payments engine', async () => {
  const { PrivateView, VisiblePair } = await import('@/lib/auth/privateView')
  const { sessionEnds } = await import('@/lib/auth/sessionEnd')
  const pair = 'reader|isolated'
  const draw = (value: 'checking' | 'current') =>
    act(() =>
      root.render(
        createElement(
          ConvexProvider,
          { client },
          createElement(
            VisiblePair.Provider,
            { value: pair },
            createElement(
              PrivateView.Provider,
              { value },
              createElement(Reader)
            )
          )
        )
      )
    )
  answer = () => true
  draw('checking')
  expect(watchQuery).not.toHaveBeenCalled()
  expect(seen.at(-1)?.status).toBe('pending')
  answer = () => {
    throw Object.assign(new Error('ended'), { data: 'SESSION_RETIRED' })
  }
  draw('current')
  expect(seen.at(-1)?.status).toBe('pending')
  expect(sessionEnds.has(pair)).toBe(true)
})

it('lets reads run signed out once a stored token is rejected (visibility signed-out)', async () => {
  const { PrivateView, VisiblePair } = await import('@/lib/auth/privateView')
  const pair = 'reader|rejected'
  answer = () => true
  act(() =>
    root.render(
      createElement(
        ConvexProvider,
        { client },
        createElement(
          VisiblePair.Provider,
          { value: pair },
          createElement(
            PrivateView.Provider,
            { value: 'signed-out' },
            createElement(Reader)
          )
        )
      )
    )
  )
  expect(watchQuery).toHaveBeenCalled()
  expect(seen.at(-1)).toEqual({ status: 'success', data: true })
})

it('keeps a caller-independent read answered while another tab token is checked and subscribes immediately on initial checking load', async () => {
  const { PrivateView, VisiblePair } = await import('@/lib/auth/privateView')
  function PublicReader() {
    seen.push(useQueryState(QUERY, {}, { callerIndependent: true }))
    return null
  }
  const draw = (
    pair: string | null,
    visibility: 'signed-out' | 'checking' | 'current'
  ) =>
    act(() =>
      root.render(
        createElement(
          ConvexProvider,
          { client },
          createElement(
            VisiblePair.Provider,
            { value: pair },
            createElement(
              PrivateView.Provider,
              { value: visibility },
              createElement(PublicReader)
            )
          )
        )
      )
    )

  // Normal signed-in initial load while token is checking: public query
  // subscribes immediately without waiting for auth confirmation.
  answer = () => true
  draw('reader|live', 'checking')
  expect(watchQuery).toHaveBeenCalled()
  expect(seen.at(-1)).toEqual({ status: 'success', data: true })

  // Signed out first, then another tab stores a live token: public answer
  // stays answered instead of reverting to pending.
  draw(null, 'signed-out')
  expect(seen.at(-1)).toEqual({ status: 'success', data: true })
  draw('reader|other-tab', 'checking')
  expect(seen.at(-1)).toEqual({ status: 'success', data: true })
})

it('a paginated read reports expiry without any other subscriber', async () => {
  const { watchPages } = await import('@/lib/auth/sessionClock')
  const { sessionEnds } = await import('@/lib/auth/sessionEnd')
  const pair = 'reader|only-page'
  const local = { watchQuery } as unknown as ConvexReactClient
  watchPages(local, () => pair)
  function Lines() {
    const page = usePaginatedQuery(
      api.writerLines.mine,
      {},
      { initialNumItems: 8 }
    )
    return page.status
  }
  answer = () => {
    throw Object.assign(new Error('ended'), { data: 'SESSION_EXPIRED' })
  }
  act(() =>
    root.render(
      createElement(ConvexProvider, { client: local }, createElement(Lines))
    )
  )
  expect(container.textContent).toBe('LoadingFirstPage')
  await Promise.resolve()
  expect(sessionEnds.has(pair)).toBe(true)
  answer = () => {
    throw new Error('other')
  }
  const watch = local.watchQuery(api.writerLines.mine, {
    paginationOpts: { numItems: 8, cursor: null },
  })
  expect(() => watch.localQueryResult()).toThrow('other')
})

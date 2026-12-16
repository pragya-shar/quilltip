// @vitest-environment happy-dom
// useQueryState (lib/convex/useQueryState.ts) over convex's real React
// hooks, with a stand-in client: an error answer comes back as a state and
// is never thrown during render, which is what keeps the sign-in screen up
// when the backend has no such function.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConvexProvider, type ConvexReactClient } from 'convex/react'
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

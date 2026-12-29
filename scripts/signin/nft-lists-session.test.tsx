// @vitest-environment happy-dom
// The two paged collectible lists answer by who asks: a person's own list,
// or a published writer's for everybody. Their hooks therefore follow the
// sign-in: a list never outlives the person it was answered for. Over
// convex's real React hooks, with a stand-in client that keeps an earlier
// answer until the new token is confirmed, as the real one does.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ConvexProvider, type ConvexReactClient } from 'convex/react'
import {
  useNFTsByOwnerPaginated,
  useUserMintedNFTsPaginated,
} from '@/hooks/convex/useNftsQueries'
import {
  PrivateView,
  type Visibility,
  VisiblePair,
} from '@/lib/auth/privateView'
import type { Id } from '@/types/convex'

const A = 'reader-a' as Id<'users'>
const B = 'reader-b' as Id<'users'>
const WRITER = 'published-writer' as Id<'users'>

/** Who the client's present answers are for. */
let answeredFor: string | null
const watching = new Set<() => void>()
/** The server's answers for this person arrive. */
const answerFor = (person: string | null) =>
  act(() => {
    answeredFor = person
    for (const tell of [...watching]) tell()
  })
const client = {
  watchQuery: (_: unknown, args: { ownerId?: string; userId?: string }) => ({
    onUpdate: (tell: () => void) => {
      watching.add(tell)
      return () => watching.delete(tell)
    },
    localQueryResult: () => {
      const whose = args.ownerId ?? args.userId
      const may = whose === WRITER || whose === answeredFor
      return { nfts: may ? [`row of ${whose}`] : [] }
    },
    journal: () => undefined,
  }),
} as unknown as ConvexReactClient

let root: Root
let seen: Record<string, unknown[] | undefined>
beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  root = createRoot(document.body.appendChild(document.createElement('div')))
  seen = {}
  answeredFor = null
})
afterEach(() => act(() => root.unmount()))

const useHeldBy = (id: Id<'users'>) => useNFTsByOwnerPaginated({ ownerId: id })
const useMadeBy = (id: Id<'users'>) =>
  useUserMintedNFTsPaginated({ userId: id })

describe.each([
  ['held by a person', useHeldBy],
  ['made by a person', useMadeBy],
])('the list %s', (_, useList) => {
  function Page() {
    seen = {
      a: useList(A)?.nfts as unknown[] | undefined,
      b: useList(B)?.nfts as unknown[] | undefined,
      writer: useList(WRITER)?.nfts as unknown[] | undefined,
    }
    return null
  }
  const draw = (pair: string | null, visibility: Visibility) =>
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
              createElement(Page)
            )
          )
        )
      )
    )
  const writer = ['row of published-writer']

  it('goes with the person: one, then another, then nobody', () => {
    answerFor(A)
    draw('a|1', 'current')
    expect(seen).toEqual({ a: ['row of reader-a'], b: [], writer })

    // B's token is stored, and the client still holds what A was answered.
    draw('b|1', 'checking')
    expect(seen).toEqual({ a: undefined, b: undefined, writer: undefined })

    answerFor(B)
    draw('b|1', 'current')
    expect(seen).toEqual({ a: [], b: ['row of reader-b'], writer })

    answerFor(null)
    draw(null, 'signed-out')
    expect(seen).toEqual({ a: [], b: [], writer })
  })

  it('shows a published writer to a visitor without an account at once', () => {
    draw(null, 'signed-out')
    expect(seen).toEqual({ a: [], b: [], writer })
  })
})

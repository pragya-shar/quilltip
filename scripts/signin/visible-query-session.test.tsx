// @vitest-environment happy-dom
// Some public reads answer by who asks: the collectible of an unpublished
// article is told to its writer only, that of a published one to everybody.
// Such a read follows the sign-in: an answer never outlives the person it was
// given to. Over convex's real React hooks, with a stand-in client that keeps
// an earlier answer until the new token is confirmed, as the real one does.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { ConvexProvider, type ConvexReactClient } from 'convex/react'
import { api } from '@/convex/_generated/api'
import { useVisibleQuery } from '@/lib/convex/useQueryState'
import {
  PrivateView,
  type Visibility,
  VisiblePair,
} from '@/lib/auth/privateView'
import type { Id } from '@/types/convex'

const A = 'writer-a'
const B = 'writer-b'
/** The one article that is published. The two others are not. */
const PUBLISHED = 'published'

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
  watchQuery: (_: unknown, { articleId }: { articleId: string }) => ({
    onUpdate: (tell: () => void) => {
      watching.add(tell)
      return () => watching.delete(tell)
    },
    localQueryResult: () =>
      articleId === PUBLISHED || articleId === answeredFor
        ? { isMinted: true, tokenId: `collectible of ${articleId}` }
        : null,
    journal: () => undefined,
  }),
} as unknown as ConvexReactClient

let root: Root
let seen: Record<string, unknown>
beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  root = createRoot(document.body.appendChild(document.createElement('div')))
  seen = {}
  answeredFor = null
})
afterEach(() => act(() => root.unmount()))

/** The collectible of this writer's article: its token, null or no answer. */
const useCollectible = (writer: string) => {
  const told = useVisibleQuery(api.nfts.getNFTByArticle, {
    articleId: writer as Id<'articles'>,
  })
  return told && (told.isMinted ? told.tokenId : 'not made yet')
}

function Page() {
  seen = {
    a: useCollectible(A),
    b: useCollectible(B),
    published: useCollectible(PUBLISHED),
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
const published = 'collectible of published'

it('goes with the person: one, then another, then nobody', () => {
  answerFor(A)
  draw('a|1', 'current')
  expect(seen).toEqual({ a: 'collectible of writer-a', b: null, published })

  // B's token is stored, and the client still holds what A was answered.
  draw('b|1', 'checking')
  expect(seen).toEqual({ a: undefined, b: undefined, published: undefined })

  answerFor(B)
  draw('b|1', 'current')
  expect(seen).toEqual({ a: null, b: 'collectible of writer-b', published })

  answerFor(null)
  draw(null, 'signed-out')
  expect(seen).toEqual({ a: null, b: null, published })
})

it('shows what is public to a visitor without an account at once', () => {
  draw(null, 'signed-out')
  expect(seen).toEqual({ a: null, b: null, published })
})

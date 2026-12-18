// @vitest-environment happy-dom
/**
 * One press of Publish publishes once: the sheet's hook, with the account
 * and the draft as stand-ins. Presses that come before React has drawn the
 * busy state are held too.
 */
import { createElement } from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const h = vi.hoisted(() => ({
  sheetOpen: true,
  publishes: 0,
  answer: null as null | (() => void),
}))
vi.mock('convex/react', async () => {
  const { getFunctionName } = await import('convex/server')
  const { answeredBy, followable } = await import('./query-answers')
  const useQuery = (ref: never) => {
    const name = getFunctionName(ref)
    if (name === 'users:getCurrentUser')
      return { _id: 'u1', name: 'Kim', username: 'kim' }
    if (name === 'walletLink:getMyWalletLink') return { state: 'none' }
    if (name === 'passkeys:myPasskey') return null
    if (name === 'publishing:registrationState')
      return { state: 'unavailable', published: false }
    return undefined
  }
  return {
    useQuery,
    useConvex: () => followable({ query: async () => null }),
    // Signed in, as the account below answers (usePublish reads it only
    // with a session).
    useConvexAuth: () => ({ isLoading: false, isAuthenticated: true }),
    // Read-without-throwing queries (the passkey tips availability): none.
    useQuery_experimental: answeredBy(useQuery, {
      status: 'error',
      error: new Error('not in this test'),
    }),
    useMutation: (ref: never) => {
      const name = getFunctionName(ref)
      return async () => {
        if (name !== 'write:publish') return null
        h.publishes++
        // Answered when the test says so: the press is still running.
        await new Promise<void>((resolve) => {
          h.answer = resolve
        })
        return { slug: 'the-shelf', id: 'a1', updatedAt: 2 }
      }
    },
  }
})
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => {} }) }))
// The Publish sheet is open in the shell's stack (`h.sheetOpen`).
vi.mock('@/shell/sheetStack', () => ({
  sheetStack: {
    get: () => [{ id: 'write-publish', open: h.sheetOpen }],
    subscribe: () => () => {},
    open: () => true,
  },
}))

import { usePublish } from '@/hooks/write/usePublish'
import type { DraftSession } from '@/lib/drafts/session'

const doc = {
  type: 'doc',
  content: [
    {
      type: 'paragraph',
      content: [{ type: 'text', text: 'It was a good shelf. Oak.' }],
    },
  ],
}
/** A draft saved to the account, as the sheet reads it. */
const session = {
  subscribe: () => () => {},
  version: 1,
  editorDoc: doc,
  record: {
    title: 'The shelf',
    shareLine: null,
    baseUpdatedAt: 1,
    baseFingerprint: 'f1',
  },
  status: { kind: 'saved' },
  held: false,
  serverId: 'a1',
  saveNow: async () => {},
  settled: async () => {},
  forget: async () => {},
} as unknown as DraftSession

let publish: ReturnType<typeof usePublish>['publish'] | null = null
function Sheet() {
  publish = usePublish({ session, shareLineLost: false }).publish
  return null
}

let root: Root
beforeEach(async () => {
  h.publishes = 0
  h.answer = null
  root = createRoot(document.createElement('div'))
  await act(async () => root.render(createElement(Sheet)))
})
afterEach(async () => {
  await act(async () => root.unmount())
})

describe('Publish', () => {
  it('one press publishes once, and presses before the busy state is drawn change nothing', async () => {
    await act(async () => {
      // Three presses in one turn, before React draws anything.
      void publish!(null)
      void publish!(null)
      void publish!(null)
      await new Promise((r) => setTimeout(r, 0))
    })
    expect(h.publishes).toBe(1)
    await act(async () => {
      void publish!(null)
      await new Promise((r) => setTimeout(r, 0))
    })
    expect(h.publishes).toBe(1)
    await act(async () => {
      h.answer?.()
      await new Promise((r) => setTimeout(r, 0))
    })
    expect(h.publishes).toBe(1)
  })
})

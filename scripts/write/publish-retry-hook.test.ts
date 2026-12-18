// @vitest-environment happy-dom
/**
 * The Publish sheet's hook when the account refuses a publish as changed
 * (its time moved): it asks once more only for the words the writer saw,
 * only while the writer is still on the sheet, and never before the
 * draft's own record (its cover and tags) is shown.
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
  sent: [] as Record<string, unknown>[],
  /** The draft's own record, as `articles.getArticleById` answers. */
  row: {} as Record<string, unknown> | undefined,
}))
vi.mock('convex/react', async () => {
  const { getFunctionName } = await import('convex/server')
  const { answeredBy, followable } = await import('./query-answers')
  const { ConvexError } = await import('convex/values')
  const useQuery = (ref: never) => {
    const name = getFunctionName(ref)
    if (name === 'users:getCurrentUser')
      return { _id: 'u1', name: 'Kim', username: 'kim' }
    if (name === 'walletLink:getMyWalletLink') return { state: 'none' }
    if (name === 'passkeys:myPasskey') return null
    if (name === 'publishing:registrationState')
      return { state: 'unavailable', published: false }
    if (name === 'articles:getArticleById') return h.row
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
      return async (args: Record<string, unknown>) => {
        if (name !== 'write:publish') return null
        h.sent.push(args)
        // The first ask: the account's time moved.
        if (h.sent.length === 1)
          throw new ConvexError({ code: 'draft-changed', updatedAt: 5 })
        return { slug: 'the-shelf', id: 'a1', updatedAt: 6 }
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

let listeners: Set<() => void>
let record: { baseUpdatedAt: number; baseFingerprint: string }
let session: DraftSession
/** The account's copy at the new time arrives, holding `fingerprint`. */
function heard(fingerprint: string) {
  record.baseUpdatedAt = 5
  record.baseFingerprint = fingerprint
  for (const listener of [...listeners]) listener()
}

let sheet: ReturnType<typeof usePublish> | null = null
function Sheet() {
  sheet = usePublish({ session, shareLineLost: false })
  return null
}
let root: Root
let mounted = false

beforeEach(async () => {
  h.sent = []
  h.sheetOpen = true
  h.row = { tags: ['Oak', ' ', 'Shelves'] }
  listeners = new Set()
  record = { baseUpdatedAt: 1, baseFingerprint: 'f1' }
  session = {
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    version: 1,
    editorDoc: doc,
    record: Object.assign(record, { title: 'The shelf', shareLine: null }),
    status: { kind: 'saved' },
    held: false,
    serverId: 'a1',
    saveNow: async () => {},
    settled: async () => {},
    forget: async () => {},
  } as unknown as DraftSession
  root = createRoot(document.createElement('div'))
  await act(async () => root.render(createElement(Sheet)))
  mounted = true
})
afterEach(async () => {
  if (mounted) await act(async () => root.unmount())
})

/** Presses Publish; the first ask is refused as changed. */
async function press() {
  let pressed: Promise<void> = Promise.resolve()
  await act(async () => {
    pressed = sheet!.publish(null)
    await new Promise((r) => setTimeout(r, 0))
  })
  expect(h.sent.length).toBe(1)
  // Wrapped: an async function would otherwise wait for the press.
  return { pressed }
}

describe('Publish refused as changed', () => {
  it('the same words at the new time: asked once more at it, with what the sheet showed', async () => {
    const { pressed } = await press()
    await act(async () => {
      heard('f1')
      await pressed
    })
    expect(h.sent.map((a) => a.baseUpdatedAt)).toEqual([1, 5])
    // Blank tags are not shown, and not sent as shown.
    expect(h.sent[1]!.shown).toEqual({ cover: null, tags: ['Oak', 'Shelves'] })
    expect(sheet!.published?.path).toBe('/kim/the-shelf')
  })

  it('other words at the new time: not asked again, and the sheet says the draft changed', async () => {
    const { pressed } = await press()
    await act(async () => {
      heard('f2')
      await pressed
    })
    expect(h.sent.length).toBe(1)
    expect(sheet!.published).toBeNull()
    expect(sheet!.failure).toBe(
      'This draft was changed somewhere else since it was saved here. Nothing was published.'
    )
  })

  it('closed in the stack while it slides away: the second ask is not sent', async () => {
    const { pressed } = await press()
    // Still mounted (the sheet is leaving), but no longer open.
    h.sheetOpen = false
    heard('f1')
    await pressed
    expect(h.sent.length).toBe(1)
    expect(sheet!.published).toBeNull()
  })

  it('a publish never happens after the writer has left the sheet', async () => {
    const { pressed } = await press()
    await act(async () => root.unmount())
    mounted = false
    heard('f1')
    await pressed
    expect(h.sent.length).toBe(1)
  })
})

describe('the draft’s own record', () => {
  it('Publish waits for it: nothing it holds is published unseen', async () => {
    h.row = undefined
    await act(async () => root.render(createElement(Sheet)))
    expect(sheet!.loading).toBe(true)
    h.row = { coverImage: 'https://elsewhere.example/c.png', tags: [] }
    await act(async () => root.render(createElement(Sheet)))
    expect(sheet!.loading).toBe(false)
    expect(sheet!.cover).toBe('https://elsewhere.example/c.png')
  })
})

describe('Remove on the sheet', () => {
  it('Remove cover: the press sends it, with the cover the sheet showed', async () => {
    h.row = { coverImage: '/images/shelf.png', tags: ['Oak'] }
    await act(async () => root.render(createElement(Sheet)))
    expect(sheet!.cover).toBe('/images/shelf.png')
    await act(async () => sheet!.removeCover())
    expect(sheet!.cover).toBeNull()
    await press()
    expect(h.sent[0]).toMatchObject({
      removeCover: true,
      shown: { cover: '/images/shelf.png', tags: ['Oak'] },
    })
    expect(h.sent[0]).not.toHaveProperty('removeTags')
  })
})

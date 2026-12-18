// @vitest-environment happy-dom
/**
 * The Publish sheet, drawn, before and after the draft's own record (its
 * cover and tags) arrives: no Publish button until it is here, and then the
 * cover and tags it holds are on the sheet with the button. Blank tags are
 * not shown.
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
  /** The draft's own record, as `articles.getArticleById` answers. */
  row: undefined as Record<string, unknown> | undefined,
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
    if (name === 'articles:getArticleById') return h.row
    return undefined
  }
  return {
    useQuery,
    useConvex: () => followable({ query: async () => null }),
    // The passkey offer's switch. This DOM has no WebAuthn, so the hook
    // never asks; were it asked, a pending answer still draws the email
    // sheet, which leads with the passkey only once the switch answers open.
    useQuery_experimental: answeredBy(useQuery),
    // Signed in, as the account above answers (usePublish reads it only
    // with a session).
    useConvexAuth: () => ({ isLoading: false, isAuthenticated: true }),
    useMutation: () => async () => null,
  }
})
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => {} }) }))
vi.mock('@convex-dev/auth/react', () => ({
  useAuthActions: () => ({ signIn: async () => {}, signOut: async () => {} }),
  useAuthToken: () => null,
}))
// The Publish sheet is open in the shell's stack (`h.sheetOpen`).
vi.mock('@/shell/sheetStack', () => ({
  sheetStack: {
    get: () => [{ id: 'write-publish', open: h.sheetOpen }],
    subscribe: () => () => {},
    open: () => true,
  },
}))

import PublishSheet from '@/components/write/sheets/PublishSheet'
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

let host: HTMLDivElement
let root: Root
const draw = () =>
  act(async () =>
    root.render(
      createElement(PublishSheet, {
        props: { session, shareLineLost: false },
        close: () => {},
      })
    )
  )
const publishButton = () =>
  [...host.querySelectorAll('button')].find(
    (button) => button.textContent?.trim() === 'Publish'
  )

beforeEach(() => {
  h.row = undefined
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

describe('the draft’s own record', () => {
  it('not here yet: the sheet is checking, with no Publish button', async () => {
    await draw()
    expect(host.querySelector('[aria-busy="true"]')).not.toBeNull()
    expect(publishButton()).toBeUndefined()
  })

  it('here: its cover and its tags are shown with Publish, and blank tags are not', async () => {
    await draw()
    expect(publishButton()).toBeUndefined()
    h.row = { coverImage: '/images/shelf.png', tags: ['Oak', '  ', 'Shelves'] }
    await draw()
    expect(publishButton()).toBeDefined()
    expect(
      host.querySelector('.qt-write-publish__cover')?.textContent
    ).toContain('Cover image')
    expect(
      host.querySelector('.qt-write-publish__tags-list')?.textContent
    ).toBe('Oak, Shelves')
  })
})

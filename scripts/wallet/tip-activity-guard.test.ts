// @vitest-environment happy-dom
/**
 * The tip history's account guard (#830): a read counts only when every row
 * belongs to the signed-in account, each read on its own, so a previous
 * account's cached rows never reach the list.
 */
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { useTipActivity } from '../../hooks/convex/useTipActivity'

const reads: Record<string, unknown[] | undefined> = {}
vi.mock('convex/react', () => ({
  useQuery: (ref: unknown) => reads[String(ref)],
}))
vi.mock('@/convex/_generated/api', () => {
  const ref = (path: string): unknown =>
    new Proxy(
      {},
      {
        get: (_, key) =>
          key === Symbol.toPrimitive || key === 'toString'
            ? () => path
            : ref(path ? `${path}.${String(key)}` : String(key)),
      }
    )
  return { api: ref('') }
})
vi.mock('@/components/providers/AuthContext', () => ({
  useAuth: () => ({
    user: { _id: 'me' },
    isAuthenticated: true,
    isLoading: false,
  }),
}))
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const row = (o: Record<string, unknown>) => ({
  _id: String(Math.random()),
  status: 'CONFIRMED',
  channel: 'direct',
  createdAt: 1,
  amountCents: 10,
  contractVersion: 'v2',
  stellarNetwork: 'TESTNET',
  sourceArticle: { title: 'An essay', slug: 'essay', authorUsername: 'w' },
  articleTitle: 'An essay',
  ...o,
})

function statusOf(): string {
  let status = ''
  function Probe() {
    status = useTipActivity().status
    return null
  }
  const root = createRoot(document.createElement('div'))
  act(() => root.render(createElement(Probe)))
  act(() => root.unmount())
  return status
}

beforeEach(() => {
  reads['tips.getUserSentTips'] = [row({ tipperId: 'me', authorId: 'w' })]
  reads['tips.getUserReceivedTips'] = [row({ tipperId: 'r', authorId: 'me' })]
  reads['highlightTips.getByTipper'] = []
  reads['highlightTips.getByAuthor'] = []
})

describe('useTipActivity account guard (#830)', () => {
  it("is ready when every read holds only this account's rows", () => {
    expect(statusOf()).toBe('ready')
  })

  it.each([
    ['tips.getUserSentTips', { tipperId: 'before', authorId: 'w' }],
    ['tips.getUserReceivedTips', { tipperId: 'r', authorId: 'before' }],
    ['highlightTips.getByTipper', { tipperId: 'before', authorId: 'w' }],
    ['highlightTips.getByAuthor', { tipperId: 'r', authorId: 'before' }],
  ])('waits while %s holds a previous account’s row', (read, owner) => {
    reads[read] = [row(owner)]
    expect(statusOf()).toBe('loading')
  })

  it('waits while one read has not answered, with no partial list', () => {
    reads['tips.getUserReceivedTips'] = undefined
    expect(statusOf()).toBe('loading')
  })
})

// @vitest-environment happy-dom
// An article that was unpublished or moved while the reader has it open: the
// island says so in place of the article. It writes out what the system's
// `EmptyState` draws, so that the article page does not load that component
// first. This holds the two to one HTML: a change of the component, or of
// the notice, is seen here.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const seen = vi.hoisted(() => ({
  view: null as null | { onStatus: (status: string) => void },
}))

vi.mock('@/components/read/LineEngine', () => ({ LineEngine: () => null }))
vi.mock('@/components/read/TipBar', () => ({ TipBar: () => null }))
vi.mock('@/components/read/liveTipLoader', () => ({
  loadLiveTip: () => Promise.resolve({ LiveTip: () => null }),
}))
vi.mock('@/components/read/LiveReads', () => ({
  ArticleViewRead: (props: { onStatus: (status: string) => void }) => {
    seen.view = props
    return null
  },
  KeptLinesRead: () => null,
}))
vi.mock('@/shell/balance', () => ({
  useBalanceReading: () => ({
    auth: 'signed-in',
    available: null,
    status: 'ready',
  }),
}))
vi.mock('@/hooks/passages/usePassageActions', () => ({
  usePassageActions: () => ({ keep: vi.fn(), remove: vi.fn() }),
}))
vi.mock('@/hooks/read/tippedLines', () => ({
  useTippedLines: () => ({ status: 'ready', lines: [] }),
}))
vi.mock('@/system/toast', () => ({ showToast: vi.fn() }))

import { ReaderIsland } from '@/components/read/ReaderIsland'
import { Button, type ButtonProps } from '@/system/components/Button'
import { EmptyState } from '@/system/components/EmptyState'

const ARTICLE = {
  id: 'k17a8bcd9efgh0jkmnpqrstvwxyz12345',
  slug: 'ledger',
  title: 'The Ledger',
  href: '/tomas/ledger',
  tippable: true,
  version: { updatedAt: 1, contentVersion: 1 },
  writer: {
    name: 'Tomás Reyes',
    firstName: 'Tomás',
    username: 'tomas',
    payTo: null,
  },
} as never
const FIRST = { control: true, known: true, offer: null } as never

const TITLE = 'This article is not here'
const BODY = 'It may have been unpublished or moved.'
const TO_TODAY: ButtonProps = {
  variant: 'primary',
  href: '/',
  children: 'Go to Today',
}
const toToday = () => createElement(Button, TO_TODAY)

const roots: Root[] = []
/** What an element draws, as HTML. */
async function drawn(element: React.ReactNode): Promise<HTMLElement> {
  const host = document.createElement('div')
  const root = createRoot(host)
  roots.push(root)
  await act(async () => {
    root.render(element)
  })
  return host
}

beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  seen.view = null
})
afterEach(() => {
  act(() => {
    for (const root of roots.splice(0)) root.unmount()
  })
})

describe('an article that is gone while the reader has it open', () => {
  it("the island's notice is what the system's empty state draws for the same title, body and button", async () => {
    const island = await drawn(
      createElement(ReaderIsland, { article: ARTICLE, tip: FIRST })
    )
    await act(() => vi.dynamicImportSettled())
    expect(island.innerHTML).not.toContain(TITLE)
    act(() => seen.view!.onStatus('gone'))

    const system = await drawn(
      createElement(EmptyState, {
        title: TITLE,
        body: BODY,
        action: toToday(),
      })
    )
    expect(system.innerHTML).toContain(TITLE)
    expect(system.innerHTML).toContain(BODY)
    expect(system.querySelector('a')?.getAttribute('href')).toBe('/')
    // Nothing else stands in the island then: the notice alone.
    expect(island.innerHTML).toBe(system.innerHTML)
  })

  it('the comparison sees one other word, and one other element', async () => {
    const system = await drawn(
      createElement(EmptyState, { title: TITLE, body: BODY, action: toToday() })
    )
    const otherWords = await drawn(
      createElement(EmptyState, {
        title: TITLE,
        body: `${BODY} `,
        action: toToday(),
      })
    )
    const asHeading = await drawn(
      createElement(EmptyState, {
        title: TITLE,
        body: BODY,
        action: toToday(),
        headingLevel: 2,
      })
    )
    expect(otherWords.innerHTML).not.toBe(system.innerHTML)
    expect(asHeading.innerHTML).not.toBe(system.innerHTML)
  })
})

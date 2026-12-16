// @vitest-environment happy-dom
// The reader island gives the tip bar and its live code the same target:
// the chosen line, or the line a tip is in flight for once the chosen line
// goes, until the bar lets it go.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const seen = vi.hoisted(() => ({
  engine: null as null | { onPassage: (line: unknown) => void },
  bar: null as null | {
    passage: unknown
    onHoldLine?: (line: unknown) => void
  },
  live: null as null | { passage: unknown },
}))

vi.mock('@/components/read/LineEngine', () => ({
  LineEngine: (props: { onPassage: (line: unknown) => void }) => {
    seen.engine = props
    return null
  },
}))
vi.mock('@/components/read/TipBar', () => ({
  TipBar: (props: typeof seen.bar) => {
    seen.bar = props
    return null
  },
}))
vi.mock('@/components/read/liveTipLoader', () => ({
  loadLiveTip: () =>
    Promise.resolve({
      LiveTip: (props: { passage: unknown }) => {
        seen.live = props
        return null
      },
    }),
}))
vi.mock('@/components/read/LiveReads', () => ({
  ArticleViewRead: () => null,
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
const LINE = { text: 'A line.', startOffset: 10, endOffset: 17, anchor: null }
const OTHER = { ...LINE, startOffset: 40, endOffset: 50 }

let root: Root
beforeEach(async () => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  seen.engine = seen.bar = seen.live = null
  root = createRoot(document.createElement('div'))
  await act(async () => {
    root.render(createElement(ReaderIsland, { article: ARTICLE, tip: FIRST }))
  })
  // The line engine is a part: it draws once its code is here.
  await act(() => vi.dynamicImportSettled())
})
afterEach(() => act(() => root.unmount()))

describe("the island's target for the bar and its live code", () => {
  it('the chosen line; then the held line once the chosen one goes; then none', () => {
    act(() => seen.engine!.onPassage(LINE))
    expect(seen.bar!.passage).toEqual(LINE)
    expect(seen.live!.passage).toEqual(LINE)
    // A tip is in flight for it, and the line stops being chosen.
    act(() => seen.bar!.onHoldLine!(LINE))
    act(() => seen.engine!.onPassage(null))
    expect(seen.bar!.passage).toEqual(LINE)
    expect(seen.live!.passage).toEqual(LINE)
    // The bar lets it go.
    act(() => seen.bar!.onHoldLine!(null))
    expect(seen.bar!.passage).toBeNull()
    expect(seen.live!.passage).toBeNull()
  })

  it('a line the reader chooses is followed, over a held one', () => {
    act(() => seen.bar!.onHoldLine!(LINE))
    act(() => seen.engine!.onPassage(OTHER))
    expect(seen.bar!.passage).toEqual(OTHER)
    expect(seen.live!.passage).toEqual(OTHER)
  })
})

// @vitest-environment happy-dom
// The island and a chosen line's Keep and Share, which load as a part
// (components/read/lineActsPart.ts): the part is asked for at the first
// sign of a choice in the text, and a press made before Keep's mutations
// are here (they come with the part) is carried out once when they are.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Mutations = {
  keep: (articleId: string, line: unknown) => Promise<string | null>
  remove: (id: string) => Promise<boolean>
}
const seen = vi.hoisted(() => ({
  engine: null as null | {
    onKeep: (line: unknown) => void
    onPassage: (line: unknown) => void
    kept: unknown[]
  },
  bar: null as null | {
    keepPending: boolean
    kept: boolean
    onKeepChange: (next: boolean) => void
    onKeepActions?: (actions: Mutations) => void
  },
  keptRead: null as null | { onLines: (lines: unknown[]) => void },
}))
// Each load of the part's file, settled by the test: here or failed.
const loads = vi.hoisted(() => ({
  count: 0,
  open: [] as ((here: boolean) => void)[],
}))

vi.mock('@/components/read/LineEngine', () => ({
  LineEngine: (props: typeof seen.engine) => {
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
vi.mock('@/components/read/lineActsLoader', () => ({
  loadLineActs: () => {
    loads.count++
    return new Promise((resolve, reject) =>
      loads.open.push((here) =>
        here ? resolve(() => null) : reject(new Error('not here (test)'))
      )
    )
  },
}))
vi.mock('@/components/read/liveTipLoader', () => ({
  loadLiveTip: () =>
    Promise.resolve({ LiveTip: () => null as unknown as never }),
}))
vi.mock('@/components/read/LiveReads', () => ({
  ArticleViewRead: () => null,
  KeptLinesRead: (props: typeof seen.keptRead) => {
    seen.keptRead = props
    return null
  },
}))
vi.mock('@/shell/balance', () => ({
  useBalanceReading: () => ({
    auth: 'signed-in',
    available: null,
    status: 'ready',
  }),
}))
vi.mock('@/hooks/read/tippedLines', () => ({
  useTippedLines: () => ({ status: 'ready', lines: [] }),
}))
vi.mock('@/system/toast', () => ({ showToast: vi.fn() }))

import { ReaderIsland } from '@/components/read/ReaderIsland'
import { showToast } from '@/system/toast'

const ARTICLE_ID = 'k17a8bcd9efgh0jkmnpqrstvwxyz12345'
const ARTICLE = {
  id: ARTICLE_ID,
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

/** Fails every load of the part's file still on its way. */
const failLoads = () =>
  act(async () => {
    for (const settle of loads.open.splice(0)) settle(false)
  })

let root: Root
let text: HTMLElement
beforeEach(async () => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  seen.engine = seen.bar = seen.keptRead = null
  vi.mocked(showToast).mockClear()
  text = document.createElement('div')
  text.id = 'read-body'
  document.body.append(text)
  root = createRoot(document.createElement('div'))
  await act(async () => {
    root.render(createElement(ReaderIsland, { article: ARTICLE, tip: FIRST }))
  })
  await act(() => vi.dynamicImportSettled())
  // Each case starts with the part's code not here and nothing on its way.
  await failLoads()
})
afterEach(() => {
  act(() => root.unmount())
  text.remove()
})

describe("a chosen line's Keep and Share in the island", () => {
  it('are asked for at a press or a selection starting in the text, and again at each after a failed load', async () => {
    const before = loads.count
    await act(async () => {
      text.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    })
    expect(loads.count).toBe(before + 1)
    await failLoads()
    await act(async () => {
      text.dispatchEvent(new Event('selectstart', { bubbles: true }))
    })
    expect(loads.count).toBe(before + 2)
    await failLoads()
    // A press outside the text is no sign of a choice.
    await act(async () => {
      document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    })
    expect(loads.count).toBe(before + 2)
  })

  it('each new chosen line asks again, by keys too, and a failed load with a line chosen is said once per failure', async () => {
    const said = () =>
      vi
        .mocked(showToast)
        .mock.calls.filter(([toast]) => /did not load/.test(toast.title))
    // A failure with no line chosen says nothing.
    expect(said()).toHaveLength(0)
    const before = loads.count
    // A line chosen with no press in the text (by keys): asked for.
    act(() => seen.engine!.onPassage(LINE))
    expect(loads.count).toBe(before + 1)
    await failLoads()
    expect(said()).toEqual([
      [
        {
          title:
            'Keep and Share did not load. Choose the line again to try again.',
          tone: 'failure',
        },
      ],
    ])
    // The same failure: nothing more while it lasts (the island draws
    // again for kept lines that answer).
    act(() => seen.keptRead!.onLines([]))
    expect(said()).toHaveLength(1)
    // The next line, by keys: asked again, and a new failure said once.
    act(() => seen.engine!.onPassage({ ...LINE, startOffset: 40 }))
    expect(loads.count).toBeGreaterThan(before + 1)
    await failLoads()
    expect(said()).toHaveLength(2)
  })

  it('a keep resumed after sign-in waits for their mutations, then keeps the line once', async () => {
    const keep = vi.fn(async () => 'h1')
    const remove = vi.fn(async () => true)
    act(() => seen.engine!.onKeep(LINE))
    // Saving shows at once; nothing is kept before the mutations are here.
    expect(seen.bar!.keepPending).toBe(true)
    expect(keep).not.toHaveBeenCalled()
    await act(async () => seen.bar!.onKeepActions!({ keep, remove }))
    expect(keep).toHaveBeenCalledTimes(1)
    expect(keep).toHaveBeenCalledWith(ARTICLE_ID, LINE)
    expect(seen.bar!.keepPending).toBe(false)
    // The same mutations again (a redraw): kept once only.
    await act(async () => seen.bar!.onKeepActions!({ keep, remove }))
    expect(keep).toHaveBeenCalledTimes(1)
  })

  it('a keep resumed after sign-in whose part does not load is said to have failed, once, and is not kept later', async () => {
    const keep = vi.fn(async () => 'h1')
    const remove = vi.fn(async () => true)
    act(() => seen.engine!.onKeep(LINE))
    expect(seen.bar!.keepPending).toBe(true)
    await failLoads()
    expect(seen.bar!.keepPending).toBe(false)
    expect(vi.mocked(showToast).mock.calls).toEqual([
      [{ title: 'That did not save. Try again.', tone: 'failure' }],
    ])
    // The code comes later, under another line: the old keep is forgotten.
    act(() => seen.engine!.onPassage({ ...LINE, startOffset: 40 }))
    await act(async () => seen.bar!.onKeepActions!({ keep, remove }))
    expect(keep).not.toHaveBeenCalled()
    expect(seen.bar!.keepPending).toBe(false)
    expect(vi.mocked(showToast)).toHaveBeenCalledTimes(1)
  })

  it('a Keep pressed before their mutations are here is carried out once they are', async () => {
    const keep = vi.fn(async () => 'h1')
    const remove = vi.fn(async () => true)
    act(() => seen.engine!.onPassage(LINE))
    act(() => seen.bar!.onKeepChange(true))
    expect(seen.bar!.keepPending).toBe(true)
    expect(keep).not.toHaveBeenCalled()
    await act(async () => seen.bar!.onKeepActions!({ keep, remove }))
    expect(keep).toHaveBeenCalledTimes(1)
    expect(keep).toHaveBeenCalledWith(ARTICLE_ID, LINE)
    expect(seen.bar!.keepPending).toBe(false)
    expect(seen.bar!.kept).toBe(true)
  })

  it('letting a line go, pressed before their mutations are here, is carried out once they are', async () => {
    const keep = vi.fn(async () => 'h2')
    const remove = vi.fn(async () => true)
    act(() => seen.keptRead!.onLines([{ ...LINE, id: 'h1', text: LINE.text }]))
    act(() => seen.engine!.onPassage(LINE))
    expect(seen.bar!.kept).toBe(true)
    act(() => seen.bar!.onKeepChange(false))
    expect(seen.bar!.keepPending).toBe(true)
    expect(remove).not.toHaveBeenCalled()
    await act(async () => seen.bar!.onKeepActions!({ keep, remove }))
    expect(remove).toHaveBeenCalledTimes(1)
    expect(remove).toHaveBeenCalledWith('h1')
    expect(keep).not.toHaveBeenCalled()
    expect(seen.bar!.keepPending).toBe(false)
    expect(seen.bar!.kept).toBe(false)
  })

  it('a line let go while its keep is on its way is still kept, once, and Saving ends', async () => {
    let answer: (id: string) => void = () => {}
    const keep = vi.fn(
      () => new Promise<string | null>((resolve) => (answer = resolve))
    )
    const remove = vi.fn(async () => true)
    await act(async () => seen.bar!.onKeepActions!({ keep, remove }))
    act(() => seen.engine!.onPassage(LINE))
    await act(async () => seen.bar!.onKeepChange(true))
    expect(keep).toHaveBeenCalledTimes(1)
    expect(seen.bar!.keepPending).toBe(true)
    // Let go before the server answers.
    act(() => seen.engine!.onPassage(null))
    await act(async () => answer('h1'))
    expect(keep).toHaveBeenCalledTimes(1)
    expect(seen.bar!.keepPending).toBe(false)
    expect(seen.engine!.kept).toEqual([
      {
        startOffset: LINE.startOffset,
        endOffset: LINE.endOffset,
        text: LINE.text,
        id: 'h1',
      },
    ])
  })
})

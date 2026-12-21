// @vitest-environment happy-dom
// The island and a chosen line's Keep and Share, which load as a part
// (components/read/lineActsPart.ts) and carry out Keep themselves with the
// island's Keep state: the part is asked for at the first sign of a choice
// and with each chosen line, a failed load is said once, and a keep resumed
// after sign-in is carried out once, by the part, when it is drawn.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LineKeep } from '@/components/read/LineActs'
import type { ToastInput } from '@/system/toast'

const seen = vi.hoisted(() => ({
  engine: null as null | {
    onKeep: (line: unknown) => void
    onPassage: (line: unknown) => void
    kept: unknown[]
  },
  bar: null as null | { keep: LineKeep },
  keptRead: null as null | { onLines: (lines: unknown[]) => void },
}))
// Each load of the part's file, settled by the test: here or failed.
const loads = vi.hoisted(() => ({
  count: 0,
  open: [] as ((here: boolean) => void)[],
}))
// Keep's mutations, as the part sets them up.
const mutations = vi.hoisted(() => ({
  keep: vi.fn<(articleId: string, line: unknown) => Promise<string | null>>(),
  remove: vi.fn<(id: string) => Promise<boolean>>(),
}))
const toast = vi.hoisted(() => ({
  show: vi.fn<(said: ToastInput) => number>(),
}))

vi.mock('@/components/read/LineEngine', () => ({
  LineEngine: (props: typeof seen.engine) => {
    seen.engine = props
    return null
  },
}))
// The bar draws the part as the tip bar does, for the chosen line.
vi.mock('@/components/read/TipBar', async () => {
  const { createElement } = await import('react')
  const { LineActsPart } = await import('@/components/read/lineActsPart')
  return {
    TipBar: (props: { article: unknown; passage: unknown; keep: LineKeep }) => {
      seen.bar = props
      return props.passage
        ? createElement(LineActsPart.Part, {
            article: props.article as never,
            line: props.passage as never,
            share: false,
            keep: props.keep,
            signIn: null,
          })
        : null
    },
  }
})
vi.mock('@/components/read/lineActsLoader', () => ({
  loadLineActs: () => {
    loads.count++
    return new Promise((resolve, reject) =>
      loads.open.push((here) =>
        here
          ? import('@/components/read/LineActs').then((module) =>
              resolve(module.LineActs)
            )
          : reject(new Error('not here (test)'))
      )
    )
  },
}))
vi.mock('@/hooks/passages/usePassageActions', () => ({
  usePassageActions: () => mutations,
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
vi.mock('@/system/toast', () => ({ showToast: toast.show }))

import { ReaderIsland } from '@/components/read/ReaderIsland'
import { LineActsPart } from '@/components/read/lineActsPart'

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
const KEPT = {
  startOffset: LINE.startOffset,
  endOffset: LINE.endOffset,
  text: LINE.text,
  id: 'h1',
}

/** Fails every load of the part's file still on its way. */
const failLoads = () =>
  act(async () => {
    for (const settle of loads.open.splice(0)) settle(false)
  })
/** Fails the part's loads until it is failed: while it is drawn, a
 * failed load is tried again after each wait (fake timers). */
const failDrawn = async () => {
  for (;;) {
    await failLoads()
    if (LineActsPart.status() === 'failed') return
    await act(async () => {
      vi.advanceTimersByTime(5000)
    })
  }
}
const fakeTimers = () =>
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
/** Lets every load of the part's file on its way come. */
const letLoads = async () => {
  await act(async () => {
    for (const settle of loads.open.splice(0)) settle(true)
    await vi.dynamicImportSettled()
  })
  await vi.waitFor(() => expect(LineActsPart.status()).toBe('ready'))
  await act(async () => {})
}
const keepButton = () => host.querySelector<HTMLButtonElement>('.qt-keep')
const press = () => act(async () => keepButton()!.click())
const failures = () =>
  toast.show.mock.calls.filter(
    ([said]: [ToastInput]) => said.tone === 'failure'
  )

let root: Root
let host: HTMLElement
let text: HTMLElement
beforeEach(async () => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  seen.engine = seen.bar = seen.keptRead = null
  toast.show.mockClear()
  mutations.keep.mockReset().mockResolvedValue('h1')
  mutations.remove.mockReset().mockResolvedValue(true)
  text = document.createElement('div')
  text.id = 'read-body'
  host = document.createElement('div')
  document.body.append(text, host)
  root = createRoot(host)
  await act(async () => {
    root.render(createElement(ReaderIsland, { article: ARTICLE, tip: FIRST }))
  })
  await act(() => vi.dynamicImportSettled())
  // Each case starts with nothing on its way: before the part's code is
  // here, a case starts with it not here.
  await failLoads()
})
afterEach(() => {
  vi.useRealTimers()
  act(() => root.unmount())
  text.remove()
  host.remove()
})

// In order: the part's code stays once it is here, so the cases where it
// does not come run first.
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
    // No line was chosen: nothing is said.
    expect(failures()).toHaveLength(0)
  })

  it('each new chosen line asks again, by keys too, and a failed load with a line chosen is said once per failure, with Try again', async () => {
    fakeTimers()
    let before = loads.count
    // A line chosen with no press in the text (by keys): asked for.
    act(() => seen.engine!.onPassage(LINE))
    expect(loads.count).toBe(before + 1)
    // Before the code is here the row has no Keep: nothing to press.
    expect(keepButton()).toBeNull()
    await failDrawn()
    expect(failures()).toEqual([
      [
        {
          title: 'This did not load.',
          tone: 'failure',
          action: { label: 'Try again', onAction: LineActsPart.preload },
        },
      ],
    ])
    // The same failure: nothing more while it lasts (the island draws
    // again for kept lines that answer).
    act(() => seen.keptRead!.onLines([]))
    expect(failures()).toHaveLength(1)
    // Try again asks again, and its failure is said once.
    before = loads.count
    await act(async () => failures()[0]![0].action!.onAction())
    expect(loads.count).toBe(before + 1)
    await failDrawn()
    expect(failures()).toHaveLength(2)
    // The next line, by keys: asked again, and a new failure said once.
    before = loads.count
    act(() => seen.engine!.onPassage({ ...LINE, startOffset: 40 }))
    expect(loads.count).toBe(before + 1)
    await failDrawn()
    expect(failures()).toHaveLength(3)
    expect(mutations.keep).not.toHaveBeenCalled()
  })

  it('a keep resumed after sign-in whose part does not load is said to have failed, once, and is not kept later', async () => {
    fakeTimers()
    // The engine chooses the line again and resumes the keep.
    act(() => seen.engine!.onPassage(LINE))
    act(() => seen.engine!.onKeep(LINE))
    expect(seen.bar!.keep.resumed).toEqual(LINE)
    await failDrawn()
    expect(failures()).toHaveLength(1)
    // Forgotten: it never lands later.
    expect(seen.bar!.keep.resumed).toBeNull()
    expect(seen.bar!.keep.pending).toBe(false)
    // The code comes later, under another line: the old keep is not kept.
    vi.useRealTimers()
    act(() => seen.engine!.onPassage({ ...LINE, startOffset: 40 }))
    await letLoads()
    expect(keepButton()).not.toBeNull()
    expect(mutations.keep).not.toHaveBeenCalled()
    expect(failures()).toHaveLength(1)
  })

  it('a keep resumed after sign-in waits for the part to be drawn for its line, then is carried out by it, once', async () => {
    let answer: (id: string) => void = () => {}
    mutations.keep.mockImplementation(
      () => new Promise((resolve) => (answer = resolve))
    )
    // The code is here (the case before let it come); no line is drawn yet.
    expect(LineActsPart.status()).toBe('ready')
    act(() => seen.engine!.onKeep(LINE))
    expect(seen.bar!.keep.resumed).toEqual(LINE)
    expect(mutations.keep).not.toHaveBeenCalled()
    // Drawn for the line: the part keeps it, Saving shows, and the
    // island's waiting keep is taken.
    act(() => seen.engine!.onPassage(LINE))
    expect(mutations.keep).toHaveBeenCalledTimes(1)
    expect(mutations.keep).toHaveBeenCalledWith(ARTICLE_ID, LINE)
    expect(keepButton()!.getAttribute('aria-busy')).toBe('true')
    expect(seen.bar!.keep.resumed).toBeNull()
    await act(async () => answer('h1'))
    expect(seen.bar!.keep.pending).toBe(false)
    expect(keepButton()!.getAttribute('aria-pressed')).toBe('true')
    expect(seen.engine!.kept).toEqual([KEPT])
    // A redraw (kept lines answer, the same line chosen again): kept once.
    act(() => seen.keptRead!.onLines([KEPT]))
    act(() => seen.engine!.onPassage({ ...LINE }))
    expect(mutations.keep).toHaveBeenCalledTimes(1)
  })

  it('Keep keeps the chosen line with its mutations, Saving until the server answers', async () => {
    let answer: (id: string) => void = () => {}
    mutations.keep.mockImplementation(
      () => new Promise((resolve) => (answer = resolve))
    )
    act(() => seen.engine!.onPassage(LINE))
    expect(keepButton()!.getAttribute('aria-pressed')).toBe('false')
    await press()
    expect(mutations.keep).toHaveBeenCalledTimes(1)
    expect(mutations.keep).toHaveBeenCalledWith(ARTICLE_ID, LINE)
    expect(keepButton()!.getAttribute('aria-busy')).toBe('true')
    // A press while saving waits.
    await press()
    expect(mutations.keep).toHaveBeenCalledTimes(1)
    await act(async () => answer('h1'))
    expect(keepButton()!.getAttribute('aria-busy')).toBeNull()
    expect(keepButton()!.getAttribute('aria-pressed')).toBe('true')
    expect(seen.engine!.kept).toEqual([KEPT])
  })

  it('letting a kept line go removes its highlight', async () => {
    act(() => seen.keptRead!.onLines([KEPT]))
    act(() => seen.engine!.onPassage(LINE))
    expect(keepButton()!.getAttribute('aria-pressed')).toBe('true')
    await press()
    expect(mutations.remove).toHaveBeenCalledTimes(1)
    expect(mutations.remove).toHaveBeenCalledWith('h1')
    expect(mutations.keep).not.toHaveBeenCalled()
    expect(keepButton()!.getAttribute('aria-pressed')).toBe('false')
    expect(seen.bar!.keep.pending).toBe(false)
    expect(seen.engine!.kept).toEqual([])
  })

  it('a line let go while its keep is on its way is still kept, once; chosen again, it shows Saving until the answer', async () => {
    let answer: (id: string) => void = () => {}
    mutations.keep.mockImplementation(
      () => new Promise((resolve) => (answer = resolve))
    )
    act(() => seen.engine!.onPassage(LINE))
    await press()
    expect(mutations.keep).toHaveBeenCalledTimes(1)
    // Let go before the server answers: the part leaves with the line.
    act(() => seen.engine!.onPassage(null))
    expect(keepButton()).toBeNull()
    expect(seen.bar!.keep.pending).toBe(true)
    // Chosen again: still saving, and a press waits.
    act(() => seen.engine!.onPassage({ ...LINE }))
    expect(keepButton()!.getAttribute('aria-busy')).toBe('true')
    await press()
    expect(mutations.keep).toHaveBeenCalledTimes(1)
    act(() => seen.engine!.onPassage(null))
    await act(async () => answer('h1'))
    expect(mutations.keep).toHaveBeenCalledTimes(1)
    expect(seen.bar!.keep.pending).toBe(false)
    expect(seen.engine!.kept).toEqual([KEPT])
  })
})

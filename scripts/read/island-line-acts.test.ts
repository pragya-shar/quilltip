// @vitest-environment happy-dom
// The island and a chosen line's Keep and Share, which load as a part
// (components/read/lineActsPart.ts) and carry out Keep themselves with the
// island's Keep state: the part is asked for at the first sign of a choice
// and with each chosen line, a failed load is said once, and a keep resumed
// after sign-in is carried out once, for its own line only. Each case has
// its own copy of the modules (the part's code not here yet) and runs
// under strict mode, as the app does in development.
import { StrictMode, act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LineKeep } from '@/components/read/LineActs'
import type { ToastInput } from '@/system/toast'

const seen = vi.hoisted(() => ({
  engine: null as null | {
    onKeep: (line: unknown, forAccount: string) => void
    onPassage: (line: unknown) => void
    kept: unknown[]
  },
  bar: null as null | {
    keep: LineKeep
    onHoldLine?: (line: unknown) => void
  },
  keptRead: null as null | { onLines: (lines: unknown[]) => void },
  // The case's own copy of the part, which the bar draws.
  part: null as null | {
    Part: (props: Record<string, unknown>) => unknown
  },
}))
// Each load of the part's file, settled by the test: here or failed.
const loads = vi.hoisted(() => ({
  count: 0,
  open: [] as ((here: boolean) => void)[],
}))
// Keep's mutations, as the part sets them up.
const mutations = vi.hoisted(() => ({
  keep: vi.fn<
    (
      articleId: string,
      line: unknown,
      options?: unknown
    ) => Promise<string | null>
  >(),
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
  return {
    TipBar: (props: {
      article: unknown
      passage: unknown
      keep: LineKeep
      onHoldLine?: (line: unknown) => void
    }) => {
      seen.bar = props
      return props.passage
        ? createElement(seen.part!.Part as never, {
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

let ReaderIsland: typeof import('@/components/read/ReaderIsland').ReaderIsland
let LineActsPart: typeof import('@/components/read/lineActsPart').LineActsPart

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
const OTHER = { ...LINE, text: 'Another line.', startOffset: 40, endOffset: 53 }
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
/** The most rounds a helper goes before it fails its case. A drawn part is
 * failed after its first load and one more for each wait. */
const ROUNDS = 10
/** The part's state, for a failed helper's message. */
const partState = () =>
  `status ${LineActsPart.status()}, ` +
  `${loads.open.length} of ${loads.count} loads on their way`
/** Fails the part's loads until it is failed: while it is drawn, a
 * failed load is tried again after each wait (fake timers). A part that
 * is not failed after `ROUNDS` is not drawn, or its draws did not run:
 * the case fails with the part's state. */
const failDrawn = async () => {
  for (let round = 0; round < ROUNDS; round++) {
    await failLoads()
    if (LineActsPart.status() === 'failed') return
    await act(async () => {
      vi.advanceTimersByTime(5000)
    })
  }
  throw new Error(`The part did not fail: ${partState()}.`)
}
const fakeTimers = () =>
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
/** Lets every load of the part's file on its way come, until it is here.
 * Each round's `act` is awaited to its end. A wait that gave up on an
 * `act` still waiting for the file would leave it open into the next case,
 * and no draw of that case would run. */
const letLoads = async () => {
  for (let round = 0; LineActsPart.status() !== 'ready'; round++) {
    if (round === ROUNDS)
      throw new Error(`The part's code did not come: ${partState()}.`)
    await act(async () => {
      for (const settle of loads.open.splice(0)) settle(true)
      await vi.dynamicImportSettled()
    })
  }
  await act(async () => {})
}
/** The part's code here before the case chooses a line. */
const partHere = async () => {
  act(() => LineActsPart.preload())
  await letLoads()
}
const keepButton = () => host.querySelector<HTMLButtonElement>('.qt-keep')
const press = () => act(async () => keepButton()!.click())
const failures = () =>
  toast.show.mock.calls.filter(
    ([said]: [ToastInput]) => said.tone === 'failure'
  )
/** A server answer held until the case gives it. */
const heldKeep = () => {
  let answer: (id: string) => void = () => {}
  mutations.keep.mockImplementation(
    () => new Promise((resolve) => (answer = resolve))
  )
  return (id: string) => act(async () => answer(id))
}

let root: Root
let host: HTMLElement
let text: HTMLElement
beforeEach(async () => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  vi.resetModules()
  ;({ ReaderIsland } = await import('@/components/read/ReaderIsland'))
  ;({ LineActsPart } = await import('@/components/read/lineActsPart'))
  // The part's file is read here, outside `act` and within the hook's own
  // limit, so that no `act` of a case waits for a file read for the first
  // time. The part is not told: its load is still the case's to settle.
  await import('@/components/read/LineActs')
  seen.part = LineActsPart as never
  seen.engine = seen.bar = seen.keptRead = null
  loads.open.splice(0)
  toast.show.mockClear()
  mutations.keep.mockReset().mockResolvedValue('h1')
  mutations.remove.mockReset().mockResolvedValue(true)
  text = document.createElement('div')
  text.id = 'read-body'
  host = document.createElement('div')
  document.body.append(text, host)
  root = createRoot(host)
  await act(async () => {
    root.render(
      createElement(
        StrictMode,
        null,
        createElement(ReaderIsland, { article: ARTICLE, tip: FIRST })
      )
    )
  })
  await act(() => vi.dynamicImportSettled())
  // Each case starts with the part's code not here and nothing on its way.
  await failLoads()
  expect(LineActsPart.status()).not.toBe('ready')
})
afterEach(() => {
  vi.useRealTimers()
  act(() => root.unmount())
  text.remove()
  host.remove()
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
    // No line was chosen: nothing is said.
    expect(failures()).toHaveLength(0)
  })

  it('each new chosen line asks again, by keys too', async () => {
    fakeTimers()
    let before = loads.count
    // A line chosen with no press in the text (by keys): asked for.
    act(() => seen.engine!.onPassage(LINE))
    expect(loads.count).toBe(before + 1)
    // Before the code is here the row has no Keep: nothing to press.
    expect(keepButton()).toBeNull()
    await failDrawn()
    // The next line, by keys, while the row stays drawn: asked again.
    before = loads.count
    act(() => seen.engine!.onPassage(OTHER))
    expect(loads.count).toBe(before + 1)
    vi.useRealTimers()
    await letLoads()
    expect(keepButton()).not.toBeNull()
  })

  it('a failed load with a line chosen is said once per failure, with Try again, which brings them', async () => {
    fakeTimers()
    act(() => seen.engine!.onPassage(LINE))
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
    // Try again asks again; a new failure is said once more.
    const before = loads.count
    await act(async () => failures()[0]![0].action!.onAction())
    expect(loads.count).toBe(before + 1)
    await failDrawn()
    expect(failures()).toHaveLength(2)
    // Try again once more, and the code comes: Keep for the line.
    await act(async () => failures()[1]![0].action!.onAction())
    vi.useRealTimers()
    await letLoads()
    expect(keepButton()!.getAttribute('aria-pressed')).toBe('false')
    expect(failures()).toHaveLength(2)
    expect(mutations.keep).not.toHaveBeenCalled()
  })

  it('a keep resumed after sign-in waits through a failed load, and Try again keeps its line, once', async () => {
    fakeTimers()
    act(() => seen.engine!.onPassage(LINE))
    act(() => seen.engine!.onKeep(LINE, 'u1'))
    await failDrawn()
    expect(failures()).toHaveLength(1)
    // Still waiting for its line: nothing kept, nothing dropped.
    expect(seen.bar!.keep.resumed).toEqual({ line: LINE, forAccount: 'u1' })
    expect(mutations.keep).not.toHaveBeenCalled()
    await act(async () => failures()[0]![0].action!.onAction())
    vi.useRealTimers()
    const answer = heldKeep()
    await letLoads()
    expect(mutations.keep).toHaveBeenCalledTimes(1)
    expect(mutations.keep).toHaveBeenCalledWith(ARTICLE_ID, LINE, {
      forAccount: 'u1',
      quietOnWrongAccount: true,
    })
    expect(keepButton()!.getAttribute('aria-busy')).toBe('true')
    expect(seen.bar!.keep.resumed).toBeNull()
    await answer('h1')
    expect(keepButton()!.getAttribute('aria-pressed')).toBe('true')
    expect(seen.engine!.kept).toEqual([KEPT])
    expect(mutations.keep).toHaveBeenCalledTimes(1)
  })

  it('a keep resumed for a line the reader left for another waits, lands nowhere else, and is kept once when its line is chosen again', async () => {
    act(() => seen.engine!.onPassage(LINE))
    act(() => seen.engine!.onKeep(LINE, 'u1'))
    // Let go and another line chosen before the code comes.
    act(() => seen.engine!.onPassage(null))
    act(() => seen.engine!.onPassage(OTHER))
    await letLoads()
    expect(keepButton()!.getAttribute('aria-busy')).toBeNull()
    expect(keepButton()!.getAttribute('aria-pressed')).toBe('false')
    expect(mutations.keep).not.toHaveBeenCalled()
    expect(seen.bar!.keep.resumed).toEqual({ line: LINE, forAccount: 'u1' })
    // Back on its line: the keep the reader asked for, once.
    act(() => seen.engine!.onPassage(LINE))
    expect(mutations.keep).toHaveBeenCalledTimes(1)
    expect(mutations.keep).toHaveBeenCalledWith(ARTICLE_ID, LINE, {
      forAccount: 'u1',
      quietOnWrongAccount: true,
    })
    expect(seen.bar!.keep.resumed).toBeNull()
    act(() => seen.engine!.onPassage(OTHER))
    act(() => seen.engine!.onPassage({ ...LINE }))
    expect(mutations.keep).toHaveBeenCalledTimes(1)
  })

  it('a keep resumed while the reader has another line chosen (the engine tells its line one draw later) keeps its line, once', async () => {
    await partHere()
    act(() => seen.engine!.onPassage(OTHER))
    // The engine resumes the keep for its line while the bar still draws
    // the other line, and tells the island the new line next.
    act(() => seen.engine!.onKeep(LINE, 'u1'))
    expect(mutations.keep).not.toHaveBeenCalled()
    expect(keepButton()!.getAttribute('aria-busy')).toBeNull()
    act(() => seen.engine!.onPassage(LINE))
    expect(mutations.keep).toHaveBeenCalledTimes(1)
    expect(mutations.keep).toHaveBeenCalledWith(ARTICLE_ID, LINE, {
      forAccount: 'u1',
      quietOnWrongAccount: true,
    })
    expect(keepButton()!.getAttribute('aria-busy')).toBe('true')
  })

  it('a keep resumed for a line waits for a save already under way, then keeps its line once, with one row', async () => {
    // Each keep's answer held until the case gives it, in order.
    const answers: ((id: string) => void)[] = []
    mutations.keep.mockImplementation(
      () => new Promise((resolve) => answers.push(resolve))
    )
    const answer = (at: number, id: string) => act(async () => answers[at]!(id))
    const keptLine = () =>
      mutations.keep.mock.calls.filter(([, at]) => at === LINE)
    await partHere()
    act(() => seen.engine!.onPassage(OTHER))
    act(() => seen.engine!.onKeep(LINE, 'u1'))
    // The reader keeps the other line, then chooses the resumed keep's
    // line before that save answers: the resumed keep waits for it.
    await press()
    expect(mutations.keep).toHaveBeenCalledTimes(1)
    expect(mutations.keep).toHaveBeenCalledWith(ARTICLE_ID, OTHER, {
      forAccount: undefined,
      quietOnWrongAccount: false,
    })
    act(() => seen.engine!.onPassage(LINE))
    expect(keptLine()).toHaveLength(0)
    expect(keepButton()!.getAttribute('aria-busy')).toBe('true')
    await answer(0, 'h2')
    expect(keptLine()).toHaveLength(1)
    expect(seen.bar!.keep.resumed).toBeNull()
    // Saving until its own answer: a press waits.
    expect(keepButton()!.getAttribute('aria-busy')).toBe('true')
    await press()
    expect(keptLine()).toHaveLength(1)
    await answer(1, 'h1')
    expect(keepButton()!.getAttribute('aria-pressed')).toBe('true')
    expect(mutations.keep).toHaveBeenCalledTimes(2)
    expect(seen.engine!.kept).toEqual([
      {
        startOffset: OTHER.startOffset,
        endOffset: OTHER.endOffset,
        text: OTHER.text,
        id: 'h2',
      },
      KEPT,
    ])
  })

  it('a keep resumed while a held tip keeps the bar on its line keeps its own line, once, when the hold lifts', async () => {
    await partHere()
    const HELD = {
      ...LINE,
      text: 'A held line.',
      startOffset: 60,
      endOffset: 72,
    }
    // A tip held for a line: the bar's target stays that line.
    act(() => seen.bar!.onHoldLine!(HELD))
    expect(keepButton()).not.toBeNull()
    act(() => seen.engine!.onKeep(LINE, 'u1'))
    expect(mutations.keep).not.toHaveBeenCalled()
    // The hold lifts and the engine's line reaches the island.
    act(() => seen.bar!.onHoldLine!(null))
    act(() => seen.engine!.onPassage(LINE))
    expect(mutations.keep).toHaveBeenCalledTimes(1)
    expect(mutations.keep).toHaveBeenCalledWith(ARTICLE_ID, LINE, {
      forAccount: 'u1',
      quietOnWrongAccount: true,
    })
  })

  it('a keep resumed after sign-in is carried out once for its line, through a redraw and a part drawn anew', async () => {
    const answer = heldKeep()
    await partHere()
    act(() => seen.engine!.onKeep(LINE, 'u1'))
    expect(mutations.keep).not.toHaveBeenCalled()
    // Drawn for its line: kept once, Saving shows, the waiting keep taken.
    act(() => seen.engine!.onPassage(LINE))
    expect(mutations.keep).toHaveBeenCalledTimes(1)
    expect(mutations.keep).toHaveBeenCalledWith(ARTICLE_ID, LINE, {
      forAccount: 'u1',
      quietOnWrongAccount: true,
    })
    expect(keepButton()!.getAttribute('aria-busy')).toBe('true')
    expect(seen.bar!.keep.resumed).toBeNull()
    // A redraw, then the line let go and chosen again (the part drawn
    // anew) while the server has not answered: still one keep, and Saving.
    act(() => seen.keptRead!.onLines([]))
    act(() => seen.engine!.onPassage(null))
    act(() => seen.engine!.onPassage({ ...LINE }))
    expect(keepButton()!.getAttribute('aria-busy')).toBe('true')
    await answer('h1')
    expect(seen.bar!.keep.pending).toBe(false)
    expect(keepButton()!.getAttribute('aria-pressed')).toBe('true')
    expect(seen.engine!.kept).toEqual([KEPT])
    expect(mutations.keep).toHaveBeenCalledTimes(1)
  })

  it('Keep keeps the chosen line with its mutations, Saving until the server answers', async () => {
    const answer = heldKeep()
    await partHere()
    act(() => seen.engine!.onPassage(LINE))
    expect(keepButton()!.getAttribute('aria-pressed')).toBe('false')
    await press()
    expect(mutations.keep).toHaveBeenCalledTimes(1)
    expect(mutations.keep).toHaveBeenCalledWith(ARTICLE_ID, LINE, {
      forAccount: undefined,
      quietOnWrongAccount: false,
    })
    expect(keepButton()!.getAttribute('aria-busy')).toBe('true')
    // A press while saving waits.
    await press()
    expect(mutations.keep).toHaveBeenCalledTimes(1)
    await answer('h1')
    expect(keepButton()!.getAttribute('aria-busy')).toBeNull()
    expect(keepButton()!.getAttribute('aria-pressed')).toBe('true')
    expect(seen.engine!.kept).toEqual([KEPT])
  })

  it('letting a kept line go removes its highlight', async () => {
    await partHere()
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
    const answer = heldKeep()
    await partHere()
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
    await answer('h1')
    expect(mutations.keep).toHaveBeenCalledTimes(1)
    expect(seen.bar!.keep.pending).toBe(false)
    expect(seen.engine!.kept).toEqual([KEPT])
  })
})

// @vitest-environment happy-dom
/**
 * The modal history's steps are out of the first load
 * (system/modalHistorySteps.ts); the shell's listener (system/modalHistory.ts)
 * loads them when the page is on a modal's entry with no modal open. When
 * they arrive they start from the entry the browser is on then, never from
 * one it has left. useModal imports them, so a modal opening has them in
 * the same task.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Light = typeof import('@/system/modalHistory')
type Steps = typeof import('@/system/modalHistorySteps')

/** The steps' code, counted, held until the test lets it arrive, or
 * refused. A word given before a load is asked for holds for it, and for
 * every later load. `useModal()` is useModal's static import: the same
 * module, here at once, while the page's own load stays held. */
function stepsCode() {
  let word: 'arrive' | 'refuse' | null = null
  const waiting: { resolve: () => void; reject: (error: Error) => void }[] = []
  const answer = () => {
    if (!word) return
    for (const load of waiting.splice(0))
      if (word === 'arrive') load.resolve()
      else load.reject(new Error('chunk did not load'))
  }
  let real: Promise<Steps> | null = null
  const steps = () =>
    (real ??= vi.importActual<Steps>('@/system/modalHistorySteps'))
  const code = {
    asked: 0,
    // Loads the page's own import has been answered for.
    answered: 0,
    useModal: steps,
    arrive: () => {
      word = 'arrive'
      answer()
    },
    refuse: () => {
      word = 'refuse'
      answer()
    },
  }
  vi.doMock('@/system/modalHistorySteps', async () => {
    code.asked += 1
    await new Promise<void>((resolve, reject) => {
      waiting.push({ resolve, reject })
      answer()
    })
    code.answered += 1
    return steps()
  })
  return code
}

// Each test's module copies add their own window listeners: taken away after.
const added: [string, EventListenerOrEventListenerObject][] = []
const realAdd = window.addEventListener.bind(window)
let back: ReturnType<typeof vi.fn>

beforeEach(() => {
  vi.resetModules()
  window.addEventListener = ((
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions
  ) => {
    added.push([type, listener])
    realAdd(type, listener, options)
  }) as typeof window.addEventListener
  window.history.replaceState(null, '', '/article')
  back = vi.fn()
  window.history.back = back as unknown as History['back']
})

afterEach(() => {
  for (const [type, listener] of added.splice(0))
    window.removeEventListener(type, listener)
  window.addEventListener = realAdd as typeof window.addEventListener
  vi.doUnmock('@/system/modalHistorySteps')
})

const light = (): Promise<Light> => import('@/system/modalHistory')
/** Lets settled imports through. */
const flush = () => new Promise((resolve) => setTimeout(resolve, 20))
/** The code the page asked for arrives, and the page has it. On a busy
 * machine its first import takes longer than any fixed wait. */
async function arrives(code: ReturnType<typeof stepsCode>) {
  code.arrive()
  await vi.waitFor(() => expect(code.answered).toBe(1), { timeout: 4000 })
  await code.useModal()
  await flush()
}
/** Back or Forward lands on `state` at `path`. */
function land(state: unknown, path = '/article') {
  window.history.replaceState(state, '', path)
  window.dispatchEvent(new PopStateEvent('popstate', { state }))
}
const here = () => window.history.state as Record<string, unknown> | null

describe('with no modal open', () => {
  it('a page loaded on a page entry, then Back and Forward between page entries: nothing loads', async () => {
    const code = stepsCode()
    const { watchModalHistory, loadedModalHistory } = await light()
    watchModalHistory()
    land(null, '/shelf')
    land({ other: 1 }, '/article')
    window.dispatchEvent(
      new PageTransitionEvent('pageshow', { persisted: true })
    )
    await flush()
    expect({
      asked: code.asked,
      loaded: loadedModalHistory(),
      backs: back.mock.calls.length,
    }).toEqual({ asked: 0, loaded: null, backs: 0 })
  })

  it('a page loaded on an open modal entry loads the steps, which mark it closed', async () => {
    window.history.replaceState({ qtModal: 1 }, '')
    const code = stepsCode()
    const { watchModalHistory, loadedModalHistory } = await light()
    watchModalHistory()
    const before = { ...here() }
    await arrives(code)
    expect({
      asked: code.asked,
      before,
      after: here(),
      loaded: loadedModalHistory() !== null,
    }).toEqual({
      asked: 1,
      before: { qtModal: 1 },
      after: { qtModal: 1, qtModalClosed: true },
      loaded: true,
    })
  })

  it("Back onto a modal's entry loads the steps, which step over it once they are here", async () => {
    const code = stepsCode()
    const { watchModalHistory } = await light()
    watchModalHistory()
    land({ qtModal: 1, qtModalClosed: true })
    await flush()
    const waiting = back.mock.calls.length
    await arrives(code)
    expect({
      asked: code.asked,
      waiting,
      backs: back.mock.calls.length,
    }).toEqual({ asked: 1, waiting: 0, backs: 1 })
  })

  it('two Backs while the steps load, the last onto a closed entry: one step, from that entry', async () => {
    // A page loaded on a closed sheet's entry.
    window.history.replaceState(
      { qtModal: 1, qtModalClosed: true },
      '',
      '/sheets'
    )
    const code = stepsCode()
    const { watchModalHistory } = await light()
    watchModalHistory()
    // A page pushed over it, then two Backs: onto that page's entry, then
    // onto the closed sheet's, where the browser is when they arrive.
    land(null, '/sheets/next')
    land({ qtModal: 1, qtModalClosed: true }, '/sheets')
    await arrives(code)
    const { modalHistory } =
      (await import('@/system/modalHistorySteps')) as Steps
    // The steps' own Back lands later: theirs, so it steps no further.
    land(null, '/sheets')
    await flush()
    expect({
      backs: back.mock.calls.length,
      entry: here(),
      steps: modalHistory() !== null,
    }).toEqual({ backs: 1, entry: null, steps: true })
  })

  it('Back onto a closed entry, then Back onto the page under it, while the steps load: no step when they arrive', async () => {
    const code = stepsCode()
    const { watchModalHistory } = await light()
    watchModalHistory()
    land({ qtModal: 1, qtModalClosed: true })
    land(null)
    await arrives(code)
    expect({ asked: code.asked, backs: back.mock.calls.length }).toEqual({
      asked: 1,
      backs: 0,
    })
  })

  it('a page loaded on a second open entry, then Back twice to the page while the steps load: no step', async () => {
    window.history.replaceState({ qtModal: 2 }, '')
    const code = stepsCode()
    const { watchModalHistory } = await light()
    watchModalHistory()
    land({ qtModal: 1 })
    land(null)
    await arrives(code)
    expect({
      asked: code.asked,
      backs: back.mock.calls.length,
      entry: here(),
    }).toEqual({ asked: 1, backs: 0, entry: null })
  })

  it('Back onto a closed entry, then a link to another page, while the steps load: no step off that page', async () => {
    const code = stepsCode()
    const { watchModalHistory } = await light()
    watchModalHistory()
    land({ qtModal: 1, qtModalClosed: true })
    // A link: a new entry, and no popstate.
    window.history.pushState(null, '', '/shelf')
    await arrives(code)
    expect({
      backs: back.mock.calls.length,
      path: window.location.pathname,
    }).toEqual({ backs: 0, path: '/shelf' })
  })

  it('a refused load: Back stays the browser’s own, nothing is unhandled, and the next modal entry asks again', async () => {
    const code = stepsCode()
    const { watchModalHistory, loadedModalHistory } = await light()
    watchModalHistory()
    const unhandled: unknown[] = []
    const take = (reason: unknown) => unhandled.push(reason)
    process.on('unhandledRejection', take)
    try {
      land({ qtModal: 1, qtModalClosed: true })
      code.refuse()
      await vi.waitFor(() => expect(code.asked).toBe(1), { timeout: 4000 })
      await flush()
      const refused = {
        backs: back.mock.calls.length,
        loaded: loadedModalHistory(),
      }
      land({ qtModal: 2, qtModalClosed: true })
      await vi.waitFor(() => expect(code.asked).toBe(2), { timeout: 4000 })
      await flush()
      expect({ refused, unhandled, asked: code.asked }).toEqual({
        refused: { backs: 0, loaded: null },
        unhandled: [],
        asked: 2,
      })
    } finally {
      process.off('unhandledRejection', take)
    }
  })
})

describe('a modal that opens', () => {
  it('has the steps in the same task, settled on the entry the page loaded on, and Back goes to them once', async () => {
    window.history.replaceState({ qtModal: 1 }, '')
    stepsCode()
    const { watchModalHistory, loadedModalHistory } = await light()
    watchModalHistory()
    // useModal's static import: the steps' code, here before the shell's
    // load answers.
    vi.doUnmock('@/system/modalHistorySteps')
    const { modalHistory } =
      (await import('@/system/modalHistorySteps')) as Steps
    const steps = modalHistory()!
    // The steps settled the entry the page loaded on first: it is closed,
    // and the sheet takes it over.
    const settled = { ...here() }
    const closes: string[] = []
    steps.opened({}, () => closes.push('sheet'))
    const opened = { ...here() }
    land({ qtModal: 0 })
    await flush()
    expect({
      loaded: loadedModalHistory() === steps,
      settled,
      opened,
      closes,
      backs: back.mock.calls.length,
    }).toEqual({
      loaded: true,
      settled: { qtModal: 1, qtModalClosed: true },
      opened: { qtModal: 1, qtModalClosed: false },
      closes: ['sheet'],
      backs: 0,
    })
  })
})

describe('a modal that opens while the steps load, after Backs', () => {
  it('Back onto a closed entry, then onto the page under it, then a sheet: it stays open, and no step', async () => {
    const code = stepsCode()
    const { watchModalHistory, loadedModalHistory } = await light()
    watchModalHistory()
    land({ qtModal: 1, qtModalClosed: true })
    land(null)
    // useModal's static import: the steps' code, before the load answers.
    const { modalHistory } = await code.useModal()
    const steps = modalHistory()!
    const closes: string[] = []
    steps.opened({}, () => closes.push('sheet'))
    const opened = { ...here() }
    const answered = code.answered
    await arrives(code)
    expect({
      answered,
      loaded: loadedModalHistory() === steps,
      opened,
      closes,
      backs: back.mock.calls.length,
    }).toEqual({
      answered: 0,
      loaded: true,
      opened: { qtModal: 1 },
      closes: [],
      backs: 0,
    })
  })

  it('Back onto a closed entry, then a sheet: it takes the entry over, no step, and one Back closes it', async () => {
    const code = stepsCode()
    const { watchModalHistory, loadedModalHistory } = await light()
    watchModalHistory()
    land({ qtModal: 1, qtModalClosed: true })
    const { modalHistory } = await code.useModal()
    const steps = modalHistory()!
    const closes: string[] = []
    steps.opened({}, () => closes.push('sheet'))
    const opened = { ...here() }
    const answered = code.answered
    await arrives(code)
    const backsOpen = back.mock.calls.length
    land(null)
    await flush()
    expect({
      answered,
      loaded: loadedModalHistory() === steps,
      opened,
      backsOpen,
      closes,
      backs: back.mock.calls.length,
    }).toEqual({
      answered: 0,
      loaded: true,
      opened: { qtModal: 1, qtModalClosed: false },
      backsOpen: 0,
      closes: ['sheet'],
      backs: 0,
    })
  })
})

describe('a rename of the address', () => {
  it('before the steps are here is not kept, and after is', async () => {
    const { loadedModalHistory } = await light()
    expect(loadedModalHistory()).toBeNull()
    vi.doUnmock('@/system/modalHistorySteps')
    const { modalHistory } =
      (await import('@/system/modalHistorySteps')) as Steps
    const steps = modalHistory()!
    const renamed = vi.spyOn(steps, 'renamed')
    const { replaceAddressInView } = await import('@/shell/renameAddress')
    replaceAddressInView('/write/k1')
    expect(renamed).toHaveBeenCalledWith(
      expect.stringMatching(/\/article$/),
      expect.stringMatching(/\/write\/k1$/)
    )
  })
})

import { describe, expect, it } from 'vitest'
import { createModalHistory, modalDepth } from '@/system/modalHistory'

/** A browser history: entries, a position, Back that pops later. */
function browser({ active = true } = {}) {
  const entries: unknown[] = [null]
  let at = 0
  let tasks: (() => void)[] = []
  const history = createModalHistory({
    state: () => entries[at],
    push: (state) => {
      entries.splice(at + 1, Infinity, state)
      at += 1
    },
    back: () => {
      tasks.push(() => {
        if (at === 0) return
        at -= 1
        history.popped(entries[at])
      })
    },
    active: () => active,
    later: (run) => {
      let live = true
      tasks.push(() => {
        if (live) run()
      })
      return () => {
        live = false
      }
    },
  })
  /** Runs what the browser and the timers have queued. */
  const settle = () => {
    while (tasks.length > 0) {
      const now = tasks
      tasks = []
      now.forEach((task) => task())
    }
  }
  /** The person presses Back. */
  const pressBack = () => {
    at -= 1
    history.popped(entries[at])
    settle()
  }
  /** A navigation to another page (a new entry with no modal). */
  const navigate = () => {
    entries.splice(at + 1, Infinity, { page: true })
    at += 1
  }
  return {
    history,
    settle,
    pressBack,
    navigate,
    depth: () => modalDepth(entries[at]),
    position: () => at,
    length: () => entries.length,
  }
}

/** A modal whose close is recorded. */
function modal(b: ReturnType<typeof browser>, closes: string[], name: string) {
  const token = {}
  b.history.opened(token, () => {
    closes.push(name)
    b.history.closed(token)
  })
  return { close: () => b.history.closed(token) }
}

describe('a modal is one history entry', () => {
  it('Back closes the sheet and stays on the page', () => {
    const b = browser()
    const closes: string[] = []
    modal(b, closes, 'balance')
    expect(b.depth()).toBe(1)
    b.pressBack()
    expect(closes).toEqual(['balance'])
    expect(b.position()).toBe(0)
  })

  it('a close by its own controls takes the entry away', () => {
    const b = browser()
    const closes: string[] = []
    modal(b, closes, 'balance').close()
    b.settle()
    expect(b.position()).toBe(0)
    expect(b.depth()).toBe(0)
    expect(closes).toEqual([])
  })

  it('a sheet over a sheet: Back twice closes them in order', () => {
    const b = browser()
    const closes: string[] = []
    modal(b, closes, 'balance')
    modal(b, closes, 'add money')
    expect(b.depth()).toBe(2)
    b.pressBack()
    expect(closes).toEqual(['add money'])
    b.pressBack()
    expect(closes).toEqual(['add money', 'balance'])
    expect(b.position()).toBe(0)
  })

  it('a sheet that replaces another takes its entry over', () => {
    const b = browser()
    const closes: string[] = []
    const first = modal(b, closes, 'balance')
    first.close()
    modal(b, closes, 'receipt')
    b.settle()
    expect(b.length()).toBe(2)
    expect(b.depth()).toBe(1)
    b.pressBack()
    expect(closes).toEqual(['receipt'])
  })

  it('a modal opened before any input adds no entry', () => {
    const b = browser({ active: false })
    const closes: string[] = []
    modal(b, closes, 'deep link')
    expect(b.length()).toBe(1)
  })

  it('an entry whose modal went with the page is stepped over', () => {
    const b = browser()
    const closes: string[] = []
    const sheet = modal(b, closes, 'balance')
    b.navigate() // a link followed from the sheet
    sheet.close() // the shell closes the sheet for the new page
    b.settle()
    expect(b.position()).toBe(2)
    b.pressBack()
    // Through the sheet's old entry to the page under it, in one Back.
    expect(b.position()).toBe(0)
  })

  it('a page reloaded on a modal entry steps off it', () => {
    const b = browser()
    const closes: string[] = []
    modal(b, closes, 'balance')
    // The reload: a new module with nothing open, on the same entry.
    const after = createModalHistory({
      state: () => ({ qtModal: 1 }),
      push: () => {},
      back: () => closes.push('stepped back'),
      active: () => true,
      later: () => () => {},
    })
    after.settle()
    expect(closes).toEqual(['stepped back'])
  })
})

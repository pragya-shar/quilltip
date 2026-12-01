import { describe, expect, it } from 'vitest'
import {
  createModalHistory,
  modalClosed,
  modalDepth,
} from '@/system/modalHistory'

type Item = { href: string; state: unknown }

/** A browser history: entries with addresses, a position, a Back that
 * lands later (as `history.back()` does). */
function browser({ active = true, href = '/article' } = {}) {
  const entries: Item[] = [{ href, state: null }]
  let at = 0
  let queued: (() => void)[] = []
  const history = createModalHistory({
    state: () => entries[at]!.state,
    push: (state) => {
      entries.splice(at + 1, Infinity, { href: entries[at]!.href, state })
      at += 1
    },
    replace: (state) => {
      entries[at] = { ...entries[at]!, state }
    },
    back: () => {
      queued.push(() => land(at - 1))
    },
    href: () => entries[at]!.href,
    active: () => active,
  })
  const land = (index: number) => {
    if (index < 0 || index >= entries.length) return
    at = index
    history.popped(entries[at]!.state)
  }
  const settle = () => {
    while (queued.length > 0) {
      const now = queued
      queued = []
      now.forEach((run) => run())
    }
  }
  return {
    history,
    /** The person presses Back (or Forward). */
    back: () => {
      land(at - 1)
      settle()
    },
    forward: () => {
      land(at + 1)
      settle()
    },
    /** A navigation in the same task (a router push or location.assign). */
    navigate: (to: string) => {
      entries.splice(at + 1, Infinity, { href: to, state: null })
      at += 1
    },
    /** The address changes in place, as the same page view
     * (shell/address.ts): only the entry the browser is on. */
    rename: (to: string) => {
      const from = entries[at]!.href
      entries[at] = { ...entries[at]!, href: to }
      history.renamed(from, to)
    },
    here: () => entries[at]!,
    length: () => entries.length,
    depth: () => modalDepth(entries[at]!.state),
  }
}

/** A modal whose closes are recorded; its own close goes through closed(). */
function modal(b: ReturnType<typeof browser>, log: string[], name: string) {
  const token = {}
  b.history.opened(token, () => {
    log.push(name)
    b.history.closed(token)
  })
  return { close: () => b.history.closed(token) }
}

describe('a modal is one history entry', () => {
  it('Back closes the sheet and stays on the page', () => {
    const b = browser()
    const log: string[] = []
    modal(b, log, 'balance')
    expect(b.depth()).toBe(1)
    b.back()
    expect(log).toEqual(['balance'])
    expect(b.here().href).toBe('/article')
    expect(b.depth()).toBe(0)
  })

  it('a close by its own controls marks the entry closed; one Back then leaves', () => {
    const b = browser()
    b.navigate('/article') // a page before the article... same address
    const log: string[] = []
    modal(b, log, 'balance').close()
    expect(modalClosed(b.here().state)).toBe(true)
    b.back()
    // Over the article's own entry, to the page before it.
    expect(b.length()).toBe(3)
    expect(b.here().state).toBeNull()
  })

  it('close, then navigate in the same task: Back returns to the page under the sheet', () => {
    const b = browser({ href: '/shelf' })
    b.navigate('/article')
    const log: string[] = []
    modal(b, log, 'receipt').close()
    b.navigate('/receipt-link')
    b.back()
    expect(b.here().href).toBe('/article')
    expect(log).toEqual([])
  })

  it('open, close, open again quickly: one entry, history does not grow', () => {
    const b = browser()
    const log: string[] = []
    const lengths: number[] = []
    for (let i = 0; i < 3; i += 1) {
      const sheet = modal(b, log, `sheet ${i}`)
      lengths.push(b.length())
      sheet.close()
    }
    expect(lengths).toEqual([2, 2, 2])
    expect(b.length()).toBe(2)
  })

  it('a sheet that replaces another takes its entry over', () => {
    const b = browser()
    const log: string[] = []
    modal(b, log, 'balance').close()
    modal(b, log, 'receipt')
    expect(b.length()).toBe(2)
    expect(b.depth()).toBe(1)
    b.back()
    expect(log).toEqual(['receipt'])
  })

  it('a sheet over a sheet: Back twice closes them in order', () => {
    const b = browser()
    const log: string[] = []
    modal(b, log, 'balance')
    modal(b, log, 'add money')
    b.back()
    expect(log).toEqual(['add money'])
    b.back()
    expect(log).toEqual(['add money', 'balance'])
    expect(b.depth()).toBe(0)
  })

  it('the top sheet closed by its control: one Back closes the one under it', () => {
    const b = browser()
    const log: string[] = []
    modal(b, log, 'balance')
    modal(b, log, 'receipt').close()
    b.back()
    expect(log).toEqual(['balance'])
    expect(b.depth()).toBe(0)
  })

  it('Forward after a Back-close reopens nothing', () => {
    const b = browser()
    const log: string[] = []
    modal(b, log, 'balance')
    b.back()
    b.forward()
    expect(log).toEqual(['balance'])
    expect(b.depth()).toBe(0)
  })

  it('a modal opened before any input adds no entry', () => {
    const b = browser({ active: false })
    modal(b, [], 'deep link')
    expect(b.length()).toBe(1)
  })

  it('an entry whose modal went with the page is stepped over', () => {
    const b = browser()
    const log: string[] = []
    const sheet = modal(b, log, 'balance')
    b.navigate('/other') // a link followed from the sheet
    sheet.close() // the shell closes the sheet for the new page
    b.back()
    expect(b.here().href).toBe('/article')
    expect(b.depth()).toBe(0)
  })

  it('back from the cache with a sheet open: the sheet closes and one Back leaves', () => {
    const b = browser({ href: '/shelf' })
    b.navigate('/article')
    const log: string[] = []
    modal(b, log, 'balance')
    b.history.restored()
    expect(log).toEqual(['balance'])
    expect(modalClosed(b.here().state)).toBe(true)
    b.back()
    expect(b.here().href).toBe('/shelf')
  })

  it('a page reloaded on an open modal entry marks it closed', () => {
    const b = browser()
    modal(b, [], 'balance')
    const replaced: unknown[] = []
    const after = createModalHistory({
      state: () => b.here().state,
      push: () => {},
      replace: (state) => replaced.push(state),
      back: () => {},
      href: () => '/article',
      active: () => true,
    })
    after.settle()
    expect(modalClosed(replaced[0])).toBe(true)
  })
})

describe('an address changed in place under a sheet', () => {
  it('a sheet renamed while open, closed by its control: one Back leaves', () => {
    const b = browser({ href: '/before' })
    b.navigate('/write/l-1')
    const log: string[] = []
    const sheet = modal(b, log, 'publish')
    // The editor renames the sheet's entry; the page entry under it keeps
    // the old address.
    b.rename('/write/k1')
    sheet.close()
    expect(modalClosed(b.here().state)).toBe(true)
    b.back()
    expect(b.here().href).toBe('/before')
  })

  it('a sheet closed, then the address renamed: one Back leaves', () => {
    const b = browser({ href: '/before' })
    b.navigate('/write/l-1')
    const log: string[] = []
    const sheet = modal(b, log, 'publish')
    sheet.close()
    b.rename('/write/k1')
    b.back()
    expect(b.here().href).toBe('/before')
  })

  it('a sheet opened again on the renamed closed entry takes it over', () => {
    const b = browser({ href: '/write/l-1' })
    const log: string[] = []
    modal(b, log, 'publish').close()
    b.rename('/write/k1')
    const length = b.length()
    modal(b, log, 'publish')
    expect(b.length()).toBe(length)
    expect(modalClosed(b.here().state)).toBe(false)
  })
})

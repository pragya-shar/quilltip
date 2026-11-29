// @vitest-environment happy-dom
/**
 * The writer's list of tab tips waiting to settle (#740), with stand-in
 * pages: the disclosure, paging with "Show more", a tip that settles or
 * arrives while more pages are open, and the list that empties while open
 * (one polite message; focus moves only when the focused element went).
 */
import { act, createElement, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { WaitingTabTips } from '../../components/tab/WaitingTabTips'
import { MAX_EMPTY_PAGES } from '../../components/tab/WaitingTabTipsList'
import { COLLECT } from '../../lib/copy/tab'
import type {
  TabServices,
  WaitingTabTip,
  WaitingTabTipsPage,
  WaitingTabTipsPageArgs,
} from '../../lib/tab-ui/types'

// The kit's stylesheet plays no part here, and the unit run has no PostCSS.
vi.mock('@/components/payments/payments.css', () => ({}))
vi.mock('@/components/payments/testnet-label.css', () => ({}))
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

type Tip = WaitingTabTip & { creationTime: number; inactive?: boolean }
const T0 = Date.UTC(2026, 10, 28, 12, 0, 0)

function tip(i: number, o: Partial<Tip> = {}): Tip {
  const acceptedAt = T0 - i * 60_000
  return {
    receiptId: `r${i}` as WaitingTabTip['receiptId'],
    acceptedAt,
    creationTime: acceptedAt + 1,
    articleTitle: `Article ${i}`,
    articleSlug: `article-${i}`,
    passage: null,
    share: '975000',
    state: 'settling',
    ...o,
  }
}

/** `getMyWaitingTabTips` over a list that the test changes. */
function backend(initial: Tip[], pendingNet = '1') {
  const world = {
    tips: initial,
    pendingNet,
    reads: [] as string[],
    /** Every page fails (kept, as a Convex query keeps its error), or only page 1. */
    fails: false as boolean | 'first',
    /** The reads have not answered yet. */
    pending: false,
  }
  // As a Convex query: a failed read keeps its error until the reads are
  // dropped (no pages asked) and asked again.
  let failed = false
  const listeners = new Set<() => void>()
  const page = ({
    before,
    limit,
  }: WaitingTabTipsPageArgs): WaitingTabTipsPage => {
    const sorted = [...world.tips].sort(
      (a, b) => b.acceptedAt - a.acceptedAt || b.creationTime - a.creationTime
    )
    const below = before
      ? sorted.filter(
          (t) =>
            t.acceptedAt < before.acceptedAt ||
            (t.acceptedAt === before.acceptedAt &&
              t.creationTime < before.creationTime)
        )
      : sorted
    const rows = below.slice(0, limit)
    const last = rows[rows.length - 1]
    return {
      tips: rows
        .filter((t) => !t.inactive)
        .map(({ creationTime: _c, inactive: _i, ...t }) => t),
      next:
        below.length > limit && last
          ? { acceptedAt: last.acceptedAt, creationTime: last.creationTime }
          : null,
    }
  }
  let version = 0
  const services = {
    useMyWaitingTabTips: (pages: readonly WaitingTabTipsPageArgs[]) => {
      useSyncExternalStore(
        (l) => {
          listeners.add(l)
          return () => listeners.delete(l)
        },
        () => version
      )
      world.reads.push(pages.map((p) => p.limit).join(','))
      if (pages.length === 0) {
        failed = false
        return []
      }
      if (world.pending) return pages.map(() => undefined)
      if (world.fails === 'first')
        return pages.map((p, i) =>
          i === 0 ? new Error('read failed') : page(p)
        )
      if (world.fails) failed = true
      if (failed) return pages.map(() => new Error('read failed'))
      return pages.map(page)
    },
  } as unknown as TabServices
  const change = (
    patch: Partial<
      Pick<typeof world, 'tips' | 'pendingNet' | 'fails' | 'pending'>
    >
  ) => {
    Object.assign(world, patch)
    version += 1
    act(() => listeners.forEach((l) => l()))
  }
  return { world, services, change }
}

let container: HTMLElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

function show(b: ReturnType<typeof backend>) {
  const draw = () =>
    act(() =>
      root.render(
        createElement(WaitingTabTips, {
          services: b.services,
          pendingNet: b.world.pendingNet,
        })
      )
    )
  draw()
  return draw
}

const toggle = () =>
  container.querySelector<HTMLButtonElement>('.tab-waiting-toggle')
const rowIds = () =>
  Array.from(container.querySelectorAll<HTMLElement>('li[data-receipt]')).map(
    (li) => li.dataset.receipt
  )
const status = () => container.querySelector('[role="status"]')?.textContent
const button = (name: string) =>
  Array.from(container.querySelectorAll('button')).find(
    (b) => b.textContent === name
  )
const click = (el: HTMLElement | null | undefined) =>
  act(() => {
    el!.click()
  })
const settle = () => act(async () => new Promise((r) => setTimeout(r, 0)))

describe('the writer’s waiting tab tips (#740)', () => {
  it('shows the toggle only while something waits; the open list has each tip with not paid yet, the testnet label and its state, and nothing about the reader', () => {
    const b = backend(
      [
        tip(0),
        tip(1, { state: 'short', passage: 'A passage', articleTitle: null }),
      ],
      '0'
    )
    show(b)
    expect(toggle()).toBeNull()
    b.world.pendingNet = '1950000'
    show(b)
    expect(toggle()?.getAttribute('aria-expanded')).toBe('false')
    expect(toggle()?.hasAttribute('aria-controls')).toBe(false)
    // Closed: no reads.
    expect(b.world.reads).toEqual([])
    click(toggle())
    expect(toggle()?.getAttribute('aria-expanded')).toBe('true')
    const region = container.querySelector('[role="region"]')!
    expect(toggle()?.getAttribute('aria-controls')).toBe(region.id)
    expect(region.getAttribute('aria-labelledby')).toBe(toggle()?.id)
    expect(rowIds()).toEqual(['r0', 'r1'])
    const rows = Array.from(container.querySelectorAll('li'))
    for (const row of rows) {
      const amount = row.querySelector('.tab-waiting-amount')!.textContent
      expect(amount).toContain(COLLECT.notPaidYet)
      expect(amount).toContain('Stellar testnet')
    }
    expect(rows[0]!.textContent).toContain(COLLECT.waitingSettling)
    expect(rows[1]!.textContent).toContain(COLLECT.waitingShort)
    expect(rows[1]!.textContent).toContain(COLLECT.untitled)
    expect(rows[1]!.querySelector('q')?.textContent).toBe('A passage')
    expect(container.textContent).toContain(COLLECT.waitingListNote)
    expect(container.querySelectorAll('a')).toHaveLength(0)
  })

  it('pages 20 at a time; the last page ends with a note that takes focus when Show more goes', async () => {
    const b = backend(Array.from({ length: 45 }, (_, i) => tip(i)))
    show(b)
    click(toggle())
    expect(rowIds()).toHaveLength(20)
    const more = button(COLLECT.more)!
    act(() => more.focus())
    click(more)
    await settle()
    expect(rowIds()).toHaveLength(40)
    expect(status()).toBe(COLLECT.shown(40))
    expect(document.activeElement).toBe(button(COLLECT.more))
    click(button(COLLECT.more))
    await settle()
    expect(rowIds()).toEqual(Array.from({ length: 45 }, (_, i) => `r${i}`))
    expect(button(COLLECT.more)).toBeUndefined()
    const end = Array.from(container.querySelectorAll('p')).find(
      (p) => p.textContent === COLLECT.allShown
    )!
    expect(document.activeElement).toBe(end)
  })

  it('shows each tip once, without a gap, when a tip settles or a new one arrives while more pages are open', async () => {
    const b = backend(Array.from({ length: 45 }, (_, i) => tip(i)))
    const draw = show(b)
    click(toggle())
    click(button(COLLECT.more))
    await settle()
    expect(rowIds()).toHaveLength(40)
    // r5 settles: page 1 refills with r20, which page 2 also has.
    b.change({ tips: b.world.tips.filter((t) => t.receiptId !== 'r5') })
    draw()
    await settle()
    const ids = rowIds()
    expect(ids).toHaveLength(39)
    expect(new Set(ids).size).toBe(39)
    expect(ids).not.toContain('r5')
    expect(ids.slice(18, 21)).toEqual(['r19', 'r20', 'r21'])
    // Two new tips arrive at the top: r19 and r18 stay on screen.
    b.change({
      tips: [tip(-2), tip(-1), ...b.world.tips],
    })
    draw()
    await settle()
    const after = rowIds()
    expect(after.slice(0, 2)).toEqual(['r-2', 'r-1'])
    expect(after).toHaveLength(41)
    expect(new Set(after).size).toBe(41)
    expect(after).toContain('r18')
    expect(after).toContain('r19')
    // Page 1 asks for 20 plus the 2 tips above its first row.
    expect(b.world.reads.at(-1)).toBe('22,20')
  })

  it('when the last tip settles while open, says so once, politely, and leaves focus where the writer is', async () => {
    const b = backend([tip(0)], '975000')
    const draw = show(b)
    click(toggle())
    const elsewhere = document.createElement('button')
    document.body.appendChild(elsewhere)
    act(() => elsewhere.focus())
    b.change({ tips: [], pendingNet: '0' })
    // The rows went first; the total is still the old one: nothing yet.
    expect(rowIds()).toEqual([])
    expect(status()).toBe('')
    draw()
    await settle()
    expect(rowIds()).toEqual([])
    expect(container.textContent).toContain(COLLECT.waitingEmpty)
    expect(status()).toBe(COLLECT.lastSettled)
    expect(document.activeElement).toBe(elsewhere)
    // The toggle stays while open, and reads the message as its description.
    const empty = Array.from(container.querySelectorAll('p')).find(
      (p) => p.textContent === COLLECT.waitingEmpty
    )!
    expect(toggle()?.getAttribute('aria-describedby')).toBe(empty.id)
    // Once more renders: no second message.
    draw()
    await settle()
    expect(status()).toBe(COLLECT.lastSettled)
    elsewhere.remove()
    // Closed with nothing waiting: the toggle goes.
    click(toggle())
    expect(toggle()).toBeNull()
  })

  it('fetches on past pages with no rows (pairs that will not settle) and never shows the empty state for them', async () => {
    const b = backend([
      ...Array.from({ length: 40 }, (_, i) => tip(i, { inactive: true })),
      tip(40),
      tip(41),
      tip(42),
    ])
    show(b)
    const seenEmpty: boolean[] = []
    const watch = new MutationObserver(() =>
      seenEmpty.push(!!container.textContent?.includes(COLLECT.waitingEmpty))
    )
    watch.observe(container, {
      childList: true,
      subtree: true,
      characterData: true,
    })
    click(toggle())
    await settle()
    watch.disconnect()
    expect(rowIds()).toEqual(['r40', 'r41', 'r42'])
    expect(seenEmpty).not.toContain(true)
    expect(b.world.reads.at(-1)).toBe('20,20,20')
    expect(button(COLLECT.more)).toBeUndefined()
    expect(status()).toBe('')
  })

  it(`stops after ${MAX_EMPTY_PAGES} empty pages in a row and lets Show more go on`, async () => {
    const empties = (MAX_EMPTY_PAGES + 2) * 20
    const b = backend([
      ...Array.from({ length: empties }, (_, i) => tip(i, { inactive: true })),
      tip(empties),
      tip(empties + 1),
    ])
    show(b)
    click(toggle())
    await settle()
    // The first page and MAX_EMPTY_PAGES more, all empty: no rows, no empty
    // state, and Show more to go on.
    expect(b.world.reads.at(-1)?.split(',')).toHaveLength(MAX_EMPTY_PAGES + 1)
    expect(rowIds()).toEqual([])
    expect(container.textContent).not.toContain(COLLECT.waitingEmpty)
    expect(container.textContent).toContain(COLLECT.furtherBack)
    const more = button(COLLECT.more)!
    expect(more.getAttribute('aria-disabled')).toBeNull()
    act(() => more.focus())
    click(more)
    await settle()
    expect(rowIds()).toEqual([`r${empties}`, `r${empties + 1}`])
    expect(b.world.reads.at(-1)?.split(',')).toHaveLength(MAX_EMPTY_PAGES + 3)
    expect(status()).toBe(COLLECT.shown(2))
    expect(container.textContent).not.toContain(COLLECT.furtherBack)
    expect(COLLECT.shown(1)).toBe('Showing 1 waiting tip')
  })

  it('a failed read offers Try again: focus stays on it while the read still fails, and the status says how each try ended', async () => {
    const b = backend([tip(0), tip(1), tip(2)])
    b.world.fails = true
    const draw = show(b)
    click(toggle())
    await settle()
    expect(container.textContent).toContain(COLLECT.waitingError)
    expect(rowIds()).toEqual([])
    const again = button(COLLECT.retry)!
    act(() => again.focus())
    // Still failing: the button stays, with focus, and the error is said.
    click(again)
    await act(async () => new Promise((r) => setTimeout(r, 80)))
    expect(document.activeElement).toBe(button(COLLECT.retry))
    expect(status()).toBe(COLLECT.waitingError)
    // The read works again; a try reads afresh and shows the rows.
    b.change({ fails: false })
    draw()
    await settle()
    expect(rowIds()).toEqual([])
    click(button(COLLECT.retry))
    await act(async () => new Promise((r) => setTimeout(r, 80)))
    expect(rowIds()).toEqual(['r0', 'r1', 'r2'])
    expect(button(COLLECT.retry)).toBeUndefined()
    expect(status()).toBe(COLLECT.shown(3))
    expect(document.activeElement).toBe(toggle())
  })

  it('while a retry waits for its answer, Try again stays inactive with focus, and a second press asks nothing', async () => {
    const b = backend([tip(0), tip(1), tip(2)])
    b.world.fails = true
    show(b)
    click(toggle())
    await settle()
    const again = button(COLLECT.retry)!
    expect(again.getAttribute('aria-disabled')).toBeNull()
    act(() => again.focus())
    b.world.pending = true
    click(again)
    await settle()
    const asked = b.world.reads.filter((r) => r === '').length
    expect(asked).toBe(1)
    expect(button(COLLECT.retry)?.getAttribute('aria-disabled')).toBe('true')
    expect(document.activeElement).toBe(button(COLLECT.retry))
    click(button(COLLECT.retry))
    await settle()
    expect(b.world.reads.filter((r) => r === '').length).toBe(asked)
    expect(button(COLLECT.retry)?.getAttribute('aria-disabled')).toBe('true')
    expect(document.activeElement).toBe(button(COLLECT.retry))
    // The answer comes: the rows show and the status says so.
    b.change({ pending: false, fails: false })
    await act(async () => new Promise((r) => setTimeout(r, 80)))
    expect(rowIds()).toEqual(['r0', 'r1', 'r2'])
    expect(status()).toBe(COLLECT.shown(3))
  })

  it('a repeated result clears the status line first, so it is said again', async () => {
    const b = backend([tip(0)])
    b.world.fails = true
    show(b)
    click(toggle())
    await settle()
    click(button(COLLECT.retry))
    await act(async () => new Promise((r) => setTimeout(r, 80)))
    expect(status()).toBe(COLLECT.waitingError)
    click(button(COLLECT.retry))
    await settle()
    expect(status()).toBe('')
    await act(async () => new Promise((r) => setTimeout(r, 80)))
    expect(status()).toBe(COLLECT.waitingError)
  })

  it('the status timer goes with the list', async () => {
    const b = backend([tip(0)])
    b.world.fails = true
    show(b)
    click(toggle())
    await settle()
    const timers: unknown[] = []
    const setTimer = vi.spyOn(globalThis, 'setTimeout')
    const clearTimer = vi.spyOn(globalThis, 'clearTimeout')
    try {
      click(button(COLLECT.retry))
      await settle()
      setTimer.mock.calls.forEach((call, i) => {
        if (call[1] === 50) timers.push(setTimer.mock.results[i]!.value)
      })
      expect(timers).toHaveLength(1)
      act(() => root.unmount())
      expect(clearTimer.mock.calls.map((c) => c[0])).toContain(timers[0])
    } finally {
      setTimer.mockRestore()
      clearTimer.mockRestore()
      root = createRoot(container)
    }
  })

  it('says nothing of tips further back for one empty page before the bound, or while a read fails', async () => {
    const b = backend([
      ...Array.from({ length: 20 }, (_, i) => tip(i, { inactive: true })),
      tip(20),
      tip(21),
    ])
    const seen: boolean[] = []
    // A line shown for one render is gone when the callback runs, but it is
    // among the removed nodes, with its text.
    const watch = new MutationObserver((records) => {
      for (const record of records)
        for (const node of [...record.addedNodes, ...record.removedNodes])
          seen.push(node.textContent?.includes(COLLECT.furtherBack) ?? false)
    })
    watch.observe(container, {
      childList: true,
      subtree: true,
      characterData: true,
    })
    show(b)
    click(toggle())
    await settle()
    watch.disconnect()
    expect(rowIds()).toEqual(['r20', 'r21'])
    expect(seen).not.toContain(true)

    // At the bound, then page 1 fails: the error, and no further-back line.
    const empties = (MAX_EMPTY_PAGES + 2) * 20
    const far = backend([
      ...Array.from({ length: empties }, (_, i) => tip(i, { inactive: true })),
      tip(empties),
    ])
    act(() => root.unmount())
    root = createRoot(container)
    show(far)
    click(toggle())
    await settle()
    expect(container.textContent).toContain(COLLECT.furtherBack)
    far.change({ fails: 'first' })
    await settle()
    expect(container.textContent).toContain(COLLECT.waitingError)
    expect(container.textContent).not.toContain(COLLECT.furtherBack)
  })

  it('without native scroll anchoring, keeps the first visible row in place when a tip above it settles', async () => {
    // A browser without CSS scroll anchoring; rows 80 px tall, the page
    // scrolled by scrollY.
    vi.stubGlobal('CSS', {
      supports: () => false,
      escape: (value: string) => value,
    })
    let scrollY = 0
    const rect = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        const index = this.parentElement
          ? Array.from(this.parentElement.children).indexOf(this)
          : 0
        const top = index * 80 - scrollY
        return { top, bottom: top + 80, height: 80 } as DOMRect
      })
    const scrollBy = vi.spyOn(window, 'scrollBy').mockImplementation(((
      _x: number,
      y: number
    ) => {
      scrollY += y
    }) as typeof window.scrollBy)
    try {
      const b = backend(Array.from({ length: 10 }, (_, i) => tip(i)))
      const draw = show(b)
      click(toggle())
      await settle()
      // r5 is the first row in view, at the top.
      scrollY = 400
      act(() => void window.dispatchEvent(new Event('scroll')))
      b.change({ tips: b.world.tips.filter((t) => t.receiptId !== 'r2') })
      draw()
      await settle()
      expect(rowIds()).not.toContain('r2')
      expect(scrollBy).toHaveBeenCalledWith(0, -80)
      const r5 = container.querySelector<HTMLElement>('[data-receipt="r5"]')!
      expect(r5.getBoundingClientRect().top).toBe(0)
    } finally {
      rect.mockRestore()
      scrollBy.mockRestore()
      vi.unstubAllGlobals()
    }
  })

  it('when the writer left Show more for the page, the list emptying does not take focus back', async () => {
    const b = backend(
      Array.from({ length: 21 }, (_, i) => tip(i)),
      '20475000'
    )
    const draw = show(b)
    click(toggle())
    const more = button(COLLECT.more)!
    act(() => more.focus())
    act(() => more.blur())
    await settle()
    expect(document.activeElement).toBe(document.body)
    b.change({ tips: [], pendingNet: '0' })
    draw()
    await settle()
    expect(document.activeElement).toBe(document.body)
    expect(status()).toBe(COLLECT.lastSettled)
  })

  it('when the last tips settle while Show more has focus, moves focus to the toggle and does not also announce', async () => {
    const b = backend(
      Array.from({ length: 21 }, (_, i) => tip(i)),
      '20475000'
    )
    const draw = show(b)
    click(toggle())
    const more = button(COLLECT.more)!
    act(() => more.focus())
    expect(document.activeElement).toBe(more)
    b.change({ tips: [], pendingNet: '0' })
    draw()
    await settle()
    expect(rowIds()).toEqual([])
    expect(document.activeElement).toBe(toggle())
    expect(toggle()?.getAttribute('aria-describedby')).toBeTruthy()
    expect(status()).toBe('')
  })
})

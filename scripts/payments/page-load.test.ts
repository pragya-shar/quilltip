// @vitest-environment happy-dom
/**
 * The mark of a page load (`lib/payments/pageLoad.ts`): a page that was put
 * away and came back is another load than the one a tip was pressed on, and
 * the lock of a load is held only while it has a tip with no end.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createPageLoad,
  loadLockName,
  pageLoad,
} from '../../lib/payments/pageLoad'
import { createWebLocks } from '../browser/webLocks'

const settled = () => new Promise((resolve) => setTimeout(resolve, 5))

/** Longer than any wait here. */
const WAIT_MS = 1_000
/** What `hold` told those who asked, in order. */
const told: boolean[] = []
const tell = (held: boolean) => void told.push(held)
beforeEach(() => void (told.length = 0))

function world() {
  const locks = createWebLocks()
  const load = createPageLoad(() => locks)
  const holds = (mark: string) => locks.held.has(loadLockName(mark))
  return { locks, load, holds }
}

describe('the lock of a page load', () => {
  it('is held from the press until the last tip has an end', async () => {
    const { load, holds } = world()
    const mark = load.mark()
    expect(holds(mark)).toBe(false)
    load.hold(tell, WAIT_MS)
    load.hold(tell, WAIT_MS)
    // The browser is asked in the press, and answers in a task of its own.
    expect(told).toEqual([])
    await settled()
    expect(holds(mark)).toBe(true)
    expect(told).toEqual([true, true])
    // Held already: the answer comes at once.
    load.hold(tell, WAIT_MS)
    expect(told).toHaveLength(3)
    expect(told[2]).toBe(true)
    load.letGo()
    await settled()
    expect(holds(mark)).toBe(false)
    expect(load.mark()).toBe(mark)
  })

  it('whoever asked is told once: their time ends with the answer', async () => {
    const { load, holds } = world()
    load.hold(tell, 20)
    await settled()
    expect(told).toEqual([true])
    await new Promise((resolve) => setTimeout(resolve, 40))
    expect(told).toEqual([true])
    expect(holds(load.mark())).toBe(true)
  })

  it('is let go when the page is put away, and the mark is never used again', async () => {
    const { load, holds } = world()
    const marks = [load.mark()]
    load.hold(tell, WAIT_MS)
    await settled()
    load.renew(true)
    marks.push(load.mark())
    expect(load.away()).toBe(true)
    await settled()
    expect(holds(marks[0]!)).toBe(false)
    load.renew()
    marks.push(load.mark())
    expect(load.away()).toBe(false)
    expect(new Set(marks).size).toBe(3)
  })

  it('goes to a page that waits for it as soon as the load is put away', async () => {
    const { locks, load } = world()
    const name = loadLockName(load.mark())
    load.hold(tell, WAIT_MS)
    await settled()
    let got = false
    void locks.request(name, {}, () => {
      got = true
    })
    await settled()
    expect(got).toBe(false)
    load.renew(true)
    await settled()
    expect(got).toBe(true)
  })

  it('whoever waits for it is told no before the load is another one', async () => {
    const { load, holds } = world()
    const before = load.mark()
    const marks: string[] = []
    load.hold((held) => {
      tell(held)
      marks.push(load.mark())
    }, WAIT_MS)
    load.renew(true)
    expect(told).toEqual([false])
    expect(marks).toEqual([before])
    await settled()
    expect(told).toEqual([false])
    expect(holds(before)).toBe(false)
  })

  it('that comes too late is not kept, and the next press asks again', async () => {
    const { locks, load, holds } = world()
    const name = loadLockName(load.mark())
    let free = () => {}
    void locks.request(name, {}, () => new Promise<void>((r) => (free = r)))
    await settled()
    load.hold(tell, 20)
    await new Promise((resolve) => setTimeout(resolve, 40))
    expect(told).toEqual([false])
    free()
    await settled()
    expect(holds(load.mark())).toBe(false)
    load.hold(tell, WAIT_MS)
    await settled()
    expect(told).toEqual([false, true])
  })

  it('works on without locks: the mark still changes', async () => {
    const ways: [boolean, Parameters<typeof createPageLoad>[0]][] = [
      // No locks at all: the mark and the entry still stop a second sender.
      [true, () => null],
      [
        false,
        () => ({
          request: () => {
            throw new Error('refused')
          },
        }),
      ],
      [false, () => ({ request: () => Promise.reject(new Error('refused')) })],
    ]
    for (const [held, locks] of ways) {
      told.length = 0
      const load = createPageLoad(locks)
      const mark = load.mark()
      expect(() => load.hold(tell, WAIT_MS)).not.toThrow()
      await settled()
      expect(told).toEqual([held])
      load.renew()
      expect(load.mark()).not.toBe(mark)
    }
  })
})

describe('this page as the browser puts it away and brings it back', () => {
  const visibility = (state: 'visible' | 'hidden') =>
    Object.defineProperty(document, 'visibilityState', {
      value: state,
      configurable: true,
    })
  const shown = (persisted: boolean) =>
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted }))
  afterEach(() => {
    visibility('visible')
    pageLoad.renew()
  })

  it.each<[string, () => void, () => void]>([
    [
      'Back after another page',
      () => window.dispatchEvent(new Event('pagehide')),
      () => shown(true),
    ],
    [
      'frozen and resumed',
      () => document.dispatchEvent(new Event('freeze')),
      () => document.dispatchEvent(new Event('resume')),
    ],
    [
      'frozen, and back on screen without a word',
      () => document.dispatchEvent(new Event('freeze')),
      () => document.dispatchEvent(new Event('visibilitychange')),
    ],
    [
      'only began to leave',
      () => window.dispatchEvent(new Event('pagehide')),
      () => document.dispatchEvent(new Event('visibilitychange')),
    ],
    ['kept, and never told that it was put away', () => {}, () => shown(true)],
  ])('%s: a new load, and here again', (_name, away, back) => {
    const heard = vi.fn()
    const stop = pageLoad.subscribe(heard)
    const pressed = pageLoad.mark()
    away()
    back()
    expect(pageLoad.mark()).not.toBe(pressed)
    expect(pageLoad.away()).toBe(false)
    expect(heard).toHaveBeenCalled()
    stop()
  })

  it('an ordinary look at another tab changes nothing', () => {
    const pressed = pageLoad.mark()
    visibility('hidden')
    document.dispatchEvent(new Event('visibilitychange'))
    visibility('visible')
    document.dispatchEvent(new Event('visibilitychange'))
    // The first load's own event.
    shown(false)
    expect(pageLoad.mark()).toBe(pressed)
  })

  it('a page that is still away stays away', () => {
    window.dispatchEvent(new Event('pagehide'))
    visibility('hidden')
    document.dispatchEvent(new Event('visibilitychange'))
    expect(pageLoad.away()).toBe(true)
  })
})

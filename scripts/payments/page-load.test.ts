// @vitest-environment happy-dom
/**
 * The mark of a page load (`lib/payments/pageLoad.ts`): a page that was put
 * away and came back is another load than the one a tip was pressed on, and
 * the lock of a load is held only while it has a tip with no end.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createPageLoad,
  loadLockName,
  pageLoad,
} from '../../lib/payments/pageLoad'
import { createWebLocks } from '../browser/webLocks'

const settled = () => new Promise((resolve) => setTimeout(resolve, 5))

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
    load.hold()
    load.hold()
    // At once, before the entry is written.
    expect(holds(mark)).toBe(true)
    await settled()
    expect(holds(mark)).toBe(true)
    load.letGo()
    await settled()
    expect(holds(mark)).toBe(false)
    expect(load.mark()).toBe(mark)
  })

  it('is let go when the page is put away, and the mark is never used again', async () => {
    const { load, holds } = world()
    const marks = [load.mark()]
    load.hold()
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
    load.hold()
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

  it('works on without locks: the mark still changes', () => {
    for (const locks of [
      () => null,
      () => ({
        request: () => {
          throw new Error('refused')
        },
      }),
      () => ({ request: () => Promise.reject(new Error('refused')) }),
    ]) {
      const load = createPageLoad(locks)
      const mark = load.mark()
      expect(() => load.hold()).not.toThrow()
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

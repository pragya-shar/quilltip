/**
 * The lock across tabs (`lib/browser/crossTabLock.ts`) over a stand-in
 * lock manager: one holder at a time, "held" with `ifAvailable`, a throw
 * frees the lock, and "unsupported" without a manager or when the request
 * itself fails.
 */
import { describe, expect, it } from 'vitest'
import {
  crossTabLocksSupported,
  withCrossTabLock,
  type LockManagerLike,
} from '../../lib/browser/crossTabLock'
import { createWebLocks } from './webLocks'

describe('withCrossTabLock', () => {
  it('runs one holder at a time, and a waiter after it', async () => {
    const locks = createWebLocks()
    const order: string[] = []
    let open!: () => void
    const first = withCrossTabLock(
      'n',
      () =>
        new Promise<void>((resolve) => {
          order.push('first in')
          open = () => {
            order.push('first out')
            resolve()
          }
        }),
      { locks }
    )
    const second = withCrossTabLock(
      'n',
      async () => void order.push('second in'),
      { locks }
    )
    await Promise.resolve()
    open()
    await Promise.all([first, second])
    expect(order).toEqual(['first in', 'first out', 'second in'])
  })

  it('reports "held" with ifAvailable and does not run', async () => {
    const locks = createWebLocks()
    let release!: () => void
    const holder = withCrossTabLock(
      'n',
      () => new Promise<void>((r) => (release = r)),
      { locks }
    )
    let ran = false
    const tried = await withCrossTabLock('n', async () => void (ran = true), {
      ifAvailable: true,
      locks,
    })
    expect(tried).toEqual({ ran: false, reason: 'held' })
    expect(ran).toBe(false)
    release()
    expect(await holder).toEqual({ ran: true, value: undefined })
  })

  it('releases the lock when the holder throws, and rejects', async () => {
    const locks = createWebLocks()
    await expect(
      withCrossTabLock(
        'n',
        async () => {
          throw new Error('boom')
        },
        { locks }
      )
    ).rejects.toThrow('boom')
    expect(locks.held.has('n')).toBe(false)
    expect(
      await withCrossTabLock('n', async () => 7, { ifAvailable: true, locks })
    ).toEqual({ ran: true, value: 7 })
  })

  it('is "unsupported" with no lock manager, or when the request throws', async () => {
    let ran = false
    const fn = async () => void (ran = true)
    expect(await withCrossTabLock('n', fn, { locks: null })).toEqual({
      ran: false,
      reason: 'unsupported',
    })
    const throwing: LockManagerLike = {
      request: async () => {
        throw new Error('SecurityError')
      },
    }
    expect(await withCrossTabLock('n', fn, { locks: throwing })).toEqual({
      ran: false,
      reason: 'unsupported',
    })
    expect(ran).toBe(false)
  })
})

describe('crossTabLocksSupported', () => {
  it('follows navigator.locks', () => {
    const nav = globalThis.navigator as { locks?: unknown }
    const had = Object.getOwnPropertyDescriptor(nav, 'locks')
    try {
      Object.defineProperty(nav, 'locks', {
        value: undefined,
        configurable: true,
      })
      expect(crossTabLocksSupported()).toBe(false)
      Object.defineProperty(nav, 'locks', {
        value: createWebLocks(),
        configurable: true,
      })
      expect(crossTabLocksSupported()).toBe(true)
    } finally {
      if (had) Object.defineProperty(nav, 'locks', had)
      else delete (nav as { locks?: unknown }).locks
    }
  })
})

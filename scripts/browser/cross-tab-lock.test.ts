/**
 * The lock across tabs (`lib/browser/crossTabLock.ts`) over a stand-in
 * lock manager: one holder at a time, "held" with `ifAvailable`, a throw
 * frees the lock, and "unsupported" without a manager or when the request
 * itself fails.
 */
import { describe, expect, it } from 'vitest'
import {
  crossTabLockName,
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
    await new Promise((r) => setTimeout(r, 5))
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
    // The holder's callback starts in a later task.
    await new Promise((r) => setTimeout(r, 5))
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

describe('a lock lost, cancelled or refused, and its names', () => {
  it('says "lost", not done, when the lock is taken away after fn started', async () => {
    let finish!: () => void
    const stolen: LockManagerLike = {
      request: async (_name, _o, callback) => {
        void callback({})
        // Another context steals it: the request rejects while fn runs.
        throw new DOMException('stolen', 'AbortError')
      },
    }
    let ended = false
    const out = await withCrossTabLock(
      'n',
      () =>
        new Promise<void>((r) => {
          finish = () => {
            ended = true
            r()
          }
        }),
      { locks: stolen }
    )
    expect(out).toEqual({ ran: false, reason: 'lost' })
    expect(ended).toBe(false)
    finish()
  })

  it('says "lost" when the request ends before fn does', async () => {
    let finish!: () => void
    const early: LockManagerLike = {
      request: async (_name, _o, callback) => {
        void callback({})
      },
    }
    const out = await withCrossTabLock(
      'n',
      () => new Promise<void>((r) => (finish = r)),
      { locks: early }
    )
    expect(out).toEqual({ ran: false, reason: 'lost' })
    finish()
  })

  it('a plain waiter runs fn again after the holder ends; ifAvailable does not', async () => {
    const locks = createWebLocks()
    let runs = 0
    let release!: () => void
    const first = withCrossTabLock(
      'n',
      () =>
        new Promise<void>((r) => {
          runs++
          release = r
        }),
      { locks }
    )
    await new Promise((r) => setTimeout(r, 5))
    const skipped = await withCrossTabLock('n', async () => void runs++, {
      ifAvailable: true,
      locks,
    })
    const waiter = withCrossTabLock('n', async () => void runs++, { locks })
    release()
    await Promise.all([first, waiter])
    expect(skipped).toEqual({ ran: false, reason: 'held' })
    expect(runs).toBe(2)
  })

  it('ends a wait on its signal, without running fn', async () => {
    const locks = createWebLocks()
    let release!: () => void
    const holder = withCrossTabLock(
      'n',
      () => new Promise<void>((r) => (release = r)),
      { locks }
    )
    await new Promise((r) => setTimeout(r, 5))
    const stop = new AbortController()
    let ran = false
    const waiting = withCrossTabLock('n', async () => void (ran = true), {
      locks,
      signal: stop.signal,
    })
    stop.abort()
    expect(await waiting).toEqual({ ran: false, reason: 'aborted' })
    expect(ran).toBe(false)
    release()
    await holder
  })

  it('drops the signal with ifAvailable, which Web Locks refuse together', async () => {
    const locks = createWebLocks()
    const signal = new AbortController().signal
    // The stand-in refuses the pair, as the real API does.
    await expect(
      locks.request('n', { ifAvailable: true, signal }, () => 1)
    ).rejects.toThrow('signal cannot be used')
    expect(
      await withCrossTabLock('n', async () => 7, {
        ifAvailable: true,
        signal,
        locks,
      })
    ).toEqual({ ran: true, value: 7 })
  })

  it('still honours the signal with ifAvailable: aborted before the grant, fn never starts', async () => {
    const locks = createWebLocks()
    let runs = 0
    const fn = async () => void runs++
    // Already aborted.
    const before = new AbortController()
    before.abort()
    expect(
      await withCrossTabLock('n', fn, {
        ifAvailable: true,
        signal: before.signal,
        locks,
      })
    ).toEqual({ ran: false, reason: 'aborted' })
    // Aborted after the request, before the grant's callback starts.
    const during = new AbortController()
    const pending = withCrossTabLock('n', fn, {
      ifAvailable: true,
      signal: during.signal,
      locks,
    })
    during.abort()
    expect(await pending).toEqual({ ran: false, reason: 'aborted' })
    expect(runs).toBe(0)
    // The lock is free again.
    expect(
      await withCrossTabLock('n', fn, { ifAvailable: true, locks })
    ).toEqual({
      ran: true,
      value: undefined,
    })
    expect(runs).toBe(1)
  })

  it('is "unsupported" when navigator.locks throws or has no request', async () => {
    const nav = globalThis.navigator as { locks?: unknown }
    const had = Object.getOwnPropertyDescriptor(nav, 'locks')
    let ran = false
    const fn = async () => void (ran = true)
    try {
      Object.defineProperty(nav, 'locks', {
        get() {
          throw new Error('SecurityError')
        },
        configurable: true,
      })
      expect(crossTabLocksSupported()).toBe(false)
      expect(await withCrossTabLock('n', fn)).toEqual({
        ran: false,
        reason: 'unsupported',
      })
      Object.defineProperty(nav, 'locks', { value: {}, configurable: true })
      expect(crossTabLocksSupported()).toBe(false)
      expect(await withCrossTabLock('n', fn)).toEqual({
        ran: false,
        reason: 'unsupported',
      })
      expect(ran).toBe(false)
    } finally {
      if (had) Object.defineProperty(nav, 'locks', had)
      else delete (nav as { locks?: unknown }).locks
    }
  })

  it('builds names whose parts cannot run together', () => {
    expect(crossTabLockName('tip', 'r-1')).toBe('quilltip:tip:r-1')
    expect(crossTabLockName('tab-key', 'a|b', 'c')).not.toBe(
      crossTabLockName('tab-key', 'a', 'b|c')
    )
    expect(crossTabLockName('tab-key', 'C1', 'G2')).toBe(
      'quilltip:tab-key:C1|G2'
    )
  })
})

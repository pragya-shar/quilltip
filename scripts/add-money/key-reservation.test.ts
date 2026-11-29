import { describe, expect, it, vi } from 'vitest'
import { liveKeyGuards } from '@/lib/tab-ui/liveKeyGuards'
import { deviceCauseOf } from '@/lib/addMoney/live/services'
import {
  READER_LOCK_WAIT_MS,
  browserReservationDeps,
  cancelReservation,
  readerKeysLock,
  reserveKey,
  sentKeyLock,
  setupCheck,
  setupLock,
  type ReservationDeps,
} from '@/lib/addMoney/keyReservation'
import { sentKeyRequests } from '@/lib/addMoney/keyRequests'
import type { LockManagerLike } from '@/lib/browser/crossTabLock'
import { browser } from './stand-ins'

const TAB = 'C'.padEnd(56, 'T')
const READER = 'G'.padEnd(56, 'R')
const KEY = 'ab'.repeat(32)
const request = {
  publicKey: KEY,
  hash: 'aa'.repeat(32),
  maxTime: 2_000_000_000,
}
const tick = () => new Promise((done) => setTimeout(done, 0))

function depsFor(page: { locks: LockManagerLike; storage: Storage }) {
  return {
    locks: () => page.locks,
    storage: () => page.storage,
    lockWait: () => new AbortController().signal,
    now: () => 1_900_000_000_000,
  } satisfies ReservationDeps
}

describe('reserving a device key', () => {
  it('reserves a key once, holds the key and the reader’s setup, and notes it', async () => {
    const page = browser().open()
    const deps = depsFor(page)
    expect(await reserveKey(deps, { tab: TAB, reader: READER, request })).toBe(
      'reserved'
    )
    expect(page.holding()).toEqual(
      expect.arrayContaining([sentKeyLock(TAB, KEY), setupLock(TAB, READER)])
    )
    expect(sentKeyRequests(TAB, READER, page.storage)).toHaveLength(1)
    cancelReservation(deps, TAB, READER, KEY)
    await tick()
    expect(page.holding()).toEqual([])
    expect(sentKeyRequests(TAB, READER, page.storage)).toEqual([])
  })

  it('refuses another page’s new key while one page sets up, whatever its storage shows', async () => {
    const b = browser()
    const [one, two] = [b.open(), b.open()]
    await reserveKey(depsFor(one), { tab: TAB, reader: READER, request })
    // Page two's storage has not seen page one's note.
    expect(await setupCheck(depsFor(two), TAB, READER)).toBe('in-progress')
    expect(
      await reserveKey(depsFor(two), {
        tab: TAB,
        reader: READER,
        request: {
          ...request,
          publicKey: 'cd'.repeat(32),
          hash: 'bb'.repeat(32),
        },
      })
    ).toBe('in-progress')
    expect(sentKeyRequests(TAB, READER, two.storage)).toEqual([])
    // The setting-up page itself may go on (a retry after a time-out).
    expect(await setupCheck(depsFor(one), TAB, READER)).toBe('free')
  })

  it('is busy when a lock request fails in a browser that has locks, and keeps nothing', async () => {
    const page = browser().open()
    const failing: LockManagerLike = {
      request: (name, options, callback) =>
        name === sentKeyLock(TAB, KEY)
          ? Promise.reject(new Error('refused'))
          : page.locks.request(name, options, callback),
    }
    const deps = { ...depsFor(page), locks: () => failing }
    expect(await reserveKey(deps, { tab: TAB, reader: READER, request })).toBe(
      'busy'
    )
    await tick()
    expect(page.holding()).toEqual([])
    expect(sentKeyRequests(TAB, READER, page.storage)).toEqual([])
  })

  it('cannot keep a key without Web Locks', async () => {
    const page = browser().open()
    const deps = { ...depsFor(page), locks: () => null }
    expect(await reserveKey(deps, { tab: TAB, reader: READER, request })).toBe(
      'cannot-keep'
    )
    expect(await setupCheck(deps, TAB, READER)).toBe('cannot-keep')
  })

  it('undoes its note and holds when the reader’s lock is lost mid-way', async () => {
    const page = browser().open()
    // The reader's lock is taken away just after the step starts.
    const stealing: LockManagerLike = {
      request: (name, options, callback) =>
        name !== readerKeysLock(TAB, READER)
          ? page.locks.request(name, options, callback)
          : new Promise((_, reject) => {
              void page.locks.request(name, options, async (lock) => {
                const run = callback(lock)
                reject(new DOMException('stolen', 'AbortError'))
                return run
              })
            }),
    }
    const deps = { ...depsFor(page), locks: () => stealing }
    expect(await reserveKey(deps, { tab: TAB, reader: READER, request })).toBe(
      'busy'
    )
    await tick()
    expect(sentKeyRequests(TAB, READER, page.storage)).toEqual([])
    expect(page.holding()).toEqual([])
  })

  it('waits a bounded time for the reader’s lock in the browser', async () => {
    expect(READER_LOCK_WAIT_MS).toBe(5_000)
    const signal = browserReservationDeps().lockWait()
    expect(signal.aborted).toBe(false)
    await new Promise((done) => setTimeout(done, READER_LOCK_WAIT_MS + 200))
    expect(signal.aborted).toBe(true)
  }, 10_000)
})

describe('the live wiring', () => {
  it('the older screens read this browser’s locks for their key guards', () => {
    const stub = { request: () => Promise.resolve() }
    vi.stubGlobal('navigator', { locks: stub })
    expect(liveKeyGuards.locksSupported()).toBe(true)
    expect(liveKeyGuards.reservations().locks()).toBe(stub)
    vi.stubGlobal('navigator', {})
    expect(liveKeyGuards.locksSupported()).toBe(false)
    expect(liveKeyGuards.reservations().locks()).toBeNull()
    vi.unstubAllGlobals()
  })

  it('the reading carries the device read’s cause', () => {
    expect(deviceCauseOf('storage-unavailable', { cause: 'no-lock' })).toEqual({
      deviceCause: 'no-lock',
    })
    expect(deviceCauseOf('storage-unavailable', {})).toEqual({
      deviceCause: 'no-storage',
    })
    expect(deviceCauseOf('ready', { cause: 'no-lock' })).toEqual({})
  })
})

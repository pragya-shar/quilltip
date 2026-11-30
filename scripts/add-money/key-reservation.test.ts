import { describe, expect, it, vi } from 'vitest'
import { liveKeyGuards } from '@/lib/tab-ui/liveKeyGuards'
import { deviceCauseOf } from '@/lib/addMoney/live/services'
import {
  READER_LOCK_WAIT_MS,
  ScopeMismatch,
  browserReservationDeps,
  cancelReservation,
  promoteReservation,
  readerKeysLock,
  releaseBound,
  reserveKey,
  reservedHere,
  sentKeyLock,
  setupCheck,
  setupLock,
  type ReservationDeps,
} from '@/lib/addMoney/keyReservation'
import {
  keysThatCount,
  noteSentKey,
  promoteSentKey,
  sentKeyRequests,
} from '@/lib/addMoney/keyRequests'
import {
  holdCrossTabLock,
  type LockManagerLike,
} from '@/lib/browser/crossTabLock'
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

const none = async () => new Set<string>()
const reserve = (
  deps: ReservationDeps,
  over: Partial<typeof request> = {},
  reader = READER
) =>
  reserveKey(deps, {
    tab: TAB,
    reader,
    source: reader,
    request: { ...request, ...over },
    bound: none,
  })

describe('reserving a device key', () => {
  it('reserves a key once, holds the key and the reader’s setup, and notes it', async () => {
    const page = browser().open()
    const deps = depsFor(page)
    expect(await reserve(deps)).toBe('reserved')
    expect(page.holding()).toEqual(
      expect.arrayContaining([sentKeyLock(TAB, KEY), setupLock(TAB, READER)])
    )
    expect(sentKeyRequests(TAB, READER, page.storage)).toHaveLength(1)
    cancelReservation(deps, TAB, READER, KEY)
    await tick()
    expect(page.holding()).toEqual([])
    expect(sentKeyRequests(TAB, READER, page.storage)).toEqual([])
  })

  it('refuses another tab’s new key while one tab sets up, whatever its storage shows', async () => {
    const b = browser()
    const [one, two] = [b.open(), b.open()]
    await reserve(depsFor(one))
    // Tab two's storage has not seen tab one's note.
    expect(await setupCheck(depsFor(two), TAB, READER, none)).toBe(
      'in-progress'
    )
    expect(
      await reserve(depsFor(two), {
        publicKey: 'cd'.repeat(32),
        hash: 'bb'.repeat(32),
      })
    ).toBe('in-progress')
    expect(sentKeyRequests(TAB, READER, two.storage)).toEqual([])
  })

  it('offers no new key while a noted request may still register its key, in this tab or another', async () => {
    const b = browser()
    const [one, two] = [b.open(), b.open()]
    await reserve(depsFor(one))
    // This tab: its own request is still confirming.
    expect(await setupCheck(depsFor(one), TAB, READER, none)).toBe('confirming')
    // A tab whose storage shows the note, once the sending tab has closed.
    one.close()
    two.sync()
    expect(await setupCheck(depsFor(two), TAB, READER, none)).toBe('confirming')
    // Bound here, it no longer counts.
    expect(
      await setupCheck(depsFor(two), TAB, READER, async () => new Set([KEY]))
    ).toBe('free')
    // Past its time bound and the grace, it no longer counts either.
    const later = {
      ...depsFor(two),
      now: () => request.maxTime * 1000 + 11 * 60_000,
    }
    expect(await setupCheck(later, TAB, READER, none)).toBe('free')
  })

  it('a second request in one page keeps the first one’s holds', async () => {
    const page = browser().open()
    const deps = depsFor(page)
    expect(await reserve(deps)).toBe('reserved')
    // The same key under another request: refused, and nothing let go.
    expect(await reserve(deps, { hash: 'bb'.repeat(32) })).toBe(
      'sent-elsewhere'
    )
    await tick()
    expect(page.holding()).toEqual(
      expect.arrayContaining([sentKeyLock(TAB, KEY), setupLock(TAB, READER)])
    )
    expect(sentKeyRequests(TAB, READER, page.storage)).toHaveLength(1)
  })

  it('refuses a scope that is not the envelope’s source', async () => {
    const page = browser().open()
    await expect(
      reserveKey(depsFor(page), {
        tab: TAB,
        reader: READER,
        source: 'G'.padEnd(56, 'X'),
        request,
        bound: none,
      })
    ).rejects.toBeInstanceOf(ScopeMismatch)
    expect(page.holding()).toEqual([])
  })

  it('is busy, never “cannot use”, when a lock request fails in a browser that has locks', async () => {
    const page = browser().open()
    for (const failing of [
      sentKeyLock(TAB, KEY),
      setupLock(TAB, READER),
      readerKeysLock(TAB, READER),
    ]) {
      const locks: LockManagerLike = {
        request: (name, options, callback) =>
          name === failing
            ? Promise.reject(new Error('refused'))
            : page.locks.request(name, options, callback),
      }
      const deps = { ...depsFor(page), locks: () => locks }
      expect(await reserve(deps), failing).toBe('busy')
      if (failing !== sentKeyLock(TAB, KEY))
        expect(await setupCheck(deps, TAB, READER, none), failing).toBe('busy')
      await tick()
      expect(page.holding(), failing).toEqual([])
      expect(sentKeyRequests(TAB, READER, page.storage), failing).toEqual([])
    }
  })

  it('is busy when the note cannot be written, and cannot keep a key only without storage', async () => {
    const page = browser().open()
    const full = {
      ...depsFor(page),
      storage: () =>
        ({
          ...page.storage,
          getItem: (k: string) => page.storage.getItem(k),
          setItem: () => {
            throw new Error('quota')
          },
        }) as unknown as Storage,
    }
    expect(await reserve(full)).toBe('busy')
    const none2 = { ...depsFor(page), storage: () => null }
    expect(await reserve(none2)).toBe('cannot-keep')
    expect(await setupCheck(none2, TAB, READER, none)).toBe('cannot-keep')
  })

  it('cannot keep a key without Web Locks', async () => {
    const page = browser().open()
    const deps = { ...depsFor(page), locks: () => null }
    expect(await reserve(deps)).toBe('cannot-keep')
    expect(await setupCheck(deps, TAB, READER, none)).toBe('cannot-keep')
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
    expect(await reserve(deps)).toBe('busy')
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

describe('confirming and releasing', () => {
  it('refuses a new key at the reservation while another request may land', async () => {
    const b = browser()
    const [one, two] = [b.open(), b.open()]
    await reserve(depsFor(one))
    // Sent: the note counts whatever page holds the key.
    promoteReservation(depsFor(one), TAB, READER, KEY)
    one.close()
    two.sync()
    expect(
      await reserve(depsFor(two), {
        publicKey: 'cd'.repeat(32),
        hash: 'bb'.repeat(32),
      })
    ).toBe('confirming')
  })

  it('lets go only of the bound keys of the reader', async () => {
    const page = browser().open()
    const deps = depsFor(page)
    const old = {
      publicKey: 'ef'.repeat(32),
      hash: 'h0',
      maxTime: 1_800_000_000,
    }
    expect(await reserve(deps, old)).toBe('reserved')
    expect(await reserve(deps)).toBe('reserved')
    releaseBound(deps, TAB, READER, new Set([KEY]))
    await tick()
    expect(reservedHere(page.locks)).toEqual(['ef'.repeat(32)])
    expect(page.holding()).toContain(sentKeyLock(TAB, 'ef'.repeat(32)))
    expect(page.holding()).not.toContain(sentKeyLock(TAB, KEY))
  })
})

describe('a note being approved', () => {
  const approving = (page: { storage: Storage }) =>
    noteSentKey(TAB, READER, { ...request, approving: true }, page.storage)

  it('counts while a page holds its key, and not after', async () => {
    const b = browser()
    const [one, two] = [b.open(), b.open()]
    approving(two)
    // Another page holds the key: its approval may still be sent.
    expect(await holdCrossTabLock(sentKeyLock(TAB, KEY), one.locks)).toBe(
      'taken'
    )
    expect(await setupCheck(depsFor(two), TAB, READER, none)).toBe('confirming')
    // That page has gone: nothing was sent, and nothing blocks.
    one.close()
    expect(await setupCheck(depsFor(two), TAB, READER, none)).toBe('free')
    // The check gave the free lock back: another page may take it.
    const three = b.open()
    expect(await holdCrossTabLock(sentKeyLock(TAB, KEY), three.locks)).toBe(
      'taken'
    )
  })

  it('never counts for the device itself', () => {
    const page = browser().open()
    approving(page)
    const held = [{ publicKey: KEY, keyIds: [] as number[] }]
    expect(
      keysThatCount(held, sentKeyRequests(TAB, READER, page.storage), 0)
    ).toEqual([])
  })

  it('is promoted only when it exists', () => {
    const page = browser().open()
    expect(promoteSentKey(TAB, READER, KEY, page.storage)).toBe(false)
    approving(page)
    expect(promoteSentKey(TAB, READER, KEY, page.storage)).toBe(true)
    expect(sentKeyRequests(TAB, READER, page.storage)[0]).not.toHaveProperty(
      'approving'
    )
  })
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

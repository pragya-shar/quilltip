import { describe, expect, it, vi } from 'vitest'
import { liveKeyGuards } from '@/lib/tab-ui/liveKeyGuards'
import { deviceCauseOf } from '@/lib/addMoney/live/services'
import {
  READER_LOCK_WAIT_MS,
  SETUP_LONGEST_MS,
  SETUP_RECORD_PREFIX,
  browserReservationDeps,
  openKeySetup,
  openScopes,
  readerKeysLock,
  requestFailed,
  scopeKeysBound,
  settleKeySetups,
  setupLock,
  type ReservationDeps,
} from '@/lib/addMoney/keyReservation'
import {
  CONFIRM_GRACE_MS,
  keysThatCount,
  noteSentKey,
  sentKeyRequests,
} from '@/lib/addMoney/keyRequests'
import {
  holdCrossTabLock,
  releaseCrossTabLock,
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
const NOW = 1_900_000_000_000
const MAX_TIME = NOW / 1000 + 300
const open = (deps: ReservationDeps, reader = READER) =>
  openKeySetup(deps, {
    tab: TAB,
    reader,
    maxTime: MAX_TIME,
    ledgerOffset: 0,
    bound: none,
  })

describe('one key setup per reader', () => {
  it('opens, holds the reader’s lock, records its deadline, and ends cleanly', async () => {
    const page = browser().open()
    const deps = depsFor(page)
    const setup = await open(deps)
    if (typeof setup === 'string') throw new Error(setup)
    expect(page.holding()).toContain(setupLock(TAB, READER))
    expect(
      page.storage.getItem(`quilltip-tab-key-setup:${TAB}|${READER}`)
    ).toContain(String(MAX_TIME * 1000))
    setup.leave()
    await tick()
    expect(page.holding()).toEqual([])
    expect(
      page.storage.getItem(`quilltip-tab-key-setup:${TAB}|${READER}`)
    ).toBeNull()
  })

  it('writes the note once, at the send, and keeps the setup until the key is bound', async () => {
    const page = browser().open()
    const deps = depsFor(page)
    const setup = await open(deps)
    if (typeof setup === 'string') throw new Error(setup)
    expect(sentKeyRequests(TAB, READER, page.storage)).toEqual([])
    expect(await setup.sent(request)).toBe('sent')
    expect(sentKeyRequests(TAB, READER, page.storage)).toHaveLength(1)
    // The attempt is over; the request may land: the setup stays.
    setup.leave()
    expect(openScopes(page.locks)).toEqual([
      { tab: TAB, reader: READER, sent: true },
    ])
    scopeKeysBound(TAB, READER, new Set([KEY]))
    await tick()
    expect(openScopes(page.locks)).toEqual([])
    expect(page.holding()).toEqual([])
  })

  it('a deadline record that cannot be moved at the send still ends the setup at the new deadline', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const page = browser().open()
      const deps = depsFor(page)
      const setup = await open(deps)
      if (typeof setup === 'string') throw new Error(setup)
      // The note is written; the record of the new deadline is not.
      const setItem = page.storage.setItem.bind(page.storage)
      page.storage.setItem = (k: string, v: string) => {
        if (k.startsWith('quilltip-tab-key-setup:')) throw new Error('quota')
        setItem(k, v)
      }
      expect(await setup.sent({ ...request, maxTime: MAX_TIME })).toBe('sent')
      setup.leave()
      // Past the time bound the request may still land: the setup stays.
      await vi.advanceTimersByTimeAsync(300_000 + 1)
      expect(openScopes(page.locks)).toHaveLength(1)
      // Past the grace it ends, record or not.
      await vi.advanceTimersByTimeAsync(CONFIRM_GRACE_MS)
      expect(openScopes(page.locks)).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  it('a setup that ends while sent() waits for the reader’s lock writes nothing and sends nothing', async () => {
    const b = browser()
    const page = b.open()
    const other = b.open()
    const deps = depsFor(page)
    const first = await open(deps)
    const second = await open(deps)
    if (typeof first === 'string' || typeof second === 'string')
      throw new Error('not opened')
    expect(second.joined).toBe(true)
    // Another page holds the reader's lock: this sent() waits for it.
    expect(
      await holdCrossTabLock(readerKeysLock(TAB, READER), other.locks)
    ).toBe('taken')
    const answer = second.sent(request)
    await tick()
    first.end()
    releaseCrossTabLock(readerKeysLock(TAB, READER), other.locks)
    expect(await answer).toBe('ended')
    expect(sentKeyRequests(TAB, READER, page.storage)).toEqual([])
  })

  it('a key noted under another request after the open is never sent', async () => {
    const page = browser().open()
    const setup = await open(depsFor(page))
    if (typeof setup === 'string') throw new Error(setup)
    noteSentKey(
      TAB,
      READER,
      { publicKey: KEY, hash: 'bb'.repeat(32), maxTime: MAX_TIME },
      page.storage
    )
    expect(await setup.sent(request)).toBe('sent-elsewhere')
  })

  it('a second tab that reads a deadline still running is refused, and the first keeps its setup', async () => {
    const b = browser()
    const one = b.open()
    const two = b.open()
    const setup = await open(depsFor(one))
    if (typeof setup === 'string') throw new Error(setup)
    two.sync()
    expect(await open(depsFor(two))).toBe('in-progress')
    expect(setup.signal.aborted).toBe(false)
    expect(one.holding()).toContain(setupLock(TAB, READER))
  })

  it('the deadline follows the ledger clock, not the device clock', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const page = browser().open()
      // The ledger runs a minute behind this device.
      const setup = await openKeySetup(depsFor(page), {
        tab: TAB,
        reader: READER,
        maxTime: MAX_TIME,
        ledgerOffset: -60_000,
        bound: none,
      })
      if (typeof setup === 'string') throw new Error(setup)
      await vi.advanceTimersByTimeAsync(300_000 + 1)
      expect(openScopes(page.locks)).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(openScopes(page.locks)).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  it('sent() reads the time bound on the ledger clock: a device clock behind it sends nothing late', async () => {
    const page = browser().open()
    let now = NOW
    const deps = { ...depsFor(page), now: () => now }
    // The ledger runs two minutes ahead of this device.
    const setup = await openKeySetup(deps, {
      tab: TAB,
      reader: READER,
      maxTime: MAX_TIME,
      ledgerOffset: 120_000,
      bound: none,
    })
    if (typeof setup === 'string') throw new Error(setup)
    // The device reads 200 s later: the ledger is past the time bound.
    now = NOW + 200_000
    expect(await setup.sent({ ...request, maxTime: MAX_TIME })).toBe('ended')
    expect(sentKeyRequests(TAB, READER, page.storage)).toEqual([])
    setup.end()
  })

  it('a second attempt of one page, once the first sent a key, is refused on this page and sends no second key', async () => {
    const page = browser().open()
    const deps = depsFor(page)
    const first = await open(deps)
    if (typeof first === 'string') throw new Error(first)
    expect(await first.sent(request)).toBe('sent')
    expect(await open(deps)).toBe('this-page')
    // An attempt that joined before the send cannot send another key.
    const other = {
      ...request,
      publicKey: 'cd'.repeat(32),
      hash: 'cc'.repeat(32),
    }
    expect(await first.sent(other)).toBe('sent-elsewhere')
    expect(sentKeyRequests(TAB, READER, page.storage)).toHaveLength(1)
  })

  it('a lock held with a stale record from a closed page, by a holder that wrote none, is not taken over before the longest a setup can last', async () => {
    const b = browser()
    const [old, fresh] = [b.open(), b.open()]
    // A page that reloaded left its record; its deadline has passed.
    old.storage.setItem(
      `${SETUP_RECORD_PREFIX}${TAB}|${READER}`,
      JSON.stringify({ deadline: NOW - 60_000, holder: 'gone' })
    )
    // An earlier version takes the lock and writes no record.
    expect(await holdCrossTabLock(setupLock(TAB, READER), old.locks)).toBe(
      'taken'
    )
    fresh.sync()
    let now = NOW
    const deps = { ...depsFor(fresh), now: () => now }
    expect(await open(deps)).toBe('in-progress')
    now += SETUP_LONGEST_MS - 1
    expect(await open(deps)).toBe('in-progress')
    expect(old.holding()).toContain(setupLock(TAB, READER))
  })

  it('a frozen holder that thaws after a take-over neither clears the new record nor sends', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const b = browser()
      const [one, two] = [b.open(), b.open()]
      // A frozen page: the take-over's rejection reaches it only later.
      const frozen: LockManagerLike = {
        request: (name, options, callback) => {
          const asked = one.locks.request(name, options, callback)
          return name === setupLock(TAB, READER)
            ? asked.catch(() => new Promise(() => {}))
            : asked
        },
      }
      let now = NOW
      const first = await open({
        ...depsFor(one),
        locks: () => frozen,
        now: () => now,
      })
      if (typeof first === 'string') throw new Error(first)
      two.sync()
      now = MAX_TIME * 1000 + 1
      expect(await open({ ...depsFor(two), now: () => now })).toBe(
        'in-progress'
      )
      now += SETUP_LONGEST_MS
      // The taker's own request is a fresh one: its bound is ten minutes on.
      const takerBound = Math.floor(now / 1000) + 600
      const taker = await openKeySetup(
        { ...depsFor(two), now: () => now },
        {
          tab: TAB,
          reader: READER,
          maxTime: takerBound,
          ledgerOffset: 0,
          bound: none,
        }
      )
      if (typeof taker === 'string') throw new Error(taker)
      one.sync()
      // It thaws: its sent() refuses, its overdue timer runs.
      expect(first.signal.aborted).toBe(false)
      expect(await first.sent(request)).toBe('ended')
      await vi.advanceTimersByTimeAsync(300_000 + 1)
      expect(first.signal.aborted).toBe(true)
      two.sync()
      expect(
        JSON.parse(
          two.storage.getItem(`${SETUP_RECORD_PREFIX}${TAB}|${READER}`)!
        )
      ).toMatchObject({ deadline: takerBound * 1000 })
      taker.end()
    } finally {
      vi.useRealTimers()
    }
  })

  it('a take-over during the note check refuses the opener before its wallet is asked', async () => {
    const b = browser()
    const [one, two] = [b.open(), b.open()]
    let release: () => void = () => {}
    const slow = () =>
      new Promise<ReadonlySet<string>>(
        (done) => (release = () => done(new Set()))
      )
    const first = openKeySetup(depsFor(one), {
      tab: TAB,
      reader: READER,
      maxTime: MAX_TIME,
      ledgerOffset: 0,
      bound: slow,
    })
    await tick()
    await tick()
    two.sync()
    // The other page's ledger is well past the opener's deadline.
    const late = (offset: number) =>
      openKeySetup(depsFor(two), {
        tab: TAB,
        reader: READER,
        maxTime: MAX_TIME + offset / 1000,
        ledgerOffset: offset,
        bound: none,
      })
    expect(await late(301_000)).toBe('in-progress')
    // The take-over waits for the reader's lock the opener holds.
    const taking = late(301_000 + SETUP_LONGEST_MS)
    await tick()
    release()
    expect(await first).toBe('busy')
    const taker = await taking
    expect(typeof taker).not.toBe('string')
    if (typeof taker !== 'string') taker.end()
  })

  it('binding a key other than the one this setup sent leaves the setup open', async () => {
    const page = browser().open()
    const setup = await open(depsFor(page))
    if (typeof setup === 'string') throw new Error(setup)
    await setup.sent(request)
    scopeKeysBound(TAB, READER, new Set(['ee'.repeat(32)]))
    expect(openScopes(page.locks)).toHaveLength(1)
    scopeKeysBound(TAB, READER, new Set([KEY]))
    expect(openScopes(page.locks)).toEqual([])
  })

  it('a confirming note for a key already bound here does not hold up a new setup', async () => {
    const page = browser().open()
    noteSentKey(TAB, READER, { ...request, maxTime: MAX_TIME }, page.storage)
    const blocked = await open(depsFor(page))
    expect(blocked).toBe('confirming')
    const setup = await openKeySetup(depsFor(page), {
      tab: TAB,
      reader: READER,
      maxTime: MAX_TIME,
      ledgerOffset: 0,
      bound: async () => new Set([KEY]),
    })
    expect(setup).not.toBeTypeOf('string')
    if (typeof setup !== 'string') setup.end()
  })

  it('a record that changes hands during the note check refuses the opener before its wallet', async () => {
    const page = browser().open()
    let release: () => void = () => {}
    const pending = openKeySetup(depsFor(page), {
      tab: TAB,
      reader: READER,
      maxTime: MAX_TIME,
      ledgerOffset: 0,
      bound: () =>
        new Promise<ReadonlySet<string>>(
          (done) => (release = () => done(new Set()))
        ),
    })
    await tick()
    await tick()
    page.storage.setItem(
      `${SETUP_RECORD_PREFIX}${TAB}|${READER}`,
      JSON.stringify({ deadline: NOW + 300_000, holder: 'someone-else' })
    )
    release()
    expect(await pending).toBe('busy')
  })

  it('a holder this page cannot see is taken over at 15 minutes from its sighting, not sooner', async () => {
    const b = browser()
    const [old, fresh] = [b.open(), b.open()]
    expect(await holdCrossTabLock(setupLock(TAB, READER), old.locks)).toBe(
      'taken'
    )
    const now = NOW
    const at = (ms: number) =>
      openKeySetup(
        { ...depsFor(fresh), now: () => ms },
        {
          tab: TAB,
          reader: READER,
          maxTime: Math.floor(ms / 1000) + 300,
          ledgerOffset: 0,
          bound: none,
        }
      )
    expect(await at(now)).toBe('in-progress')
    expect(SETUP_LONGEST_MS).toBe(15 * 60_000)
    expect(await at(now + 5 * 60_000)).toBe('in-progress')
    expect(await at(now + 15 * 60_000 - 1)).toBe('in-progress')
    const taker = await at(now + 15 * 60_000)
    expect(taker).not.toBeTypeOf('string')
    if (typeof taker !== 'string') taker.end()
  })

  it('a holder that took the lock moments ago is not taken over on a sighting from long before', async () => {
    const b = browser()
    const [old1, old2, fresh] = [b.open(), b.open(), b.open()]
    const name = setupLock(TAB, READER)
    const at = (ms: number) =>
      openKeySetup(
        { ...depsFor(fresh), now: () => ms },
        {
          tab: TAB,
          reader: READER,
          maxTime: Math.floor(ms / 1000) + 300,
          ledgerOffset: 0,
          bound: none,
        }
      )
    // An earlier version's tab holds the lock: it is sighted.
    expect(await holdCrossTabLock(name, old1.locks)).toBe('taken')
    expect(await at(NOW)).toBe('in-progress')
    releaseCrossTabLock(name, old1.locks)
    await tick()
    // Hours later another earlier version's tab has just taken the lock.
    expect(await holdCrossTabLock(name, old2.locks)).toBe('taken')
    const later = NOW + 3 * 60 * 60_000
    expect(await at(later)).toBe('in-progress')
    expect(old2.holding()).toContain(name)
    // A new sighting, from now.
    expect(
      JSON.parse(
        fresh.storage.getItem(`${SETUP_RECORD_PREFIX}${TAB}|${READER}`)!
      ).seenHeldUntil
    ).toBe(later + SETUP_LONGEST_MS)
  })

  it('a take-over is allowed from the sighting’s end until 15 minutes after it, and not later', async () => {
    const name = setupLock(TAB, READER)
    const sighted = async () => {
      const b = browser()
      const [old, fresh] = [b.open(), b.open()]
      expect(await holdCrossTabLock(name, old.locks)).toBe('taken')
      const at = (ms: number) =>
        openKeySetup(
          { ...depsFor(fresh), now: () => ms },
          {
            tab: TAB,
            reader: READER,
            maxTime: Math.floor(ms / 1000) + 300,
            ledgerOffset: 0,
            bound: none,
          }
        )
      expect(await at(NOW)).toBe('in-progress')
      return { at, old }
    }
    const end = NOW + 15 * 60_000
    // At its end: taken over.
    {
      const { at, old } = await sighted()
      const taker = await at(end)
      expect(taker).not.toBeTypeOf('string')
      if (typeof taker !== 'string') taker.end()
      expect(old.holding()).not.toContain(name)
    }
    // The last moment of the window: taken over.
    {
      const { at } = await sighted()
      const taker = await at(end + 15 * 60_000 - 1)
      expect(taker).not.toBeTypeOf('string')
      if (typeof taker !== 'string') taker.end()
    }
    // Past the window: a new sighting, not a take-over.
    {
      const { at, old } = await sighted()
      expect(await at(end + 15 * 60_000)).toBe('in-progress')
      expect(old.holding()).toContain(name)
    }
  })

  it('a failed request clears its note and ends the setup', async () => {
    const page = browser().open()
    const deps = depsFor(page)
    const setup = await open(deps)
    if (typeof setup === 'string') throw new Error(setup)
    await setup.sent(request)
    requestFailed(deps, TAB, request.hash)
    await tick()
    expect(sentKeyRequests(TAB, READER, page.storage)).toEqual([])
    expect(page.holding()).toEqual([])
  })

  it('refuses another tab, joins this page, and refuses while a sent request may land', async () => {
    const b = browser()
    const [one, two] = [b.open(), b.open()]
    const first = await open(depsFor(one))
    if (typeof first === 'string') throw new Error(first)
    expect(await open(depsFor(two))).toBe('in-progress')
    const again = await open(depsFor(one))
    if (typeof again === 'string') throw new Error(again)
    expect(again.joined).toBe(true)
    await first.sent(request)
    first.end()
    await tick()
    two.sync()
    // Ended, but its request may still land: no new key yet.
    expect(await open(depsFor(two))).toBe('confirming')
    await tick()
    const later = {
      ...depsFor(two),
      now: () => request.maxTime * 1000 + CONFIRM_GRACE_MS + 1,
    }
    const free = await open(later)
    expect(typeof free).not.toBe('string')
  })

  it('a sent() after the setup ended, or after its time bound, sends nothing', async () => {
    const page = browser().open()
    let now = NOW
    const deps = { ...depsFor(page), now: () => now }
    const setup = await open(deps)
    if (typeof setup === 'string') throw new Error(setup)
    now = MAX_TIME * 1000
    expect(await setup.sent({ ...request, maxTime: MAX_TIME })).toBe('ended')
    setup.end()
    expect(await setup.sent(request)).toBe('ended')
    expect(sentKeyRequests(TAB, READER, page.storage)).toEqual([])
  })

  it('a key noted under another request is never sent again', async () => {
    const page = browser().open()
    noteSentKey(TAB, READER, { ...request, hash: 'other' }, page.storage)
    const deps = depsFor(page)
    // That note counts while it may land: the setup is refused at once.
    expect(await open(deps)).toBe('confirming')
  })

  it('a holder past its recorded deadline is taken over only after the longest a setup can last, and its sent() refuses', async () => {
    const b = browser()
    const [one, two] = [b.open(), b.open()]
    let now = NOW
    const first = await open({ ...depsFor(one), now: () => now })
    if (typeof first === 'string') throw new Error(first)
    two.sync()
    now = MAX_TIME * 1000 + 1
    // Past its deadline, the holder may be one this page cannot see: it is
    // marked as seen held, not taken over.
    expect(await open({ ...depsFor(two), now: () => now })).toBe('in-progress')
    now += SETUP_LONGEST_MS - 1
    expect(await open({ ...depsFor(two), now: () => now })).toBe('in-progress')
    now += 1
    const taker = await open({ ...depsFor(two), now: () => now })
    expect(typeof taker).not.toBe('string')
    await tick()
    expect(first.signal.aborted).toBe(true)
    expect(await first.sent(request)).toBe('ended')
  })

  it('is busy, never “cannot use”, when a lock request fails in a browser that has locks', async () => {
    const page = browser().open()
    for (const failing of [
      setupLock(TAB, READER),
      readerKeysLock(TAB, READER),
    ]) {
      const locks: LockManagerLike = {
        request: (name, options, callback) =>
          name === failing
            ? Promise.reject(new Error('refused'))
            : page.locks.request(name, options, callback),
      }
      expect(
        await open({ ...depsFor(page), locks: () => locks }),
        failing
      ).toBe('busy')
      await tick()
      expect(page.holding(), failing).toEqual([])
    }
  })

  it('cannot keep a key without Web Locks, or without storage', async () => {
    const page = browser().open()
    expect(await open({ ...depsFor(page), locks: () => null })).toBe(
      'cannot-keep'
    )
    expect(await open({ ...depsFor(page), storage: () => null })).toBe(
      'cannot-keep'
    )
  })

  it('a note an earlier version left while a wallet was open counts as nothing, and goes once it cannot land', async () => {
    const page = browser().open()
    noteSentKey(
      TAB,
      READER,
      { ...request, maxTime: NOW / 1000 - 3_600, approving: true },
      page.storage
    )
    const setup = await open(depsFor(page))
    expect(typeof setup).not.toBe('string')
    expect(sentKeyRequests(TAB, READER, page.storage)).toEqual([])
    const held = [{ publicKey: KEY, keyIds: [] as number[] }]
    noteSentKey(TAB, READER, { ...request, approving: true }, page.storage)
    expect(
      keysThatCount(held, sentKeyRequests(TAB, READER, page.storage), NOW)
    ).toEqual([])
  })

  it('sign-out ends a setup that sent nothing at once', async () => {
    const page = browser().open()
    const setup = await open(depsFor(page))
    expect(typeof setup).not.toBe('string')
    expect(await settleKeySetups(1_000, page.locks)).toEqual([])
    await tick()
    expect(page.holding()).toEqual([])
  })
})

describe('the reader’s lock', () => {
  it('is waited for a bounded time in the browser', async () => {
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

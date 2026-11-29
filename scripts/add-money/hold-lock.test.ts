import { describe, expect, it, vi } from 'vitest'
import {
  crossTabLocks,
  holdCrossTabLock,
  releaseCrossTabLock,
} from '@/lib/browser/crossTabLock'
import { browser } from './stand-ins'

const NAME = 'quilltip:test:one'

describe('holdCrossTabLock', () => {
  it('gives a name to one open page, keeps it, and frees it when that page closes', async () => {
    const b = browser()
    const [one, two] = [b.open(), b.open()]
    expect(await holdCrossTabLock(NAME, one.locks)).toBe('taken')
    // Held already by this page: not this call's to release.
    expect(await holdCrossTabLock(NAME, one.locks)).toBe('mine')
    expect(await holdCrossTabLock(NAME, two.locks)).toBe('held')
    one.close()
    expect(await holdCrossTabLock(NAME, two.locks)).toBe('taken')
  })

  it('frees a name on release', async () => {
    const b = browser()
    const [one, two] = [b.open(), b.open()]
    expect(await holdCrossTabLock(NAME, one.locks)).toBe('taken')
    expect(await holdCrossTabLock(NAME, two.locks)).toBe('held')
    releaseCrossTabLock(NAME, one.locks)
    // The browser frees it after the callback's promise settles.
    await new Promise((r) => setTimeout(r, 0))
    expect(await holdCrossTabLock(NAME, two.locks)).toBe('taken')
    // This page's record of it went with the release (M19).
    expect(await holdCrossTabLock(NAME, one.locks)).toBe('held')
  })

  it('is unsupported without locks, or when the request fails', async () => {
    expect(await holdCrossTabLock(NAME, null)).toBe('unsupported')
    expect(
      await holdCrossTabLock(NAME, {
        request: () => Promise.reject(new Error('no')),
      })
    ).toBe('unsupported')
    expect(
      await holdCrossTabLock(NAME, {
        request: () => {
          throw new Error('SecurityError')
        },
      })
    ).toBe('unsupported')
  })
})

describe('crossTabLocks', () => {
  it('is the browser’s manager, or null where it has none', () => {
    const locks = browser().open().locks
    try {
      vi.stubGlobal('navigator', { locks })
      expect(crossTabLocks()).toBe(locks)
      vi.stubGlobal('navigator', {})
      expect(crossTabLocks()).toBeNull()
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

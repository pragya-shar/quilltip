import { describe, expect, it, vi } from 'vitest'
import {
  keyCheckOf,
  keyHoldOf,
  type KeyChecks,
} from '@/components/read/protectedKey'
import { noteOf } from '@/components/read/sheets/NoKeyTip'
import { lineAddress } from '@/components/read/sheets/lineAddress'

function checks(store: boolean[], engine: boolean[]) {
  const s = [...store]
  const e = [...engine]
  return {
    store: vi.fn(async () => s.shift() ?? true),
    engine: vi.fn(async (_fresh: boolean) => e.shift() ?? true),
    wait: vi.fn(async () => {}),
  } satisfies KeyChecks
}

describe('keyHoldOf', () => {
  it('an unread or ready device is not checked', async () => {
    const c = checks([], [])
    expect(await keyHoldOf(null, c)).toBe('unknown')
    expect(await keyHoldOf(undefined, c)).toBe('unknown')
    expect(await keyHoldOf('ready', c)).toBe('unknown')
    expect(await keyHoldOf('unchecked', c)).toBe('unknown')
    expect(c.store).not.toHaveBeenCalled()
    expect(c.engine).not.toHaveBeenCalled()
  })

  it('a store and an engine that pass are "yes"', async () => {
    expect(await keyHoldOf('none', checks([true], [true]))).toBe('yes')
  })

  it('one storage error is not "cannot": the store is opened again', async () => {
    const c = checks([false, true], [true])
    expect(await keyHoldOf('storage-unavailable', c)).toBe('yes')
    expect(c.store).toHaveBeenCalledTimes(2)
    expect(c.wait).toHaveBeenCalledWith(300)
  })

  it('no Web Locks is "no" at once, with no check', async () => {
    const c = checks([], [])
    expect(await keyHoldOf('storage-unavailable', c, 'no-lock')).toBe('no')
    expect(c.store).not.toHaveBeenCalled()
  })

  it('no storage is checked again, as any storage error', async () => {
    const c = checks([false, true], [true])
    expect(await keyHoldOf('storage-unavailable', c, 'no-storage')).toBe('yes')
  })

  it('a store that fails twice is "no", after the engine passed', async () => {
    const c = checks([false, false], [])
    expect(await keyHoldOf('storage-unavailable', c)).toBe('no')
    expect(c.engine).toHaveBeenCalledTimes(1)
  })

  it('one engine failure is not "cannot": the repeat is a fresh check', async () => {
    const c = checks([true], [false, true])
    expect(await keyHoldOf('none', c)).toBe('yes')
    expect(c.engine.mock.calls.map(([fresh]) => fresh)).toEqual([false, true])
  })

  it('an engine that fails twice is "no", and the store is not checked', async () => {
    const c = checks([true], [false, false])
    expect(await keyHoldOf('gone', c)).toBe('no')
    expect(c.engine).toHaveBeenCalledTimes(2)
    expect(c.store).not.toHaveBeenCalled()
  })
})

describe('a check that throws is a failed try, never a rejection', () => {
  const throwing = (results: (boolean | 'throw')[]) => {
    const r = [...results]
    return vi.fn(async (_fresh: boolean) => {
      const next = r.shift() ?? true
      if (next === 'throw') throw new Error('CRYPTO_UNAVAILABLE')
      return next
    })
  }

  it('an engine that throws once is tried again, fresh, and its pass counts', async () => {
    const engine = throwing(['throw', true])
    const c = { ...checks([true], []), engine }
    expect(await keyCheckOf('none', c)).toEqual({ hold: 'yes', cause: null })
    expect(engine.mock.calls.map(([fresh]) => fresh)).toEqual([false, true])
  })

  it('an engine that throws on both tries is not known: the set-up stays', async () => {
    const c = { ...checks([], []), engine: throwing(['throw', 'throw']) }
    expect(await keyCheckOf('none', c)).toEqual({
      hold: 'unknown',
      cause: null,
    })
    expect(c.store).not.toHaveBeenCalled()
  })

  it('one throw and one "no" prove nothing either: not known', async () => {
    const c = { ...checks([], []), engine: throwing([false, 'throw']) }
    expect((await keyCheckOf('none', c)).hold).toBe('unknown')
  })

  it('a store check that throws before its promise is a store that cannot open', async () => {
    const c: KeyChecks = {
      store: () => {
        throw new Error('IndexedDB is not available in this browser.')
      },
      engine: async () => true,
      wait: async () => {},
    }
    await expect(keyCheckOf('storage-unavailable', c)).resolves.toEqual({
      hold: 'no',
      cause: 'no-storage',
    })
  })

  it('the live checks with no IndexedDB at all: the choices, not a rejection', async () => {
    expect((globalThis as { indexedDB?: unknown }).indexedDB).toBeUndefined()
    const result = await keyCheckOf('storage-unavailable', {
      ...(await import('@/components/read/protectedKey')).liveKeyChecks,
      wait: async () => {},
    })
    expect(result).toEqual({ hold: 'no', cause: 'no-storage' })
  })
})

describe('keyCheckOf: the cause of a "no"', () => {
  it('no Web Locks, a store that cannot open, or an engine that fails', async () => {
    expect(
      await keyCheckOf('storage-unavailable', checks([], []), 'no-lock')
    ).toEqual({ hold: 'no', cause: 'no-lock' })
    expect(
      await keyCheckOf('storage-unavailable', checks([false, false], []))
    ).toEqual({ hold: 'no', cause: 'no-storage' })
    expect(await keyCheckOf('none', checks([], [false, false]))).toEqual({
      hold: 'no',
      cause: null,
    })
    expect(await keyCheckOf('none', checks([], []))).toEqual({
      hold: 'yes',
      cause: null,
    })
  })
})

describe('the choices sheet names the cause', () => {
  it('a store that does not open: site data, with no claim of a private window', () => {
    expect(noteOf('no-storage', true)).toBe(
      'This browser cannot save what tipping needs on this device. Your balance stays as it is. Allowing site data for Quilltip, or another browser, may fix this.'
    )
    expect(noteOf('no-storage', false)).toBe(
      'This browser cannot save what tipping needs on this device. Allowing site data for Quilltip, or another browser, may fix this.'
    )
  })
  it('no Web Locks, an engine that cannot, or no known cause: an updated browser', () => {
    for (const cause of ['no-lock', null] as const) {
      expect(noteOf(cause, true)).toBe(
        'This browser cannot tip from your balance. Your balance stays as it is, and an updated browser can tip from it.'
      )
      expect(noteOf(cause, false)).toBe(
        'This browser cannot tip from a balance. In an updated browser you can add money and tip.'
      )
    }
  })
  it('no sentence names a private window or a normal one', () => {
    for (const cause of ['no-lock', 'no-storage', null] as const)
      for (const funded of [true, false])
        expect(noteOf(cause, funded)).not.toMatch(/private|normal window/i)
  })
})

describe('lineAddress', () => {
  it('an opaque origin ("null") gives the root path, never a throw', () => {
    expect(lineAddress('null', '/tomas/ledger', 's-1-0')).toBe('/')
  })

  it('the article with the line anchor, on the given origin', () => {
    expect(lineAddress('https://quilltip.me', '/tomas/a-walk', 's-3-1')).toBe(
      'https://quilltip.me/tomas/a-walk#s-3-1'
    )
  })
  it('the article alone when no line is chosen', () => {
    expect(lineAddress('https://quilltip.me', '/tomas/a-walk', null)).toBe(
      'https://quilltip.me/tomas/a-walk'
    )
  })
  it('never another origin, whatever the path says', () => {
    for (const href of [
      '//evil.test/x',
      '/\\evil.test',
      'https://evil.test',
      '/\t/evil.test/x',
      '/\r/evil.test/x',
      '/\n/evil.test/x',
    ])
      expect(
        new URL(lineAddress('https://quilltip.me', href, 's-1')).origin
      ).toBe('https://quilltip.me')
  })
})

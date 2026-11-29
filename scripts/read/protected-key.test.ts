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

  it('a store that fails twice is "no"', async () => {
    const c = checks([false, false], [])
    expect(await keyHoldOf('storage-unavailable', c)).toBe('no')
    expect(c.engine).not.toHaveBeenCalled()
  })

  it('one engine failure is not "cannot": the repeat is a fresh check', async () => {
    const c = checks([true], [false, true])
    expect(await keyHoldOf('none', c)).toBe('yes')
    expect(c.engine.mock.calls.map(([fresh]) => fresh)).toEqual([false, true])
  })

  it('an engine that fails twice is "no", and no more checks are made', async () => {
    const c = checks([true], [false, false])
    expect(await keyHoldOf('gone', c)).toBe('no')
    expect(c.engine).toHaveBeenCalledTimes(2)
  })
})

describe('keyCheckOf: the cause of a "no"', () => {
  it('no Web Locks, a store that cannot open, or an engine that fails', async () => {
    expect(
      await keyCheckOf('storage-unavailable', checks([], []), 'no-lock')
    ).toEqual({ hold: 'no', cause: 'no-lock' })
    expect(
      await keyCheckOf('storage-unavailable', checks([false, false], []))
    ).toEqual({ hold: 'no', cause: 'private' })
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
  it('no Web Locks', () => {
    expect(noteOf('no-lock', true, true)).toBe(
      'This browser cannot tip from your balance. Your balance stays as it is, and an updated browser can tip from it.'
    )
    expect(noteOf('no-lock', false, true)).toBe(
      'This browser cannot tip from a balance. In an updated browser you can add money and tip.'
    )
  })
  it('a private window, on a line or the article', () => {
    expect(noteOf('private', true, true)).toBe(
      'A private window cannot tip from your balance. Your balance stays as it is. Open this line in a normal window to tip.'
    )
    expect(noteOf('private', true, false)).toBe(
      'A private window cannot tip from your balance. Your balance stays as it is. Open this article in a normal window to tip.'
    )
    expect(noteOf('private', false, true)).toBe(
      'A private window cannot tip from a balance. In a normal window you can add money and tip.'
    )
  })
  it('no known cause keeps the general words', () => {
    expect(noteOf(null, true, true)).toBe(
      'This browser cannot tip from your balance. Your balance stays as it is, and you can tip from it in a normal window of an updated browser.'
    )
    expect(noteOf(null, false, true)).toBe(
      'This browser cannot tip from a balance. In a normal window of an updated browser you can add money and tip.'
    )
  })
})

describe('lineAddress', () => {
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

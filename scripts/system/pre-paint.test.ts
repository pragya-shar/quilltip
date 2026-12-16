import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import {
  PRE_PAINT_SCRIPT,
  TIP_ACCEPTED_KEY,
  forgetTipAcceptedHere,
  markTipAcceptedHere,
} from '@/shell/prePaint'

/** Runs the script against a stand-in page, as the browser would. */
function run(storage: Record<string, string> = {}) {
  const listeners: Record<string, ((event: unknown) => void)[]> = {}
  const root = {
    dataset: {} as Record<string, string>,
    attrs: {} as Record<string, string>,
    setAttribute(k: string, v: string) {
      this.attrs[k] = v
    },
  }
  const keys = Object.keys(storage)
  runInNewContext(PRE_PAINT_SCRIPT, {
    document: { documentElement: root },
    localStorage: {
      getItem: (k: string) => storage[k] ?? null,
      key: (i: number) => keys[i] ?? null,
      length: keys.length,
    },
    addEventListener: (type: string, fn: (event: unknown) => void) =>
      (listeners[type] ??= []).push(fn),
  })
  return { root, listeners }
}

describe('the pre-paint script', () => {
  it('sets the stored theme and the held session', () => {
    const { root } = run({ theme: 'dark', __convexAuthJWT_x: 't' })
    expect(root.dataset.theme).toBe('dark')
    expect(root.attrs['data-session']).toBe('held')
  })

  it('marks a device that has had a tip accepted, and only then', () => {
    expect(run({ 'quilltip:tip-accepted-here': '1' }).root.attrs).toEqual({
      'data-tip-accepted-here': '',
    })
    expect(run({}).root.attrs['data-tip-accepted-here']).toBeUndefined()
    expect(
      run({ 'quilltip:tip-accepted-here': 'yes' }).root.attrs[
        'data-tip-accepted-here'
      ]
    ).toBeUndefined()
  })

  it('the mark is written by name, and a blocked storage is no error', () => {
    const written: Record<string, string> = {}
    markTipAcceptedHere({ setItem: (k, v) => void (written[k] = v) })
    expect(written).toEqual({ [TIP_ACCEPTED_KEY]: '1' })
    expect(() =>
      markTipAcceptedHere({
        setItem: () => {
          throw new Error('blocked')
        },
      })
    ).not.toThrow()
  })

  it('sign-out forgets the mark, and a blocked storage is no error', () => {
    const store: Record<string, string> = { [TIP_ACCEPTED_KEY]: '1' }
    forgetTipAcceptedHere({ removeItem: (k) => void delete store[k] })
    expect(store).toEqual({})
    expect(() =>
      forgetTipAcceptedHere({
        removeItem: () => {
          throw new Error('blocked')
        },
      })
    ).not.toThrow()
  })

  it('starts no view transition work', () => {
    const { listeners } = run()
    expect(Object.keys(listeners)).toEqual([])
  })

  it('never throws, even with storage blocked', () => {
    expect(() =>
      runInNewContext(PRE_PAINT_SCRIPT, {
        document: { documentElement: { dataset: {} } },
        get localStorage() {
          throw new Error('blocked')
        },
        addEventListener: () => {},
      })
    ).not.toThrow()
  })
})

import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  bindSignOutStop,
  noteUnconfirmedStops,
  signOutStop,
  unconfirmedStops,
} from '@/lib/payments/signOutStop'

function memoryStorage(): Storage {
  const map = new Map<string, string>()
  return {
    get length() {
      return map.size
    },
    key: (i: number) => [...map.keys()][i] ?? null,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
    clear: () => map.clear(),
  }
}

let unbind: (() => void) | null = null
afterEach(() => {
  unbind?.()
  unbind = null
})

describe('the engine stops quick tips at sign-out', () => {
  it('for the reader it is bound to only', async () => {
    const stop = vi.fn(async (_keyId: number) => {})
    unbind = bindSignOutStop({
      userId: 'reader-a',
      live: [1],
      heldKeyIds: async () => [1],
      stop,
      store: memoryStorage(),
    })
    await signOutStop.run('reader-b')
    expect(stop).not.toHaveBeenCalled()
    await signOutStop.run('reader-a')
    expect(stop).toHaveBeenCalledWith(1)
  })

  it('stops the live keys this browser holds, and no others', async () => {
    const stop = vi.fn(async (_keyId: number) => {})
    unbind = bindSignOutStop({
      userId: 'reader-a',
      // 1 is held but turned off; 4 is live on another device.
      live: [2, 3, 4],
      heldKeyIds: async () => [1, 2, 3],
      stop,
      store: memoryStorage(),
    })
    await signOutStop.run('reader-a')
    expect(stop.mock.calls.map(([id]) => id).sort()).toEqual([2, 3])
  })

  it('tries again, when bound, the stops a sign-out did not confirm, for keys still live', async () => {
    const store = memoryStorage()
    noteUnconfirmedStops('reader-a', [5, 6], [], store)
    const stop = vi.fn(async (_keyId: number) => {})
    unbind = bindSignOutStop({
      userId: 'reader-a',
      live: [5],
      heldKeyIds: async () => [],
      stop,
      store,
    })
    await vi.waitFor(() => expect(stop).toHaveBeenCalledWith(5))
    expect(stop).not.toHaveBeenCalledWith(6)
    await vi.waitFor(() =>
      expect(unconfirmedStops('reader-a', store)).toEqual([6])
    )
  })

  it('keeps a stop the server did not confirm noted for the next sign-in', async () => {
    const store = memoryStorage()
    unbind = bindSignOutStop({
      userId: 'reader-a',
      live: [7],
      heldKeyIds: async () => [7],
      stop: async () => {
        throw new Error('offline')
      },
      store,
    })
    await signOutStop.run('reader-a')
    expect(unconfirmedStops('reader-a', store)).toEqual([7])
  })
})

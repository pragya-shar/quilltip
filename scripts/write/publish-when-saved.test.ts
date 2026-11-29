import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  HEAR_ROW_MS,
  PUBLISH_WAIT_MS,
  publishWhenSaved,
  retryBase,
  type SavingDraft,
} from '../../lib/drafts/publishWhenSaved'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
})
afterEach(() => {
  vi.useRealTimers()
})

function draft(saves: 'never' | number): SavingDraft & { saved: boolean } {
  const state = {
    saved: false,
    serverId: 'a00001',
    record: { baseUpdatedAt: 1_234 as number | null },
    get status() {
      return { kind: state.saved ? 'saved' : 'saving' }
    },
    saveNow: async () => {},
    settled: () =>
      saves === 'never'
        ? new Promise<void>(() => {})
        : new Promise<void>((resolve) =>
            setTimeout(() => {
              state.saved = true
              resolve()
            }, saves)
          ),
  }
  return state
}

describe('publishing waits for the latest words, for a while', () => {
  it('offline: after ten seconds nothing is published, and the sheet says the words are not saved yet', async () => {
    const publish = vi.fn(async () => 'live')
    const outcome = publishWhenSaved({
      session: draft('never'),
      publish,
      stillOpen: () => true,
    })
    await vi.advanceTimersByTimeAsync(PUBLISH_WAIT_MS)
    await expect(outcome).resolves.toEqual({ kind: 'not-saved' })
    expect(PUBLISH_WAIT_MS).toBe(10_000)
    // Back online later: still nothing.
    await vi.advanceTimersByTimeAsync(60_000)
    expect(publish).not.toHaveBeenCalled()
  })

  it('the writer leaves the sheet while it waits: nothing is published once the words are saved', async () => {
    const publish = vi.fn(async () => 'live')
    let open = true
    const outcome = publishWhenSaved({
      session: draft(5_000),
      publish,
      stillOpen: () => open,
    })
    await vi.advanceTimersByTimeAsync(1_000)
    open = false
    await vi.advanceTimersByTimeAsync(5_000)
    await expect(outcome).resolves.toEqual({ kind: 'left' })
    expect(publish).not.toHaveBeenCalled()
  })

  it('saved, but the client is offline: nothing is sent, so nothing can publish later', async () => {
    const publish = vi.fn(async () => 'live')
    const outcome = publishWhenSaved({
      session: draft(0),
      publish,
      stillOpen: () => true,
      online: () => false,
    })
    await vi.advanceTimersByTimeAsync(0)
    await expect(outcome).resolves.toEqual({ kind: 'offline' })
    expect(publish).not.toHaveBeenCalled()
  })

  it('saved within the wait: published as saved', async () => {
    const publish = vi.fn(async (id: string, base: number) => `${id}@${base}`)
    const outcome = publishWhenSaved({
      session: draft(2_000),
      publish,
      stillOpen: () => true,
    })
    await vi.advanceTimersByTimeAsync(2_000)
    await expect(outcome).resolves.toEqual({
      kind: 'published',
      result: 'a00001@1234',
    })
  })
})

describe('a publish refused as changed is asked again only with the words the writer saw', () => {
  /** A draft whose account copy arrives later: its base time and words. */
  function hearing(base: number, words: string) {
    const listeners = new Set<() => void>()
    const draft = {
      record: { baseUpdatedAt: base as number | null, baseFingerprint: words },
      subscribe: (listener: () => void) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
    }
    const hear = (at: number, heard: string) => {
      draft.record.baseUpdatedAt = at
      draft.record.baseFingerprint = heard
      listeners.forEach((listener) => listener())
    }
    return { draft, hear, listeners }
  }

  it('the time moved and the words did not (a mint, a tip): asked again at the account’s time', async () => {
    const { draft, hear, listeners } = hearing(100, 'what I saw')
    const retry = retryBase(draft, 200, 'what I saw')
    hear(200, 'what I saw')
    await expect(retry).resolves.toBe(200)
    expect(listeners.size).toBe(0)
  })

  it('another device’s words at that time: never published, the refusal stands', async () => {
    const { draft, hear } = hearing(100, 'what I saw')
    const retry = retryBase(draft, 200, 'what I saw')
    hear(200, 'another device wrote this')
    await expect(retry).resolves.toBeNull()
  })

  it('a later copy that still holds the words: asked again at that time', async () => {
    const { draft, hear } = hearing(100, 'what I saw')
    const retry = retryBase(draft, 200, 'what I saw')
    hear(150, 'what I saw')
    hear(250, 'what I saw')
    await expect(retry).resolves.toBe(250)
  })

  it('a subscription that calls its listener at once is still ended', async () => {
    const listeners = new Set<() => void>()
    const draft = {
      record: {
        baseUpdatedAt: 200 as number | null,
        baseFingerprint: 'what I saw',
      },
      subscribe: (listener: () => void) => {
        listeners.add(listener)
        listener()
        return () => listeners.delete(listener)
      },
    }
    await expect(retryBase(draft, 200, 'what I saw')).resolves.toBe(200)
    expect(listeners.size).toBe(0)
  })

  it('the copy is not heard in time, or there is nothing to compare: the refusal stands', async () => {
    const { draft } = hearing(100, 'what I saw')
    const retry = retryBase(draft, 200, 'what I saw')
    vi.advanceTimersByTime(HEAR_ROW_MS)
    await expect(retry).resolves.toBeNull()
    await expect(retryBase(draft, undefined, 'what I saw')).resolves.toBeNull()
    await expect(retryBase(draft, 200, null)).resolves.toBeNull()
  })
})

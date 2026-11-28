import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  PUBLISH_WAIT_MS,
  publishWhenSaved,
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

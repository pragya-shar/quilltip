/**
 * The passkey flow loaded after the page (lib/passkey/loader.ts): a tap
 * while the code loads is not lost silently, a failed load is tried again,
 * and a tap once ready opens the system sheet inside that tap.
 */
import { describe, expect, it, vi } from 'vitest'
import {
  BUSY_RETRY_MS,
  LOAD_TIMEOUT_MS,
  createFlowLoader,
  type LoadedFlow,
} from '../../lib/passkey/loader'

function fakeFlow() {
  const result = Promise.resolve({ ok: true } as const)
  return {
    prepare: vi.fn(async () => ({})),
    hasFresh: vi.fn(() => true),
    run: vi.fn(() => result),
    dispose: vi.fn(),
    result,
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const tick = () => new Promise((r) => setTimeout(r, 0))

describe('createFlowLoader', () => {
  it('is busy while the code loads: a tap then starts nothing and is shown as waiting', async () => {
    const chunk = deferred<LoadedFlow>()
    const loader = createFlowLoader(() => chunk.promise)
    const seen: string[] = []
    loader.subscribe(() => seen.push(loader.state()))
    loader.start()
    expect(loader.state()).toBe('loading')
    expect(loader.run()).toBeNull()
    // Starting again while loading asks nothing more.
    loader.start()
    const flow = fakeFlow()
    chunk.resolve(flow)
    await tick()
    expect(loader.state()).toBe('ready')
    expect(seen).toEqual(['loading', 'ready'])
    expect(flow.prepare).toHaveBeenCalledTimes(1)
    expect(flow.run).not.toHaveBeenCalled()
  })

  it('once ready, a tap runs the flow at once, inside the tap', async () => {
    const flow = fakeFlow()
    const loader = createFlowLoader(async () => flow)
    loader.start()
    await tick()
    const started = loader.run()
    // Called synchronously: nothing was awaited between the tap and run().
    expect(flow.run).toHaveBeenCalledTimes(1)
    expect(started).toBe(flow.result)
  })

  it('a failed load says so, and the next tap loads it again', async () => {
    const flow = fakeFlow()
    const load = vi
      .fn<() => Promise<LoadedFlow>>()
      .mockRejectedValueOnce(new Error('chunk failed'))
      .mockResolvedValueOnce(flow)
    const loader = createFlowLoader(load)
    loader.start()
    await tick()
    expect(loader.state()).toBe('failed')
    // The tap after a failure loads again; it opens no sheet itself.
    expect(loader.run()).toBeNull()
    expect(loader.state()).toBe('loading')
    await tick()
    expect(loader.state()).toBe('ready')
    expect(load).toHaveBeenCalledTimes(2)
    expect(loader.run()).toBe(flow.result)
  })

  it('a tap before anything was asked starts the load', async () => {
    const flow = fakeFlow()
    const loader = createFlowLoader(async () => flow)
    expect(loader.state()).toBe('idle')
    expect(loader.run()).toBeNull()
    expect(loader.state()).toBe('loading')
    await tick()
    expect(loader.state()).toBe('ready')
  })

  it('a flow that loads after the screen closed is dropped', async () => {
    const chunk = deferred<LoadedFlow>()
    const loader = createFlowLoader(() => chunk.promise)
    loader.start()
    loader.dispose()
    const flow = fakeFlow()
    chunk.resolve(flow)
    await tick()
    expect(flow.dispose).toHaveBeenCalledTimes(1)
    expect(flow.prepare).not.toHaveBeenCalled()
  })

  it('stays busy until the challenge is held, so a tap never waits for the network', async () => {
    const challenge = deferred<unknown>()
    const flow = { ...fakeFlow(), prepare: vi.fn(() => challenge.promise) }
    const loader = createFlowLoader(async () => flow)
    loader.start()
    await tick()
    // The code is here, the challenge is not: still busy, a tap does nothing.
    expect(loader.state()).toBe('loading')
    expect(loader.run()).toBeNull()
    expect(flow.run).not.toHaveBeenCalled()
    challenge.resolve({})
    await tick()
    expect(loader.state()).toBe('ready')
  })

  it('a failed challenge fetch says so, and the next tap fetches it again with the code already loaded', async () => {
    const flow = {
      ...fakeFlow(),
      prepare: vi
        .fn<() => Promise<unknown>>()
        .mockRejectedValueOnce(new Error('offline'))
        .mockResolvedValueOnce({}),
    }
    const load = vi.fn(async () => flow as LoadedFlow)
    const loader = createFlowLoader(load)
    loader.start()
    await tick()
    expect(loader.state()).toBe('failed')
    expect(loader.run()).toBeNull()
    await tick()
    expect(loader.state()).toBe('ready')
    expect(load).toHaveBeenCalledTimes(1)
    expect(flow.prepare).toHaveBeenCalledTimes(2)
  })

  it('after a run, busy again until the next challenge is held', async () => {
    const next = deferred<unknown>()
    let ended!: () => void
    const done = new Promise<{ ok: false; failure: { kind: 'cancelled' } }>(
      (r) => (ended = () => r({ ok: false, failure: { kind: 'cancelled' } }))
    )
    const flow = {
      ...fakeFlow(),
      prepare: vi
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce({})
        .mockImplementationOnce(() => next.promise),
      run: vi.fn(() => done),
    }
    const loader = createFlowLoader(async () => flow as LoadedFlow)
    loader.start()
    await tick()
    expect(loader.state()).toBe('ready')
    expect(loader.run()).toBe(done)
    // The challenge was used: busy while the run goes and until the next.
    expect(loader.state()).toBe('loading')
    ended()
    await tick()
    expect(loader.state()).toBe('loading')
    expect(loader.run()).toBeNull()
    next.resolve({})
    await tick()
    expect(loader.state()).toBe('ready')
  })

  it('a run that rejects (answered on a page that loads afresh): its caller hears it, the loader fetches the next challenge, and nothing is left unhandled', async () => {
    const moved = Object.assign(new Error('moved'), { name: 'AccountMoved' })
    const flow = {
      ...fakeFlow(),
      run: vi.fn(() => Promise.reject(moved)),
    }
    const loader = createFlowLoader(async () => flow as unknown as LoadedFlow)
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    try {
      loader.start()
      await tick()
      await expect(loader.run()).rejects.toBe(moved)
      await tick()
      await tick()
      expect(loader.state()).toBe('ready')
      expect(flow.prepare).toHaveBeenCalledTimes(2)
      expect(unhandled).not.toHaveBeenCalled()
    } finally {
      process.off('unhandledRejection', unhandled)
    }
  })

  it('ready but with no fresh challenge (ended, renewal failed, timers held back): a tap fetches and opens nothing', async () => {
    const flow = fakeFlow()
    const loader = createFlowLoader(async () => flow)
    loader.start()
    await tick()
    expect(loader.state()).toBe('ready')
    flow.hasFresh.mockReturnValue(false)
    expect(loader.run()).toBeNull()
    expect(flow.run).not.toHaveBeenCalled()
    expect(loader.state()).toBe('loading')
    flow.hasFresh.mockReturnValue(true)
    await tick()
    expect(loader.state()).toBe('ready')
    expect(flow.prepare).toHaveBeenCalledTimes(2)
  })

  it('a renewal that failed (refresh) turns ready into failed when the fetch fails again', async () => {
    const flow = {
      ...fakeFlow(),
      prepare: vi
        .fn<() => Promise<unknown>>()
        .mockResolvedValueOnce({})
        .mockRejectedValueOnce(new Error('offline')),
    }
    const loader = createFlowLoader(async () => flow as LoadedFlow)
    loader.start()
    await tick()
    flow.hasFresh.mockReturnValue(false)
    loader.refresh()
    expect(loader.state()).toBe('loading')
    await tick()
    expect(loader.state()).toBe('failed')
  })

  it('refresh leaves a button with a fresh challenge alone', async () => {
    const flow = fakeFlow()
    const loader = createFlowLoader(async () => flow)
    loader.start()
    await tick()
    loader.refresh()
    expect(loader.state()).toBe('ready')
    expect(flow.prepare).toHaveBeenCalledTimes(1)
  })

  it('a permanent refusal is unavailable, and no tap asks again', async () => {
    for (const code of ['PASSKEY_UNAVAILABLE', 'ORIGIN_NOT_ALLOWED']) {
      const flow = {
        ...fakeFlow(),
        prepare: vi.fn(async () => {
          throw Object.assign(new Error('x'), { data: { code } })
        }),
      }
      const loader = createFlowLoader(async () => flow as LoadedFlow)
      loader.start()
      await tick()
      expect(loader.state()).toBe('unavailable')
      expect(loader.run()).toBeNull()
      await tick()
      expect(loader.state()).toBe('unavailable')
      expect(flow.prepare).toHaveBeenCalledTimes(1)
    }
  })

  it('a retired page reads retired: no tap asks for a challenge again, and a run it refuses ends there', async () => {
    const refused = () =>
      Object.assign(new Error('x'), { data: { code: 'PAGE_RETIRED' } })
    const flow = {
      ...fakeFlow(),
      prepare: vi.fn(async () => {
        throw refused()
      }),
    }
    const loader = createFlowLoader(async () => flow as LoadedFlow)
    loader.start()
    await tick()
    expect(loader.state()).toBe('retired')
    expect(loader.run()).toBeNull()
    loader.start()
    loader.refresh()
    await tick()
    expect(loader.state()).toBe('retired')
    expect(flow.prepare).toHaveBeenCalledTimes(1)
    expect(flow.run).not.toHaveBeenCalled()

    // Ready from before the page was retired: the tap's run is refused by
    // the flow, and the next challenge is refused too.
    let retired = false
    const before = {
      ...fakeFlow(),
      prepare: vi.fn(async () => {
        if (retired) throw refused()
        return {}
      }),
      run: vi.fn(() =>
        Promise.resolve({
          ok: false,
          failure: { kind: 'refused', code: 'PAGE_RETIRED' },
        } as const)
      ),
    }
    const second = createFlowLoader(async () => before as LoadedFlow)
    second.start()
    await tick()
    expect(second.state()).toBe('ready')
    retired = true
    expect(await second.run()).toMatchObject({
      failure: { code: 'PAGE_RETIRED' },
    })
    await tick()
    expect(second.state()).toBe('retired')
    expect(second.run()).toBeNull()
    expect(before.run).toHaveBeenCalledTimes(1)
  })

  it('every busy answer reads busy, never unavailable', async () => {
    for (const code of [
      'PASSKEY_BUSY_NETWORK',
      'PASSKEY_BUSY_REQUESTS',
      'PASSKEY_BUSY',
    ]) {
      const flow = {
        ...fakeFlow(),
        prepare: vi.fn(async () => {
          throw Object.assign(new Error('x'), { data: { code } })
        }),
      }
      const loader = createFlowLoader(async () => flow as LoadedFlow)
      loader.start()
      await tick()
      expect(loader.state()).toBe('busy')
      loader.dispose()
    }
  })

  it('a busy network is not permanent: asked again by itself later, or at once on a tap', async () => {
    expect(BUSY_RETRY_MS).toBe(5 * 60_000)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      let busy = true
      const flow = {
        ...fakeFlow(),
        prepare: vi.fn(async () => {
          if (busy) {
            throw Object.assign(new Error('x'), {
              data: { code: 'PASSKEY_BUSY_NETWORK' },
            })
          }
          return {}
        }),
      }
      const loader = createFlowLoader(async () => flow as LoadedFlow)
      loader.start()
      await vi.advanceTimersByTimeAsync(0)
      expect(loader.state()).toBe('busy')
      // Not before its time.
      await vi.advanceTimersByTimeAsync(BUSY_RETRY_MS - 1)
      expect(flow.prepare).toHaveBeenCalledTimes(1)
      busy = false
      await vi.advanceTimersByTimeAsync(1)
      expect(flow.prepare).toHaveBeenCalledTimes(2)
      expect(loader.state()).toBe('ready')

      // A tap while busy asks again at once.
      busy = true
      const tapped = {
        ...fakeFlow(),
        prepare: vi.fn(async () => {
          if (busy) {
            throw Object.assign(new Error('x'), {
              data: { code: 'PASSKEY_BUSY_NETWORK' },
            })
          }
          return {}
        }),
      }
      const other = createFlowLoader(async () => tapped as LoadedFlow)
      other.start()
      await vi.advanceTimersByTimeAsync(0)
      expect(other.state()).toBe('busy')
      busy = false
      expect(other.run()).toBeNull()
      await vi.advanceTimersByTimeAsync(0)
      expect(tapped.prepare).toHaveBeenCalledTimes(2)
      expect(other.state()).toBe('ready')
      // The pending retry finds it ready and asks nothing more.
      await vi.advanceTimersByTimeAsync(BUSY_RETRY_MS)
      expect(tapped.prepare).toHaveBeenCalledTimes(2)

      // Disposed while busy: the retry never asks.
      busy = true
      const gone = {
        ...fakeFlow(),
        prepare: vi.fn(async () => {
          throw Object.assign(new Error('x'), {
            data: { code: 'PASSKEY_BUSY_NETWORK' },
          })
        }),
      }
      const third = createFlowLoader(async () => gone as LoadedFlow)
      third.start()
      await vi.advanceTimersByTimeAsync(0)
      third.dispose()
      await vi.advanceTimersByTimeAsync(BUSY_RETRY_MS)
      expect(gone.prepare).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('code that never loads fails after the time limit; a late load is dropped and a tap loads again', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const chunk = deferred<LoadedFlow>()
      const second = fakeFlow()
      const load = vi
        .fn<() => Promise<LoadedFlow>>()
        .mockImplementationOnce(() => chunk.promise)
        .mockImplementationOnce(async () => second)
      const loader = createFlowLoader(load)
      loader.start()
      expect(loader.state()).toBe('loading')
      await vi.advanceTimersByTimeAsync(LOAD_TIMEOUT_MS + 1)
      expect(loader.state()).toBe('failed')
      const late = fakeFlow()
      chunk.resolve(late)
      await vi.advanceTimersByTimeAsync(0)
      expect(late.dispose).toHaveBeenCalledTimes(1)
      expect(late.prepare).not.toHaveBeenCalled()
      expect(loader.state()).toBe('failed')
      expect(loader.run()).toBeNull()
      await vi.advanceTimersByTimeAsync(0)
      expect(load).toHaveBeenCalledTimes(2)
      expect(loader.state()).toBe('ready')
      loader.dispose()
    } finally {
      vi.useRealTimers()
    }
  })
})

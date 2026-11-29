/**
 * The passkey flow loaded after the page (lib/passkey/loader.ts): a tap
 * while the code loads is not lost silently, a failed load is tried again,
 * and a tap once ready opens the system sheet inside that tap.
 */
import { describe, expect, it, vi } from 'vitest'
import { createFlowLoader, type LoadedFlow } from '../../lib/passkey/loader'

function fakeFlow() {
  const result = Promise.resolve({ ok: true } as const)
  return {
    prepare: vi.fn(async () => ({})),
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
})

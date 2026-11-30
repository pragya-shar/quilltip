import { describe, expect, it } from 'vitest'
import { oneReadAtATime } from '../../lib/seo/oneReadAtATime'

/**
 * The proxy's route checks for one path (#630): at most one read in flight
 * and one queued, and never an answer read before the request arrived
 * (#613: an article hidden in between must not be seen as visible).
 */

const tick = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** A stand-in backend: each read sees the state at its start, after `ms`. */
function backend(ms = 30) {
  const state = { visible: true, reads: 0, inFlight: 0, maxInFlight: 0 }
  const read = async () => {
    state.reads += 1
    state.inFlight += 1
    state.maxInFlight = Math.max(state.maxInFlight, state.inFlight)
    const seen = state.visible ? 'visible' : 'hidden'
    await tick(ms)
    state.inFlight -= 1
    return seen
  }
  return { state, read }
}

/**
 * A stand-in backend whose reads end only when the test settles them, so the
 * test sets the order of reads, hides and requests, not the clock. Each read
 * sees the state at its start.
 */
function backendSettledByHand() {
  const state = { visible: true, reads: 0 }
  const open: (() => void)[] = []
  const read = () => {
    state.reads += 1
    const seen = state.visible ? 'visible' : 'hidden'
    return new Promise<string>((resolve) => open.push(() => resolve(seen)))
  }
  /** Ends the oldest open read. */
  const settle = () => open.shift()!()
  return { state, read, settle, open: () => open.length }
}

describe('oneReadAtATime', () => {
  it('gives no request that arrived after a hide the answer "visible"', async () => {
    const backend = backendSettledByHand()
    const check = oneReadAtATime<string>()
    // Request A starts read 1, which sees "visible".
    const a = check('writer/lamp', backend.read).result
    expect(backend.state.reads).toBe(1)
    // W arrives while read 1 is open, before the hide. It does not join
    // read 1, which started before it arrived: it waits for the next read.
    const w = check('writer/lamp', backend.read).result
    expect(backend.state.reads).toBe(1)
    // The article is hidden while read 1 is open.
    backend.state.visible = false
    // B, C and D arrive after the hide, while read 1 is open: they wait for
    // the next read too, with W.
    const later = [1, 2, 3].map(() => check('writer/lamp', backend.read).result)
    const answered: string[] = []
    for (const answer of [w, ...later])
      void answer.then((value) => answered.push(value))
    expect(backend.state.reads).toBe(1)
    // Read 1 ends: A gets its answer, and read 2 starts for W, B, C and D.
    backend.settle()
    await expect(a).resolves.toBe('visible')
    // Read 1's answer reaches no request that arrived while it ran.
    expect(answered).toEqual([])
    expect(backend.state.reads).toBe(2)
    // Read 2 ends: W, B, C and D get its answer, read after they arrived.
    backend.settle()
    expect(await w).toBe('hidden')
    expect(await Promise.all(later)).toEqual(['hidden', 'hidden', 'hidden'])
    // Five requests, two reads, and none left open.
    expect(backend.state.reads).toBe(2)
    expect(backend.open()).toBe(0)
  })

  it('keeps at most one read in flight per key, however many requests', async () => {
    const { state, read } = backend()
    const check = oneReadAtATime<string>()
    await Promise.all(
      Array.from({ length: 10 }, () => check('a/b', read).result)
    )
    expect(state.reads).toBeLessThanOrEqual(2)
    expect(state.maxInFlight).toBe(1)
  })

  it('reads again for a request that arrives after the reads have settled', async () => {
    const { state, read } = backend(5)
    const check = oneReadAtATime<string>()
    await check('a/b', read).result
    state.visible = false
    await expect(check('a/b', read).result).resolves.toBe('hidden')
    expect(state.reads).toBe(2)
  })

  it('keeps keys apart', async () => {
    const { state, read } = backend()
    const check = oneReadAtATime<string>()
    await Promise.all([
      check('a/one', read).result,
      check('a/two', read).result,
    ])
    expect(state.reads).toBe(2)
    expect(state.maxInFlight).toBe(2)
  })

  it('passes a failed read on to its waiters, then reads afresh', async () => {
    const check = oneReadAtATime<string>()
    let calls = 0
    const failing = async () => {
      calls += 1
      await tick(10)
      throw new Error(`read ${calls} failed`)
    }
    const first = check('a/b', failing).result
    const second = check('a/b', failing).result
    await expect(first).rejects.toThrow('read 1 failed')
    // The waiter gets the same failure, with no second read.
    await expect(second).rejects.toThrow('read 1 failed')
    expect(calls).toBe(1)
    await expect(check('a/b', async () => 'ok').result).resolves.toBe('ok')
  })

  it('says whether a call launched its read', () => {
    const check = oneReadAtATime<string>()
    const read = () => tick(10).then(() => 'x')
    expect(check('a/b', read).first).toBe(true)
    expect(check('a/b', read).first).toBe(false)
    expect(check('a/b', read).first).toBe(false)
  })
})

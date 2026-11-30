/**
 * The page's own ledger reading (lib/passkey/ledgerClock.ts): it asks the
 * build's RPC, keeps the latest answer for a synchronous read, takes an
 * answer only within the time passed, recovers from a wrong reading, and
 * refuses an answer that is not a ledger.
 */
import { describe, expect, it, vi } from 'vitest'
import {
  LEDGER_MARGIN,
  LEDGER_TIMEOUT_MS,
  MIN_LEDGER_MS,
  SERVER_AGREEMENT,
  createLedgerClock,
} from '../../lib/passkey/ledgerClock'

const RPC = 'https://rpc.example.test'

function answering(...sequences: unknown[]) {
  const calls: { url: string; body: unknown }[] = []
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init.body)) })
    const sequence = sequences.shift()
    return { json: async () => ({ result: { sequence } }) } as Response
  })
  return { fetch: fetch as unknown as typeof globalThis.fetch, calls }
}

describe('createLedgerClock', () => {
  it('reads getLatestLedger from the given RPC and keeps it for a synchronous read', async () => {
    let now = 1_000
    const a = answering(5_000_000)
    const clock = createLedgerClock({
      rpcUrl: RPC,
      fetch: a.fetch,
      now: () => now,
    })
    expect(clock.current()).toBeNull()
    now = 2_000
    expect(await clock.refresh()).toEqual({
      sequence: 5_000_000,
      readAt: 2_000,
    })
    expect(clock.current()).toEqual({ sequence: 5_000_000, readAt: 2_000 })
    expect(a.calls[0]).toEqual({
      url: RPC,
      body: { jsonrpc: '2.0', id: 1, method: 'getLatestLedger' },
    })
  })

  it('two refreshes in a row take two answers, each within the time passed', async () => {
    let now = 1_000
    const a = answering(5_000_000, 5_000_002)
    const clock = createLedgerClock({
      rpcUrl: RPC,
      fetch: a.fetch,
      now: () => now,
    })
    await clock.refresh()
    now = 11_000
    expect(await clock.refresh()).toEqual({
      sequence: 5_000_002,
      readAt: 11_000,
    })
    expect(a.calls).toHaveLength(2)
  })

  it('refuses one answer far ahead of the time passed, and keeps the reading it had', async () => {
    let now = 1_000
    const a = answering(5_000_000, 6_000_000)
    const clock = createLedgerClock({
      rpcUrl: RPC,
      fetch: a.fetch,
      now: () => now,
    })
    await clock.refresh()
    now = 6_000
    await expect(clock.refresh()).rejects.toThrow()
    expect(clock.current()).toEqual({ sequence: 5_000_000, readAt: 1_000 })
  })

  it('a small step back keeps the higher sequence, read now', async () => {
    let now = 1_000
    const a = answering(5_000_010, 5_000_000)
    const clock = createLedgerClock({
      rpcUrl: RPC,
      fetch: a.fetch,
      now: () => now,
    })
    await clock.refresh()
    now = 9_000
    expect(await clock.refresh()).toEqual({
      sequence: 5_000_010,
      readAt: 9_000,
    })
  })

  it('a step back past the margin starts the clock over instead of pinning it', async () => {
    let now = 1_000
    const a = answering(5_000_000, 100)
    const clock = createLedgerClock({
      rpcUrl: RPC,
      fetch: a.fetch,
      now: () => now,
    })
    await clock.refresh()
    now = 2_000
    expect(await clock.refresh()).toEqual({ sequence: 100, readAt: 2_000 })
  })

  // A clock that answers `sequences` in turn, with the page's time set per call.
  function clockOf(...sequences: unknown[]) {
    let now = 0
    const a = answering(...sequences)
    const clock = createLedgerClock({
      rpcUrl: RPC,
      fetch: a.fetch,
      now: () => now,
    })
    return {
      clock,
      at: (t: number, hint?: { server?: number }) => {
        now = t
        return clock.refresh(hint)
      },
    }
  }
  const B = 5_000_000

  it('takes an answer up to one ledger per 4 s plus the margin, and not one more', async () => {
    const elapsed = 8_000
    const limit = B + Math.ceil(elapsed / MIN_LEDGER_MS) + LEDGER_MARGIN
    expect(limit).toBe(B + 12)
    const ok = clockOf(B, limit)
    await ok.at(0)
    expect((await ok.at(elapsed)).sequence).toBe(limit)
    const over = clockOf(B, limit + 1)
    await over.at(0)
    await expect(over.at(elapsed)).rejects.toThrow()
    expect(over.clock.current()).toEqual({ sequence: B, readAt: 0 })
    // A part of a ledger's time counts as a whole ledger.
    const part = clockOf(B, B + 13)
    await part.at(0)
    expect((await part.at(elapsed + 1)).sequence).toBe(B + 13)
  })

  it('keeps its limits at the agreed values', () => {
    expect(MIN_LEDGER_MS).toBe(4_000)
    expect(LEDGER_MARGIN).toBe(10)
    expect(SERVER_AGREEMENT).toBe(12)
    expect(LEDGER_TIMEOUT_MS).toBe(5_000)
  })

  it('counts time that went backwards as none', async () => {
    const ok = clockOf(B, B + LEDGER_MARGIN)
    await ok.at(10_000)
    expect((await ok.at(5_000)).sequence).toBe(B + LEDGER_MARGIN)
    const over = clockOf(B, B + LEDGER_MARGIN + 1)
    await over.at(10_000)
    await expect(over.at(5_000)).rejects.toThrow()
  })

  it('keeps the higher sequence for a step back within the margin, and starts over past it', async () => {
    const keep = clockOf(B, B - LEDGER_MARGIN)
    await keep.at(0)
    expect(await keep.at(1_000)).toEqual({ sequence: B, readAt: 1_000 })
    const over = clockOf(B, B - LEDGER_MARGIN - 1)
    await over.at(0)
    expect(await over.at(1_000)).toEqual({
      sequence: B - LEDGER_MARGIN - 1,
      readAt: 1_000,
    })
  })

  it('a first answer far ahead does not stick: the next honest answer starts over', async () => {
    // A node 900 ledgers ahead answered first.
    const c = clockOf(B + 900, B + 3)
    await c.at(0)
    expect(await c.at(15_000)).toEqual({ sequence: B + 3, readAt: 15_000 })
  })

  it('a lagging first node recovers on the second consistent answer', async () => {
    const c = clockOf(B - 200, B, B + 3)
    await c.at(0)
    await expect(c.at(10_000)).rejects.toThrow()
    expect(c.clock.current()?.sequence).toBe(B - 200)
    expect(await c.at(22_000)).toEqual({ sequence: B + 3, readAt: 22_000 })
  })

  it('a lagging first node recovers at once on an answer that agrees with the server', async () => {
    const c = clockOf(B - 200, B)
    await c.at(0)
    expect(
      (await c.at(10_000, { server: B - SERVER_AGREEMENT })).sequence
    ).toBe(B)
    const d = clockOf(B - 200, B)
    await d.at(0)
    await expect(
      d.at(10_000, { server: B - SERVER_AGREEMENT - 1 })
    ).rejects.toThrow()
  })

  it('the next answer agrees down to the margin below the refused one, and not further', async () => {
    const ok = clockOf(B, B + 1_000, B + 1_000 - LEDGER_MARGIN)
    await ok.at(0)
    await expect(ok.at(10_000)).rejects.toThrow()
    expect((await ok.at(20_000)).sequence).toBe(B + 1_000 - LEDGER_MARGIN)
    const over = clockOf(B, B + 1_000, B + 1_000 - LEDGER_MARGIN - 1)
    await over.at(0)
    await expect(over.at(10_000)).rejects.toThrow()
    await expect(over.at(20_000)).rejects.toThrow()
    expect(over.clock.current()).toEqual({ sequence: B, readAt: 0 })
  })

  it('forgets a refused answer once a reading is accepted: two answers are needed again', async () => {
    const c = clockOf(B, B + 1_000, B + 5, B + 1_005)
    await c.at(0)
    await expect(c.at(10_000)).rejects.toThrow()
    expect((await c.at(20_000)).sequence).toBe(B + 5)
    // Near the refused answer, but that one was forgotten: refused again.
    await expect(c.at(30_000)).rejects.toThrow()
    expect(c.clock.current()).toEqual({ sequence: B + 5, readAt: 20_000 })
  })

  it('faster ledgers after a long gap do not lock the page', async () => {
    // Ledgers every 2.4 s: 66 s later the network is 28 ledgers on, past the
    // 27 the clock allows; the next answer, 10 s on, agrees with that one.
    const c = clockOf(B, B + 28, B + 32)
    await c.at(0)
    await expect(c.at(66_000)).rejects.toThrow()
    expect(await c.at(76_000)).toEqual({ sequence: B + 32, readAt: 76_000 })
  })

  it('two answers far ahead that disagree with each other move nothing', async () => {
    const c = clockOf(B, B + 1_000_000, B + 2_000_000, B + 1_000_000 - 11)
    await c.at(0)
    await expect(c.at(10_000)).rejects.toThrow()
    await expect(c.at(20_000)).rejects.toThrow()
    // Below the last refused one by more than the margin.
    await expect(c.at(30_000)).rejects.toThrow()
    expect(c.clock.current()).toEqual({ sequence: B, readAt: 0 })
    // And a server that disagrees with the answer does not help.
    const d = clockOf(B, B + 1_000_000)
    await d.at(0)
    await expect(d.at(10_000, { server: B })).rejects.toThrow()
  })

  it('asks with a 5 s time limit', async () => {
    const spy = vi.spyOn(AbortSignal, 'timeout')
    try {
      await clockOf(B).at(0)
      expect(LEDGER_TIMEOUT_MS).toBe(5_000)
      expect(spy).toHaveBeenCalledWith(5_000)
    } finally {
      spy.mockRestore()
    }
  })

  it('gives each request a time limit; a failed one lets the next refresh ask again', async () => {
    const signals: (AbortSignal | null | undefined)[] = []
    let calls = 0
    const fetch = vi.fn(async (_url: string, init: RequestInit) => {
      signals.push(init.signal)
      calls++
      if (calls === 1) {
        throw Object.assign(new Error('timed out'), { name: 'TimeoutError' })
      }
      return {
        json: async () => ({ result: { sequence: 5_000_000 } }),
      } as Response
    }) as unknown as typeof globalThis.fetch
    const clock = createLedgerClock({ rpcUrl: RPC, fetch })
    await expect(clock.refresh()).rejects.toThrow()
    expect(signals[0]).toBeInstanceOf(AbortSignal)
    expect((await clock.refresh()).sequence).toBe(5_000_000)
  })

  it('refuses an answer that is not a ledger and keeps no reading', async () => {
    for (const bad of [undefined, -1, 0, 1.5, '5000000', 2 ** 32]) {
      const clock = createLedgerClock({
        rpcUrl: RPC,
        fetch: answering(bad).fetch,
      })
      await expect(clock.refresh()).rejects.toThrow()
      expect(clock.current()).toBeNull()
    }
  })

  it('asks once while a reading is on its way', async () => {
    const a = answering(5_000_000)
    const clock = createLedgerClock({ rpcUrl: RPC, fetch: a.fetch })
    await Promise.all([clock.refresh(), clock.refresh()])
    expect(a.calls).toHaveLength(1)
  })
})

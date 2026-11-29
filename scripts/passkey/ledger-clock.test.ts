/**
 * The page's own ledger reading (lib/passkey/ledgerClock.ts): it asks the
 * build's RPC, keeps the latest answer for a synchronous read, never moves
 * backwards, and refuses an answer that is not a ledger.
 */
import { describe, expect, it, vi } from 'vitest'
import { createLedgerClock } from '../../lib/passkey/ledgerClock'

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

  it('a large drop starts the clock over instead of pinning it', async () => {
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

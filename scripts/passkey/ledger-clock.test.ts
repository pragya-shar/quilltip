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

  it('never moves backwards', async () => {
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
      readAt: 1_000,
    })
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

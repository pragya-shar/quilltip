/// <reference types="vite/client" />
import { nativeToScVal } from '@stellar/stellar-sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CORE, TOKEN, fakeRpcFetch } from './fixtures'
import { idleWorld, quietMinutes } from './idle-hour'

const T0 = Date.UTC(2026, 11, 27, 12, 0, 0)
const START = 6_000_000

beforeEach(() => {
  vi.useFakeTimers({ now: T0 })
  for (const [name, value] of Object.entries({
    STELLAR_NETWORK: 'TESTNET',
    CHAIN_V2_ENABLED: 'true',
    CHAIN_EPOCH: 'testnet-idle',
    CORE_CONTRACT_ID: CORE,
    TOKEN_CONTRACT_ID: TOKEN,
    INDEXER_START_LEDGER: String(START),
    WALLET_TIPS_ENABLED: 'true',
  })) {
    vi.stubEnv(name, value)
  }
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** A quiet network: ledgers close every 5 seconds and hold no event. */
function quietNetwork() {
  const latest = () => START + 1_000 + Math.floor((Date.now() - T0) / 5_000)
  return fakeRpcFetch((method) => {
    const latestLedger = latest()
    const latestLedgerCloseTime = String(Math.floor(Date.now() / 1000))
    if (method === 'getHealth') {
      return {
        status: 'healthy',
        latestLedger,
        latestLedgerCloseTime,
        oldestLedger: START - 1_000,
        oldestLedgerCloseTime: '1795000000',
        ledgerRetentionWindow: 120_960,
      }
    }
    if (method === 'getEvents') {
      return {
        events: [],
        latestLedger,
        latestLedgerCloseTime,
        cursor: `${String(BigInt(latestLedger) << BigInt(32)).padStart(19, '0')}-0000000000`,
      }
    }
    return {
      latestLedger,
      results: [{ xdr: nativeToScVal(250, { type: 'u32' }).toXdr('base64') }],
    }
  })
}

/**
 * What a quiet hour may cost. The free plan allows 1,000,000 function calls a
 * month for all deployments together, about 1,370 an hour. Settlement and the
 * automatic collectible are off here.
 */
const MAX_CALLS = 430

describe('a quiet hour', () => {
  it('costs few calls, and the look starts nothing', async () => {
    vi.stubGlobal('fetch', quietNetwork())
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const t = idleWorld()
    const { total, jobs } = await quietMinutes(t)
    if (process.env.IDLE_HOUR_PRINT) {
      const line = (name: string, c: (typeof jobs)[string]) =>
        `${String(c.calls).padStart(5)} calls ${String(c.read).padStart(7)} read ${String(c.written).padStart(6)} written  ${name}\n`
      process.stdout.write(line('TOTAL', total))
      for (const [name, cost] of Object.entries(jobs)) {
        process.stdout.write(line(name, cost))
      }
    }
    expect(total.calls).toBeLessThanOrEqual(MAX_CALLS)
    // One call a minute each, and three for the poll: its action, the start
    // that takes the lease and the position, and the page that gives it back.
    expect(jobs['start due jobs']!.by).toEqual({ 'idleLook:look': 60 })
    expect(jobs['poll chain events']!.by).toEqual({
      'chain/indexer:pollEvents': 60,
      'chain/indexer:beginRun': 60,
      'chain/indexer:ingestPage': 60,
    })
    const lease = await t.run(({ db }) =>
      db
        .query('chainLeases')
        .withIndex('by_name', (q) => q.eq('name', 'indexer'))
        .unique()
    )
    expect(lease).toMatchObject({ expiresAt: 0 })
  }, 120_000)
})

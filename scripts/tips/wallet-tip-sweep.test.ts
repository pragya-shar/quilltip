/// <reference types="vite/client" />
// The wallet tip sweep (convex/walletTipSweep.ts): one job a minute finds
// paid tips by their reference, ends and deletes tips never sent, deletes
// spent rate-limit rows, and backs off and resumes while RPC is down. Also
// what an unsent prepare costs: rows, jobs and RPC calls.
import { describe, expect, it, vi } from 'vitest'
import { api } from '../../convex/_generated/api'
import { ingestEvents } from '../../convex/lib/chain/indexerStore'
import { SWEEP_BACKOFF_MS } from '../../convex/walletTipSweep'
import { CORE, seedAddress, successResponse } from '../chain/fixtures'
import {
  EPOCH,
  GUEST2,
  HASH,
  HASH2,
  KEY,
  PAST_EXPIRY_MINUTES,
  eventFor,
  fakeChain,
  freshPrice,
  keyOf,
  money,
  newWorld,
  prepare,
  receipt,
  seed,
  sweepFor,
  sweepOnce,
  tableCounts,
  tally,
  withWalletTipEnv,
  type Seeded,
  type T,
} from './wallet-tip-kit'

withWalletTipEnv()

/** A world with the fake chain in place and one sweep run behind it. */
async function world(options: { ledgerMs?: number; idleRun?: boolean } = {}) {
  const t = newWorld()
  const s = await seed(t)
  const chain = fakeChain(options)
  vi.stubGlobal('fetch', chain.fetch)
  if (options.idleRun !== false) expect(await sweepFor(t, 1)).toEqual(['idle'])
  await freshPrice(t)
  chain.fetch.calls.length = 0
  return { t, s, chain }
}

async function sweepState(t: T) {
  return t.run(async (ctx) => ctx.db.query('walletTipSweep').first())
}

describe('the sweep finds paid tips', () => {
  it('confirms a paid tip by its reference when no hash was recorded', async () => {
    const { t, s, chain } = await world()
    const prepared = await prepare(t, s.articleId)
    vi.advanceTimersByTime(20_000)
    chain.land(prepared, HASH2)
    expect(await sweepFor(t, 1)).toEqual(['covered'])
    expect(await receipt(t, prepared)).toMatchObject({
      status: 'CONFIRMED',
      uiState: 'confirmed',
      txHash: HASH2,
    })
    expect((await money(t, s)).earnings).toMatchObject({ v2TipCount: 1 })
  })

  it('finds a tip that landed many fast ledgers back when the run comes late', async () => {
    // Ledgers every 2.5 s; the tip lands 20 s after its prepare and the
    // next run comes six minutes later, 136 ledgers on.
    const { t, s, chain } = await world({ ledgerMs: 2_500 })
    const prepared = await prepare(t, s.articleId)
    vi.advanceTimersByTime(20_000)
    const landed = chain.land(prepared, HASH2)
    vi.advanceTimersByTime(340_000)
    expect(chain.ledgerAt(Date.now()) - landed.ledger).toBeGreaterThan(130)
    expect(await sweepOnce(t)).toBe('covered')
    expect(await receipt(t, prepared)).toMatchObject({ status: 'CONFIRMED' })
  })

  it('reads from the oldest ledger RPC serves when it has no position', async () => {
    const { t, s, chain } = await world({ idleRun: false })
    const prepared = await prepare(t, s.articleId)
    vi.advanceTimersByTime(20_000)
    chain.land(prepared, HASH2)
    expect(await sweepFor(t, 1)).toEqual(['covered'])
    expect(await receipt(t, prepared)).toMatchObject({ status: 'CONFIRMED' })
    const events = chain.fetch.calls.filter((c) => c.method === 'getEvents')
    expect(events[0]!.params).toMatchObject({
      startLedger: chain.ledgerAt(Date.now()) - 120_960,
    })
  })

  it('the verifier, the sweep and an indexer replay count the tip once', async () => {
    const { t, s, chain } = await world()
    const prepared = await prepare(t, s.articleId)
    vi.advanceTimersByTime(20_000)
    const raw = chain.land(prepared, HASH)
    chain.txs[HASH] = successResponse(HASH, [[eventFor(prepared)]])
    await t.mutation(api.walletTips.recordSubmitted, {
      submissionId: prepared.submissionId,
      observerKey: KEY,
      txHash: HASH,
    })
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
    expect(await receipt(t, prepared)).toMatchObject({ status: 'CONFIRMED' })
    await sweepFor(t, PAST_EXPIRY_MINUTES)
    await t.run((ctx) =>
      ingestEvents(ctx, {
        events: [raw],
        roles: { core: CORE },
        network: 'TESTNET',
        chainEpoch: EPOCH,
        now: Date.now(),
      })
    )
    const m = await money(t, s)
    expect(await receipt(t, prepared)).toMatchObject({ status: 'CONFIRMED' })
    expect(m.earnings).toMatchObject({ v2TipCount: 1, v2EarnedCents: 97.5 })
    expect(m.stats).toMatchObject({ tipCount: 1 })
    expect(m.tabReceipts + m.tabVouchers + m.tabClaims).toBe(0)
  })

  it('never credits an event with this reference but another amount', async () => {
    const { t, s, chain } = await world()
    const prepared = await prepare(t, s.articleId)
    vi.advanceTimersByTime(20_000)
    const gross = BigInt(prepared.items[0]!.tipInput.amount) * BigInt(2)
    chain.land(prepared, HASH2, { overrides: { gross } })
    await sweepFor(t, PAST_EXPIRY_MINUTES)
    expect(await receipt(t, prepared)).toMatchObject({
      uiState: 'mismatch_review',
      needsReview: true,
    })
    expect((await money(t, s)).earnings).toBeNull()
  })

  it('never credits an event with this reference from another tipper', async () => {
    const { t, s, chain } = await world()
    const prepared = await prepare(t, s.articleId)
    vi.advanceTimersByTime(20_000)
    chain.land(prepared, HASH2, { overrides: { tipper: GUEST2 } })
    await sweepFor(t, PAST_EXPIRY_MINUTES)
    const r = await receipt(t, prepared)
    expect(r?.uiState).not.toBe('confirmed')
    expect(r).toMatchObject({ needsReview: true })
    expect((await money(t, s)).earnings).toBeNull()
  })

  it('flags a cancelled tip that lands, never credits or deletes it', async () => {
    const { t, s, chain } = await world()
    const prepared = await prepare(t, s.articleId)
    await t.mutation(api.walletTips.recordSendFailed, {
      submissionId: prepared.submissionId,
      observerKey: KEY,
      reason: 'wallet_rejected',
    })
    vi.advanceTimersByTime(20_000)
    chain.land(prepared, HASH2)
    await sweepFor(t, PAST_EXPIRY_MINUTES)
    expect(await receipt(t, prepared)).toMatchObject({
      uiState: 'mismatch_review',
      needsReview: true,
    })
    expect((await money(t, s)).earnings).toBeNull()
  })
})

describe('the sweep ends tips never sent', () => {
  it('ends and deletes an unsent tip only once the reads pass its expiry', async () => {
    const { t, s } = await world()
    const prepared = await prepare(t, s.articleId, { line: true })
    await sweepFor(t, 5)
    expect(await receipt(t, prepared)).toMatchObject({ status: 'PREPARED' })
    await sweepFor(t, 1)
    expect(await receipt(t, prepared)).toBeNull()
    expect(await tableCounts(t)).toMatchObject({
      chainSubmissions: 0,
      tips: 0,
      highlightTips: 0,
      scheduled: 0,
    })
  })

  it('deletes a cancelled tip with no event after its expiry', async () => {
    const { t, s } = await world()
    const prepared = await prepare(t, s.articleId)
    await t.mutation(api.walletTips.recordSendFailed, {
      submissionId: prepared.submissionId,
      observerKey: KEY,
      reason: 'wallet_rejected',
    })
    await sweepFor(t, PAST_EXPIRY_MINUTES)
    expect(await receipt(t, prepared)).toBeNull()
    expect((await tableCounts(t)).chainSubmissions).toBe(0)
  })

  it('deletes only this module’s spent rate-limit rows', async () => {
    const { t, s } = await world()
    for (let k = 0; k < 4; k++)
      await prepare(t, s.articleId, { key: keyOf(0x100 + k) })
    await t.run((ctx) =>
      ctx.db.insert('rateLimits', {
        key: 'tipsV2:prepare:someone',
        windowStart: Date.now(),
        count: 1,
      })
    )
    expect((await tableCounts(t)).rateLimits).toBe(5)
    await sweepFor(t, PAST_EXPIRY_MINUTES)
    const left = await t.run(async (ctx) =>
      (await ctx.db.query('rateLimits').collect()).map((r) => r.key)
    )
    expect(left).toEqual(['tipsV2:prepare:someone'])
  })

  it('keeps a live window’s rate-limit row', async () => {
    const { t, s } = await world()
    await prepare(t, s.articleId)
    vi.advanceTimersByTime(30_000)
    expect(await sweepOnce(t)).toBe('covered')
    expect((await tableCounts(t)).rateLimits).toBe(1)
  })
})

describe('the sweep keeps what it cannot settle', () => {
  it('ends and deletes tips that recorded someone else’s successful hash', async () => {
    const { t, s, chain } = await world()
    for (let i = 0; i < 5; i++) {
      const key = keyOf(0x700 + i)
      const p = await prepare(t, s.articleId, {
        key,
        payer: seedAddress(700 + i),
      })
      // A real, successful transaction that is not this tip.
      const hash = keyOf(0xd000 + i)
      chain.txs[hash] = successResponse(hash, [[]])
      await t.mutation(api.walletTips.recordSubmitted, {
        submissionId: p.submissionId,
        observerKey: key,
        txHash: hash,
      })
    }
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
    await sweepFor(t, PAST_EXPIRY_MINUTES)
    expect(await tableCounts(t)).toMatchObject({
      chainSubmissions: 0,
      tips: 0,
      rateLimits: 0,
    })
    expect((await money(t, s)).earnings).toBeNull()
  })

  it('never deletes a paid tip from before a Core or epoch change', async () => {
    const { t, s, chain } = await world()
    const prepared = await prepare(t, s.articleId)
    vi.advanceTimersByTime(20_000)
    chain.land(prepared, HASH2)
    vi.stubEnv('CHAIN_EPOCH', 'testnet-next')
    vi.stubEnv(
      'CORE_CONTRACT_ID',
      'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM'
    )
    // The new Core has no events of the old one.
    chain.events = []
    await sweepFor(t, 10)
    expect(await receipt(t, prepared)).not.toBeNull()
    expect(await tableCounts(t)).toMatchObject({ chainSubmissions: 1, tips: 1 })
  })

  it('never deletes a paid tip from before a retention restart', async () => {
    const { t, s, chain } = await world()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const prepared = await prepare(t, s.articleId)
    vi.advanceTimersByTime(20_000)
    chain.land(prepared, HASH2)
    // Nine days with no run: RPC no longer serves the paying event.
    vi.advanceTimersByTime(9 * 24 * 3600_000)
    chain.events = []
    expect(await sweepOnce(t)).toBe('covered')
    expect(await receipt(t, prepared)).not.toBeNull()
  })

  it('finds a tip prepared and paid while an idle run waits for RPC', async () => {
    const { t, s, chain } = await world()
    const real = chain.fetch
    let prepared: Awaited<ReturnType<typeof prepare>> | null = null
    // The tip is prepared and lands while the run's health call is out.
    vi.stubGlobal('fetch', async (url: string, init: { body: string }) => {
      if (!prepared && JSON.parse(init.body).method === 'getHealth') {
        prepared = await prepare(t, s.articleId)
        chain.land(prepared, HASH2, { atMs: Date.now() })
        vi.advanceTimersByTime(10_000)
      }
      return (real as unknown as (u: string, i: unknown) => Promise<unknown>)(
        url,
        init
      )
    })
    vi.advanceTimersByTime(60_000)
    await sweepOnce(t)
    await sweepFor(t, 8)
    expect(await receipt(t, prepared!)).toMatchObject({ status: 'CONFIRMED' })
  })
})

describe('the sweep does not stop for good', () => {
  /** Runs the cron each minute; returns the minutes of each result. */
  async function runMinutes(t: T, minutes: number) {
    const at: Record<string, number[]> = {}
    for (let m = 1; m <= minutes; m++) {
      vi.advanceTimersByTime(60_000)
      ;(at[await sweepOnce(t)] ??= []).push(m)
    }
    return at
  }

  it('backs off while RPC is down, then resumes and finds a paid tip', async () => {
    const { t, s, chain } = await world()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const prepared = await prepare(t, s.articleId)
    vi.advanceTimersByTime(20_000)
    chain.land(prepared, HASH2)
    chain.down = true
    const down = await runMinutes(t, 70)
    // Waits of 1, 2, 4, 8, 16, then 30 minutes between tries.
    expect(down.failed).toEqual([1, 2, 4, 8, 16, 32, 62])
    expect(down.waiting).toHaveLength(70 - 7)
    expect(await sweepState(t)).toMatchObject({
      failures: 7,
      retryAt: expect.any(Number),
    })
    // Nothing was decided while RPC could not answer.
    expect(await receipt(t, prepared)).toMatchObject({ status: 'PREPARED' })
    chain.down = false
    const up = await runMinutes(t, 30)
    expect(up.failed).toBeUndefined()
    expect(up.covered?.[0]).toBe(92 - 70)
    expect(await receipt(t, prepared)).toMatchObject({
      status: 'CONFIRMED',
      txHash: HASH2,
    })
    expect(await sweepState(t)).toMatchObject({ failures: 0, retryAt: 0 })
    expect(SWEEP_BACKOFF_MS.at(-1)).toBe(30 * 60_000)
  })

  it('records a throw and runs again on the next try', async () => {
    const { t, s, chain } = await world()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const prepared = await prepare(t, s.articleId)
    vi.advanceTimersByTime(20_000)
    chain.land(prepared, HASH2)
    chain.garbled = true
    expect(await sweepFor(t, 1)).toEqual(['failed'])
    expect((await sweepState(t))?.lastError).toMatch(/getEvents/)
    chain.garbled = false
    expect(await sweepFor(t, 1)).toEqual(['covered'])
    expect(await receipt(t, prepared)).toMatchObject({ status: 'CONFIRMED' })
  })

  it('a run with nothing open costs one health call and no write but its own', async () => {
    const { t, chain } = await world()
    expect(await sweepFor(t, 3)).toEqual(['idle', 'idle', 'idle'])
    expect(tally(chain.fetch.calls)).toEqual({ getHealth: 3 })
  })
})

describe('with the backend switch off', () => {
  it('a run with no wallet tip open makes no RPC call and writes nothing', async () => {
    const t = newWorld()
    await seed(t)
    const chain = fakeChain()
    vi.stubGlobal('fetch', chain.fetch)
    vi.stubEnv('WALLET_TIPS_ENABLED', 'false')
    expect(await sweepFor(t, 3)).toEqual(['off', 'off', 'off'])
    expect(chain.fetch.calls).toHaveLength(0)
    expect(await sweepState(t)).toBeNull()
    expect(
      await t.run(async (ctx) => ctx.db.query('chainLeases').collect())
    ).toEqual([])
  })

  it('a tip still open when the switch goes off is found, then the runs stop', async () => {
    const { t, s, chain } = await world()
    const prepared = await prepare(t, s.articleId)
    vi.stubEnv('WALLET_TIPS_ENABLED', 'false')
    vi.advanceTimersByTime(20_000)
    chain.land(prepared, HASH2)
    expect(await sweepFor(t, 2)).toEqual(['covered', 'off'])
    expect(await receipt(t, prepared)).toMatchObject({ status: 'CONFIRMED' })
  })
})

describe('what an unsent prepare costs', () => {
  /** Prepares from `n` browser keys, one tip each. */
  async function prepares(t: T, s: Seeded, n: number) {
    const out = []
    for (let i = 0; i < n; i++)
      out.push(
        await prepare(t, s.articleId, {
          payer: seedAddress(600 + i),
          key: keyOf(0x600 + i),
        })
      )
    return out
  }

  it('two rows, one rate-limit row per key, no job and no RPC call; all gone after the expiry', async () => {
    const { t, s, chain } = await world()
    const before = await tableCounts(t)
    await prepares(t, s, 12)
    const after = await tableCounts(t)
    expect({
      chainSubmissions: after.chainSubmissions - before.chainSubmissions,
      tips: after.tips - before.tips,
      rateLimits: after.rateLimits - before.rateLimits,
      scheduled: after.scheduled - before.scheduled,
    }).toEqual({ chainSubmissions: 12, tips: 12, rateLimits: 12, scheduled: 0 })
    expect(chain.fetch.calls).toHaveLength(0)
    const runs = await sweepFor(t, PAST_EXPIRY_MINUTES)
    // Each run reads to the latest ledger; the sixth passes the expiry.
    expect(runs).toEqual([...Array(6).fill('covered'), 'idle'])
    expect(tally(chain.fetch.calls)).toEqual({ getHealth: 7, getEvents: 6 })
    expect(await tableCounts(t)).toMatchObject({
      chainSubmissions: 0,
      tips: 0,
      rateLimits: 0,
      scheduled: 0,
    })
  })

  it('a made-up hash on each costs one job and one getTransaction, then all is deleted', async () => {
    const { t, s, chain } = await world()
    const tips = await prepares(t, s, 5)
    for (const [i, p] of tips.entries())
      await t.mutation(api.walletTips.recordSubmitted, {
        submissionId: p.submissionId,
        observerKey: keyOf(0x600 + i),
        txHash: keyOf(0xe000 + i),
      })
    expect((await tableCounts(t)).scheduled).toBe(5)
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
    expect(tally(chain.fetch.calls)).toEqual({ getTransaction: 5 })
    const statuses = await t.run(async (ctx) =>
      (await ctx.db.query('chainSubmissions').collect()).map((r) => r.status)
    )
    expect(statuses).toEqual(Array(5).fill('SUBMITTED'))
    await sweepFor(t, PAST_EXPIRY_MINUTES)
    expect(tally(chain.fetch.calls).getTransaction).toBe(5)
    expect(await tableCounts(t)).toMatchObject({
      chainSubmissions: 0,
      tips: 0,
      rateLimits: 0,
      scheduled: 0,
    })
  })

  it('while RPC is down an unsent tip stays as it is and costs no call of its own', async () => {
    const { t, s, chain } = await world()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    chain.down = true
    const p = await prepare(t, s.articleId)
    expect(chain.fetch.calls).toHaveLength(0)
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
    const runs = await sweepFor(t, 10)
    expect(tally(chain.fetch.calls)).toEqual({
      getHealth: runs.filter((r) => r === 'failed').length,
    })
    expect(await receipt(t, p)).toMatchObject({ status: 'PREPARED' })
  })
})

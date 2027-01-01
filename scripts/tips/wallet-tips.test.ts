/// <reference types="vite/client" />
// Tip from wallet (convex/walletTips.ts): the guest intent bound before
// signing, the observer-only receipt, and verified reconciliation through
// the shared v2 path (match, mismatch, replay, duplicate, orphan), projected
// once into the counts, the writer's direct tips and earnings, never a
// balance. The sweep is in wallet-tip-sweep.test.ts, the writer's list in
// wallet-tip-list.test.ts.
import { describe, expect, it, vi } from 'vitest'
import { api, internal } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import {
  WALLET_PREPARE_RATE_LIMIT,
  highlightSource,
} from '../../convex/lib/chain/tipPrepare'
import { applyStoredTippedEvent } from '../../convex/lib/chain/submissionStore'
import { highlightIdHex } from '../../convex/lib/chain/ids'
import { observerKeyHash } from '../../convex/walletTips'
import {
  AUTHOR,
  CORE,
  TOKEN,
  fakeRpcFetch,
  seedAddress,
  successResponse,
} from '../chain/fixtures'
import {
  COAUTHOR,
  EPOCH,
  GUEST,
  GUEST2,
  HASH,
  HASH2,
  HL_END,
  HL_START,
  HL_TEXT,
  KEY,
  KEY2,
  PASSPHRASE,
  T0,
  ARTICLE_KEY,
  as,
  code,
  eventFor,
  freshPrice,
  keyOf,
  money,
  newWorld,
  outcome,
  prepare,
  receipt,
  rid,
  seed,
  sendAndVerify,
  type Seeded,
  type T,
  storedEvent,
  withWalletTipEnv,
} from './wallet-tip-kit'

withWalletTipEnv()

describe('intent binding', () => {
  it('binds network, Core, payee, token, units, article, expiry and one reference before signing, with no account', async () => {
    const t = newWorld()
    const s = await seed(t)
    const prepared = await prepare(t, s.articleId)
    expect(prepared).toMatchObject({
      method: 'tip',
      status: 'PREPARED',
      existing: false,
      network: 'TESTNET',
      networkPassphrase: PASSPHRASE,
      chainEpoch: EPOCH,
      contractId: CORE,
      tokenContractId: TOKEN,
      tipperAddress: GUEST,
      maxTime: Math.floor(T0 / 1000) + 300,
      boundContentVersion: 3,
      totals: { amountCents: 100, grossBaseUnits: '40000000' },
    })
    const item = prepared.items[0]!
    expect(item.authorAddress).toBe(AUTHOR)
    expect(item.tipInput).toMatchObject({
      article_id: ARTICLE_KEY,
      amount: '40000000',
      highlight_id: null,
    })
    expect(item.tipInput.client_ref).toMatch(/^[0-9a-f]{32}$/)
    const stored = await t.run(async (ctx) => {
      const submission = await ctx.db.get(prepared.submissionId)
      const row = await ctx.db.get(item.tipId as Id<'tips'>)
      return { submission, row }
    })
    expect(stored.submission).toMatchObject({
      payerKind: 'wallet',
      payerAddress: GUEST,
      observerKeyHash: await observerKeyHash(KEY),
      boundContentVersion: 3,
    })
    expect(stored.submission!.userId).toBeUndefined()
    // The key itself is never stored.
    expect(JSON.stringify(stored.submission)).not.toContain(KEY)
    expect(stored.row!.tipperId).toBeUndefined()
    expect(stored.row!.tipperName).toBeUndefined()
    expect(stored.row).toMatchObject({
      channel: 'direct',
      expectedTipperAddress: GUEST,
      expectedAuthorAddress: AUTHOR,
    })
  })

  it('binds the canonical line', async () => {
    const t = newWorld()
    const s = await seed(t)
    const prepared = await prepare(t, s.articleId, { line: true })
    const expected = await highlightIdHex(
      highlightSource('on-writing-well', HL_START, HL_END, HL_TEXT)
    )
    expect(prepared.items[0]!.tipInput.highlight_id).toBe(expected)
    expect(prepared.items[0]!.table).toBe('highlightTips')
    expect(
      await code(
        t.mutation(api.walletTips.prepare, {
          requestId: rid(),
          articleId: s.articleId,
          amountCents: 100,
          payerAddress: GUEST,
          observerKey: KEY,
          highlight: { text: 'not in it', startOffset: 0, endOffset: 9 },
        })
      )
    ).toBe('HIGHLIGHT_INVALID')
  })

  it('is off unless the backend switch is on', async () => {
    const t = newWorld()
    const s = await seed(t)
    vi.stubEnv('WALLET_TIPS_ENABLED', '')
    expect(await code(prepare(t, s.articleId))).toBe('WALLET_TIPS_OFF')
    expect(
      await t.query(api.walletTips.terms, { articleId: s.articleId })
    ).toMatchObject({ eligible: false, reason: 'WALLET_TIPS_OFF' })
  })

  it('makes a writer with a verified payout address eligible without the balance', async () => {
    const t = newWorld()
    const s = await seed(t)
    expect(
      await t.query(api.walletTips.terms, { articleId: s.articleId })
    ).toMatchObject({
      eligible: true,
      reason: null,
      network: 'TESTNET',
      amountCents: 100,
      payee: AUTHOR,
      coreContractId: CORE,
      tokenContractId: TOKEN,
    })
    // The writer's verified address moved off the registered payee.
    await t.run(async (ctx) => {
      await ctx.db.patch(s.authorId, { stellarAddress: seedAddress(60) })
    })
    expect(
      await t.query(api.walletTips.terms, { articleId: s.articleId })
    ).toMatchObject({ eligible: false, reason: 'PAYOUT_ADDRESS_CHANGED' })
    expect(await code(prepare(t, s.articleId))).toBe('PAYOUT_ADDRESS_CHANGED')
  })

  it('applies the pause guard and the self-tip rules', async () => {
    const t = newWorld()
    const s = await seed(t, true)
    expect(await code(prepare(t, s.articleId))).toBe('PAUSED')
    const t2 = newWorld()
    const s2 = await seed(t2)
    // The payee's own wallet, a co-author's wallet, the owner signed in.
    expect(await code(prepare(t2, s2.articleId, { payer: AUTHOR }))).toBe(
      'SELF_TIP'
    )
    expect(await code(prepare(t2, s2.splitId, { payer: COAUTHOR }))).toBe(
      'SELF_TIP'
    )
    expect(await code(prepare(as(t2, s2.authorId), s2.articleId))).toBe(
      'SELF_TIP'
    )
  })

  it('refuses a malformed payer or observer', async () => {
    const t = newWorld()
    const s = await seed(t)
    expect(
      await code(prepare(t, s.articleId, { payer: 'GNOTANADDRESS' }))
    ).toBe('INVALID_ADDRESS')
    expect(
      await code(
        t.mutation(api.walletTips.prepare, {
          requestId: rid(),
          articleId: s.articleId,
          amountCents: 100,
          payerAddress: GUEST,
          observerKey: 'xyz',
        })
      )
    ).toBe('INVALID_PREPARE')
  })

  it('replays one request id only for the same payer, observer and request', async () => {
    const t = newWorld()
    const s = await seed(t)
    const first = await prepare(t, s.articleId, { requestId: 'wt-replay' })
    const again = await prepare(t, s.articleId, { requestId: 'wt-replay' })
    expect(again).toMatchObject({
      submissionId: first.submissionId,
      existing: true,
    })
    expect(
      await code(prepare(t, s.articleId, { requestId: 'wt-replay', key: KEY2 }))
    ).toBe('REQUEST_CONFLICT')
    expect(
      await code(
        prepare(t, s.articleId, { requestId: 'wt-replay', payer: GUEST2 })
      )
    ).toBe('REQUEST_CONFLICT')
    expect(
      await code(
        prepare(t, s.articleId, { requestId: 'wt-replay', line: true })
      )
    ).toBe('REQUEST_CONFLICT')
  })

  it('rate-limits each browser key, never a paying address', async () => {
    const t = newWorld()
    const s = await seed(t)
    for (let i = 0; i < WALLET_PREPARE_RATE_LIMIT; i++)
      await prepare(t, s.articleId)
    expect(await code(prepare(t, s.articleId))).toBe('RATE_LIMITED')
    // Another browser naming the same wallet is not held up.
    await prepare(t, s.articleId, { key: KEY2 })
    // The window passes.
    vi.advanceTimersByTime(60_000)
    await prepare(t, s.articleId)
  })

  it('lets the same wallet tip again while a sent tip is still checked', async () => {
    const t = newWorld()
    const s = await seed(t)
    const prepared = await prepare(t, s.articleId)
    vi.stubGlobal(
      'fetch',
      fakeRpcFetch(() => ({ status: 'NOT_FOUND' }))
    )
    await t.mutation(api.walletTips.recordSubmitted, {
      submissionId: prepared.submissionId,
      observerKey: KEY,
      txHash: HASH,
    })
    await prepare(t, s.articleId)
  })

  it('takes only the fixed one-dollar amount', async () => {
    const t = newWorld()
    const s = await seed(t)
    expect(await code(prepare(t, s.articleId, { amountCents: 500 }))).toBe(
      'INVALID_PREPARE'
    )
  })

  it('attaches a signed-in reader’s tip to them', async () => {
    const t = newWorld()
    const s = await seed(t)
    const prepared = await prepare(as(t, s.readerId), s.articleId)
    const row = await t.run((ctx) =>
      ctx.db.get(prepared.items[0]!.tipId as Id<'tips'>)
    )
    expect(row!.tipperId).toBe(s.readerId)
    const submission = await t.run((ctx) => ctx.db.get(prepared.submissionId))
    expect(submission).toMatchObject({
      userId: s.readerId,
      payerKind: 'wallet',
    })
  })
})

describe('observer', () => {
  it('reads and records only with the key it started with', async () => {
    const t = newWorld()
    const s = await seed(t)
    const prepared = await prepare(t, s.articleId)
    expect(await receipt(t, prepared, KEY2)).toBeNull()
    expect(await receipt(t, prepared, 'short')).toBeNull()
    expect(await receipt(t, prepared)).toMatchObject({
      network: 'TESTNET',
      status: 'PREPARED',
      uiState: 'checking',
      payerAddress: GUEST,
      amountCents: 100,
      quote: { gross: '40000000', fee: '1000000', net: '39000000' },
      paid: null,
    })
    expect(
      await code(
        t.mutation(api.walletTips.recordSubmitted, {
          submissionId: prepared.submissionId,
          observerKey: KEY2,
          txHash: HASH,
        })
      )
    ).toBe('NOT_FOUND')
    expect(
      await code(
        t.mutation(api.walletTips.recordSendFailed, {
          submissionId: prepared.submissionId,
          observerKey: KEY2,
          reason: 'wallet_rejected',
        })
      )
    ).toBe('NOT_FOUND')
    // A signed-in user's own v2 status read does not open a guest tip.
    expect(
      await as(t, s.readerId).query(api.tipsV2.getTipStatus, {
        submissionId: prepared.submissionId,
      })
    ).toBeNull()
  })

  it('is told that Quilltip is paid on a text it put up itself', async () => {
    const t = newWorld()
    const s = await seed(t)
    await t.run((ctx) =>
      ctx.db.insert('articleCredits', {
        kind: 'sample',
        articleId: s.articleId,
      })
    )
    const credited = await prepare(t, s.articleId)
    const ordinary = await prepare(t, s.splitId)
    expect((await receipt(t, credited))?.writerName).toBe('Quilltip')
    expect((await receipt(t, ordinary))?.writerName).toBe('writer')
  })

  it("names the writer as the account does now, not as the tip's row did then", async () => {
    const t = newWorld()
    const s = await seed(t)
    const prepared = await prepare(t, s.articleId)
    const rowOf = () =>
      t.run((ctx) => ctx.db.get(prepared.items[0]!.tipId as Id<'tips'>))
    const { authorId, authorName } = (await rowOf())!
    const named = async () => (await receipt(t, prepared))?.writerName
    expect(await named()).toBe(authorName)
    await t.run((ctx) => ctx.db.patch(authorId, { name: 'Present Name' }))
    expect(await named()).toBe('Present Name')
    await t.run((ctx) => ctx.db.delete(authorId))
    expect(await named()).toBe('')
    expect((await rowOf())?.authorName).toBe(authorName)
  })

  it('a cancelled approval spends nothing and says so', async () => {
    const t = newWorld()
    const s = await seed(t)
    const prepared = await prepare(t, s.articleId)
    await t.mutation(api.walletTips.recordSendFailed, {
      submissionId: prepared.submissionId,
      observerKey: KEY,
      reason: 'wallet_rejected',
    })
    expect(await receipt(t, prepared)).toMatchObject({
      status: 'FAILED',
      uiState: 'failed',
      failureReason: 'wallet_rejected',
      canRetry: true,
      paid: null,
    })
    const m = await money(t, s)
    expect(m.earnings).toBeNull()
    expect(m.stats?.tipCount ?? 0).toBe(0)
    // The same wallet may tip again at once.
    await prepare(t, s.articleId)
  })
})

describe('reconciliation', () => {
  it('match: one successful transaction and its exact event confirm it, projected once as already paid', async () => {
    const t = newWorld()
    const s = await seed(t)
    const prepared = await prepare(t, s.articleId, { line: true })
    const done = await sendAndVerify(t, prepared, () =>
      successResponse(HASH, [[eventFor(prepared)]])
    )
    expect(done).toMatchObject({
      status: 'CONFIRMED',
      uiState: 'confirmed',
      txHash: HASH,
      line: HL_TEXT,
      paid: { gross: '40000000', fee: '1000000', net: '39000000' },
    })
    const m = await money(t, s)
    // Credited in the verifying mutation, straight to the wallet.
    expect(m.earnings).toMatchObject({
      v2TipCount: 1,
      v2EarnedCents: 97.5,
      walletEarnedBaseUnits: { [TOKEN]: '39000000' },
    })
    expect(m.earnings!.collectedBaseUnits?.[TOKEN] ?? '0').toBe('0')
    // The paying wallet is one reader, the same as one account.
    expect(m.stats).toMatchObject({
      tipCount: 1,
      tipCents: 100,
      distinctTippers: 1,
      unidentifiedTipCount: 0,
    })
    expect(m.passages).toHaveLength(1)
    // Never a balance: no receipt, voucher or claim anywhere.
    expect([m.tabReceipts, m.tabVouchers, m.tabClaims]).toEqual([0, 0, 0])
    // Earnings shows it as collected (in the wallet), not ready to collect.
    const earnings = await as(t, s.authorId).query(api.earnings.mine, {})
    expect(earnings).toMatchObject({
      collectedCents: 97.5,
      availableCents: 0,
      pendingCents: 0,
    })
    // The writer's direct tips list it once, paid, with no reader named.
    const activity = await as(t, s.authorId).query(api.activity.mineDirect, {
      paginationOpts: { cursor: null, numItems: 20 },
    })
    expect(activity.page).toHaveLength(1)
    expect(activity.page[0]).toMatchObject({
      role: 'writer',
      counterparty: { name: 'A reader', username: null },
      passage: HL_TEXT,
      amountCents: 100,
      netCents: 97.5,
      feeCents: 2.5,
      state: 'on-chain',
      requestId: null,
      txHash: null,
    })
  })

  it('replay: the indexer applying the same event again changes nothing', async () => {
    const t = newWorld()
    const s = await seed(t)
    const prepared = await prepare(t, s.articleId)
    await sendAndVerify(t, prepared, () =>
      successResponse(HASH, [[eventFor(prepared)]])
    )
    const before = await money(t, s)
    for (let i = 0; i < 2; i++) {
      const outcome = await t.run((ctx) =>
        applyStoredTippedEvent(ctx, {
          contractId: CORE,
          txHash: HASH,
          ledger: 6_000_000,
          eventId: '0006000000-0000000001',
          event: storedEvent(prepared),
          now: Date.now(),
        })
      )
      expect(outcome).toBe('already_final')
    }
    expect(await money(t, s)).toEqual(before)
  })

  it('mismatch: a different amount is held for review and credits nothing', async () => {
    const t = newWorld()
    const s = await seed(t)
    const prepared = await prepare(t, s.articleId)
    const done = await sendAndVerify(t, prepared, () =>
      successResponse(HASH, [
        [eventFor(prepared, { gross: BigInt('39999999') })],
      ])
    )
    expect(done).toMatchObject({
      status: 'MISMATCH',
      uiState: 'mismatch_review',
      needsReview: true,
      canRetry: false,
      paid: null,
    })
    const m = await money(t, s)
    expect(m.earnings).toBeNull()
    expect(m.stats?.tipCount ?? 0).toBe(0)
  })

  it('a transaction without the tip’s event is never Sent, and is not held for review', async () => {
    const t = newWorld()
    const s = await seed(t)
    const prepared = await prepare(t, s.articleId)
    const done = await sendAndVerify(t, prepared, () =>
      successResponse(HASH, [[]])
    )
    // Not found: the sweep finds the tip's event or ends the tip.
    expect(done).toMatchObject({ status: 'SUBMITTED', paid: null })
    expect(done?.uiState).not.toBe('confirmed')
    expect(done?.needsReview).not.toBe(true)
    expect((await money(t, s)).earnings).toBeNull()
  })

  it('duplicate: one hash belongs to one tip; the same hash again is a no-op', async () => {
    const t = newWorld()
    const s = await seed(t)
    const first = await prepare(t, s.articleId)
    const second = await prepare(t, s.articleId, { payer: GUEST2, key: KEY2 })
    vi.stubGlobal(
      'fetch',
      fakeRpcFetch(() => ({ status: 'NOT_FOUND' }))
    )
    await t.mutation(api.walletTips.recordSubmitted, {
      submissionId: first.submissionId,
      observerKey: KEY,
      txHash: HASH,
    })
    expect(
      await t.mutation(api.walletTips.recordSubmitted, {
        submissionId: first.submissionId,
        observerKey: KEY,
        txHash: HASH,
      })
    ).toMatchObject({ duplicate: true })
    expect(
      await code(
        t.mutation(api.walletTips.recordSubmitted, {
          submissionId: second.submissionId,
          observerKey: KEY2,
          txHash: HASH,
        })
      )
    ).toBe('DUPLICATE_TX')
    // A sent tip cannot be marked cancelled.
    expect(
      await code(
        t.mutation(api.walletTips.recordSendFailed, {
          submissionId: first.submissionId,
          observerKey: KEY,
          reason: 'wallet_rejected',
        })
      )
    ).toBe('INVALID_STATE')
  })

  it('orphan: an event whose hash the page never recorded links to its tip, once', async () => {
    const t = newWorld()
    const s = await seed(t)
    const prepared = await prepare(t, s.articleId)
    // The page went away after the wallet sent it: no hash recorded.
    const outcome = await t.run((ctx) =>
      applyStoredTippedEvent(ctx, {
        contractId: CORE,
        txHash: HASH2,
        ledger: 6_000_000,
        eventId: '0006000000-0000000001',
        event: storedEvent(prepared),
        now: Date.now(),
      })
    )
    expect(outcome).toBe('linked')
    expect(await receipt(t, prepared)).toMatchObject({
      status: 'CONFIRMED',
      uiState: 'confirmed',
      txHash: HASH2,
    })
    expect((await money(t, s)).earnings).toMatchObject({ v2TipCount: 1 })
  })

  it('orphan: an event for a tip recorded as cancelled is flagged, never dropped or credited', async () => {
    const t = newWorld()
    const s = await seed(t)
    const prepared = await prepare(t, s.articleId)
    await t.mutation(api.walletTips.recordSendFailed, {
      submissionId: prepared.submissionId,
      observerKey: KEY,
      reason: 'wallet_rejected',
    })
    const outcome = await t.run((ctx) =>
      applyStoredTippedEvent(ctx, {
        contractId: CORE,
        txHash: HASH,
        ledger: 6_000_000,
        eventId: '0006000000-0000000001',
        event: storedEvent(prepared),
        now: Date.now(),
      })
    )
    expect(outcome).toBe('conflict')
    expect(await receipt(t, prepared)).toMatchObject({
      uiState: 'mismatch_review',
      needsReview: true,
      canRetry: false,
    })
    expect((await money(t, s)).earnings).toBeNull()
  })
})

describe('one caller cannot hold up another', () => {
  it('many browsers preparing at once leave a new reader free to tip', async () => {
    const t = newWorld()
    const s = await seed(t)
    for (let k = 0; k < 20; k++)
      for (let i = 0; i < WALLET_PREPARE_RATE_LIMIT; i++)
        await prepare(t, s.articleId, {
          payer: seedAddress(100 + k),
          key: keyOf(k + 1),
        })
    expect(await outcome(prepare(t, s.articleId))).toBe('ok')
  })

  it('a tip that names someone else’s wallet does not stop that wallet', async () => {
    const t = newWorld()
    const s = await seed(t)
    vi.stubGlobal(
      'fetch',
      fakeRpcFetch(() => ({ status: 'NOT_FOUND' }))
    )
    const theirs = await prepare(t, s.articleId, { payer: GUEST, key: KEY2 })
    await t.mutation(api.walletTips.recordSubmitted, {
      submissionId: theirs.submissionId,
      observerKey: KEY2,
      txHash: 'ee'.repeat(32),
    })
    // Its check runs (once) and finds nothing; the wallet is still free.
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
    await freshPrice(t)
    expect(await outcome(prepare(t, s.articleId, { payer: GUEST }))).toBe('ok')
  })

  it('prepares naming an address do not spend that address’s budget', async () => {
    const t = newWorld()
    const s = await seed(t)
    for (let i = 0; i < WALLET_PREPARE_RATE_LIMIT; i++)
      await prepare(t, s.articleId, { payer: GUEST, key: KEY2 })
    expect(await outcome(prepare(t, s.articleId, { payer: GUEST }))).toBe('ok')
  })

  it('records on other tips do not stop a reader recording a sent hash', async () => {
    const t = newWorld()
    const s = await seed(t)
    vi.stubGlobal(
      'fetch',
      fakeRpcFetch(() => ({ status: 'NOT_FOUND' }))
    )
    for (let a = 0; a < 60; a++) {
      const p = await prepare(t, s.articleId, {
        payer: seedAddress(100 + (a % 20)),
        key: keyOf(a + 1),
      })
      for (let i = 0; i < 10; i++)
        await t.mutation(api.walletTips.recordSubmitted, {
          submissionId: p.submissionId,
          observerKey: keyOf(a + 1),
          txHash: 'ee'.repeat(31) + (a + 16).toString(16),
        })
    }
    const mine = await prepare(t, s.articleId)
    expect(
      await outcome(
        t.mutation(api.walletTips.recordSubmitted, {
          submissionId: mine.submissionId,
          observerKey: KEY,
          txHash: HASH,
        })
      )
    ).toBe('ok')
  })

  it('the same hash recorded again is free', async () => {
    const t = newWorld()
    const s = await seed(t)
    vi.stubGlobal(
      'fetch',
      fakeRpcFetch(() => ({ status: 'NOT_FOUND' }))
    )
    const mine = await prepare(t, s.articleId)
    for (let i = 0; i < 30; i++)
      expect(
        await outcome(
          t.mutation(api.walletTips.recordSubmitted, {
            submissionId: mine.submissionId,
            observerKey: KEY,
            txHash: HASH,
          })
        )
      ).toBe('ok')
  })
})

describe('supporters', () => {
  /** One verified $1 wallet tip on the line, paid by `payer`. */
  async function paid(t: T, s: Seeded, payer: string, hash: string) {
    await freshPrice(t)
    const prepared = await prepare(t, s.articleId, { payer, line: true })
    const done = await sendAndVerify(
      t,
      prepared,
      () => successResponse(hash, [[eventFor(prepared)]]),
      hash
    )
    expect(done).toMatchObject({ status: 'CONFIRMED' })
  }

  /** Runs the daily copy, then reads what the public sees. */
  async function publicView(t: T, s: Seeded) {
    await t.mutation(internal.counts.startSnapshot, {})
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
    return {
      article: await t.query(api.counts.article, { articleId: s.articleId }),
      lines: await t.query(api.passages.forArticle, {
        articleId: s.articleId,
      }),
    }
  }

  it('two different wallets are two readers; no address is public', async () => {
    const t = newWorld()
    const s = await seed(t)
    await paid(t, s, GUEST, HASH)
    await paid(t, s, GUEST2, HASH2)
    const m = await money(t, s)
    expect(m.stats).toMatchObject({
      tipCount: 2,
      tipCents: 200,
      distinctTippers: 2,
      unidentifiedTipCount: 0,
    })
    expect(m.passages[0]).toMatchObject({
      tipCount: 2,
      distinctTippers: 2,
      unidentifiedTipCount: 0,
    })
    // Counts only: the credit is the same two tips, whoever paid them.
    expect(m.earnings).toMatchObject({
      v2TipCount: 2,
      v2EarnedCents: 195,
      walletEarnedBaseUnits: { [TOKEN]: '78000000' },
    })
    const view = await publicView(t, s)
    expect(view.article).toEqual({ label: 'readers', count: 2 })
    expect(view.lines.lines).toEqual([
      expect.objectContaining({ label: 'readers', count: 2 }),
    ])
    // The stored reader key holds no address, and no public read shows one.
    const keys = await t.run(async (ctx) =>
      (await ctx.db.query('tipCountEntries').collect()).map((e) => e.readerKey)
    )
    expect(keys).toHaveLength(2)
    for (const key of keys) expect(key).toMatch(/^w:[0-9a-f]{64}$/)
    const shown = JSON.stringify(view)
    for (const text of [GUEST, GUEST2, ...keys.map(String)])
      expect(shown).not.toContain(text)
  })

  it('the same wallet tipping twice stays one reader, under the public floor', async () => {
    const t = newWorld()
    const s = await seed(t)
    await paid(t, s, GUEST, HASH)
    await paid(t, s, GUEST, HASH2)
    const m = await money(t, s)
    expect(m.stats).toMatchObject({
      tipCount: 2,
      distinctTippers: 1,
      unidentifiedTipCount: 0,
    })
    expect(m.earnings).toMatchObject({ v2TipCount: 2, v2EarnedCents: 195 })
    // One contributor: below the two-contributor minimum, nothing public.
    const view = await publicView(t, s)
    expect(view.article).toBeNull()
    expect(view.lines).toEqual({ lines: [] })
  })
})

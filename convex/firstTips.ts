/**
 * A newcomer's first tab tip, signed early and accepted by Quilltip.
 *
 * 1. `hold` (signed in, beside `practice.grantFirst`): fixes the receipt
 *    for a fresh account (key 0, seq 1, cumulative before 0) at a fresh
 *    price and stores it `unsigned`, with a 10-minute life.
 * 2. `sign`: the page signs that receipt with its device key; the signature
 *    is verified over the payload recomputed here, and the hold is `held`.
 * 3. `accept` (internal): once the first gift is sent and indexed and the
 *    account's deploy is recorded, the existing `prepareTabTip` (with the
 *    hold's price and client reference) and `submitTabTip` (with the stored
 *    signature) accept it, with every rule they apply to any tip. It runs
 *    from the gift's own path (`practice.grantFirst` and the scheduled send,
 *    after their index wait), from `sign` when the gift landed first, and
 *    from `check`.
 * 4. `check` (internal, scheduled): one chain per hold, started by `sign`,
 *    every `CHECK_STEP_MS` while the hold lives, and one run at the end of
 *    every hold's life. It fails a hold whose life ended or whose account
 *    cannot open, asks for the acceptance of a held one whose gift has
 *    landed, and asks again for a gift the network did not queue (at most
 *    `HOLD_GIFT_ASKS` times). No standing job: with no hold, nothing runs.
 * 5. `release`: the page lets go of a hold it could not sign, or of a press
 *    it ends unsent. The hold fails.
 *
 * A first gift refused for good fails its hold at once
 * (`practiceStore.fail`, `failHoldsOfGift`).
 *
 * Off unless `FIRST_TIP_HOLD_ENABLED=true` (`firstTipHoldsEnabled`). While
 * off, `hold` and `sign` refuse with
 * `FIRST_TIP_HOLD_OFF` and store nothing; a successful ordinary prepare closes
 * a live hold first. A read never predicts a failure from a switch.
 * `accept` and `check` fail such a hold with
 * `HOLD_OFF` and prepare nothing.
 *
 * A hold is for the account's first tip only (`notFirstTip`).
 *
 * A hold that fails is never accepted, whatever lands later. While a signed
 * hold is live, no other tip of the user is prepared (`TAB_FIRST_TIP_HELD`).
 * An unsigned hold blocks nothing: once another tip exists for its press or
 * the user, `sign` refuses it (`HOLD_NOT_FIRST`). Nothing is asked again
 * under a session that ended (sign-out). A hold
 * has no `tips` row, no count, no writer screen and no settlement candidate
 * until it is accepted.
 */
import {
  getAuthSessionId,
  getAuthUserId,
  liveIdentity,
  originLive,
} from './lib/liveSession'
import { ConvexError, v } from 'convex/values'
import { StrKey } from '@stellar/stellar-sdk'
import { internal } from './_generated/api'
import type { Doc, Id } from './_generated/dataModel'
import {
  internalAction,
  internalMutation,
  internalQuery,
  mutation,
  query,
  type ActionCtx,
  type MutationCtx,
  type QueryCtx,
} from './_generated/server'
import { requireProtectedKey } from './lib/chain/keyProtection'
import { isHexOfLength, newClientRefHex } from './lib/chain/ids'
import { verifyEd25519 } from './lib/chain/voucher'
import { highlightValidator } from './lib/chain/tipArgs'
import {
  cachedChainConfig,
  evaluateTabReadiness,
  tabReadyForOperation,
} from './lib/chain/tabReadiness'
import { requestSettlement } from './lib/chain/settleSchedule'
import {
  centsToStroops,
  tabReceiptEvidence,
  checkTipArticle,
  prepareTabTip,
  requirePublishedTipArticle,
  requireTabChain,
  submitTabTip,
  tabAccountForReader,
  tabError,
  tabKey,
  tabLimits,
  tabPriceIsFresh,
  tipPassage,
  tipRowByRequest,
  utcDay,
  validRequestId,
  type SubmittedTabTip,
} from './lib/chain/tabLedger'
import {
  HELD_KEY_ID,
  HELD_SEQ,
  HELD_TIP_CENTS,
  HOLDS_PER_DAY,
  HOLD_GIFT_ASKS,
  HOLD_LIFE_MS,
  heldPayload,
  heldReceipt,
  holdIsLive,
  firstTipHoldsEnabled,
  liveHoldOf,
  type HoldRow,
} from './lib/chain/firstTipHold'
import {
  callerOf,
  isPresentId,
  oldId,
  presentRevision,
  textOfId,
  whyUnknown,
  type WhyUnknown,
} from './lib/chain/tipRevision'
import { noteStage } from './lib/firstTipStages'
import { forAccountArg, requireForAccount } from './lib/forAccount'
import { practiceConfig } from './lib/practiceConfig'
import { SponsorRefusal } from './lib/sponsor/policy'
import { passkeyAccountOf } from './lib/passkey/accountOf'
import { passkeySessionCredential } from './lib/passkey/sessionCredential'
import { verifiedStellarAddress } from './lib/walletVerification'

/** Between two checks of a held tip (`check`). */
export const CHECK_STEP_MS = 30_000

/** One coded refusal for every caller while the switch is off. */
function requireOn(): void {
  if (!firstTipHoldsEnabled()) {
    holdError('FIRST_TIP_HOLD_OFF', 'Held first tips are not on here.')
  }
}

function holdError(code: string, message: string): never {
  throw new ConvexError({ code, message })
}

async function requireCaller(ctx: QueryCtx) {
  const identity = await liveIdentity(ctx)
  if (!identity) holdError('UNAUTHENTICATED', 'Sign in first.')
  return identity
}

async function requireUserId(ctx: QueryCtx): Promise<Id<'users'>> {
  return (await requireCaller(ctx)).userId
}

/** What the page signs: the receipt and the voucher's fixed parts. */
export type HeldTip = {
  holdId: Id<'firstTipHolds'>
  status: HoldRow['status']
  tabContractId: string
  readerAddress: string
  writer: string
  keyId: number
  seq: number
  cumulativeBefore: string
  amount: string
  receipt: ReturnType<typeof heldReceipt>
  /** Leaf hashes of the receipts before this one: none. */
  leafHashes: string[]
  expiresAt: number
  /**
   * How long the hold has left, as of this answer: the page counts it on
   * its own clock from the answer's arrival, never comparing its clock
   * with `expiresAt`.
   */
  lifeMs: number
  /** True when an earlier call with this request id made the hold. */
  existing: boolean
}

function heldTip(hold: HoldRow, existing: boolean, now: number): HeldTip {
  return {
    holdId: hold._id,
    status: hold.status,
    tabContractId: hold.tabContractId,
    readerAddress: hold.reader,
    writer: hold.writerAddress,
    keyId: HELD_KEY_ID,
    seq: HELD_SEQ,
    cumulativeBefore: '0',
    amount: hold.amount,
    receipt: heldReceipt(hold),
    leafHashes: [],
    expiresAt: hold.expiresAt,
    lifeMs: Math.max(0, hold.expiresAt - now),
    existing,
  }
}

/** The user's first grant made for the hold's device key, if not failed. */
async function giftFor(
  ctx: QueryCtx,
  hold: Pick<HoldRow, 'userId' | 'devicePublicKey'>
): Promise<Doc<'practiceGrants'> | null> {
  const grants = await ctx.db
    .query('practiceGrants')
    .withIndex('by_user', (q) => q.eq('userId', hold.userId))
    .collect()
  return (
    grants.find(
      (g) =>
        g.kind === 'session' &&
        g.status !== 'failed' &&
        g.devicePublicKey === hold.devicePublicKey
    ) ?? null
  )
}

/**
 * Whether the hold cannot be the account's first tip: the first gift can
 * never register the hold's key as key 0 (a first grant with another device
 * key that did not fail, or a key 0 with another public key), or the user
 * has tipped already (an accepted receipt on any of the user's tab
 * accounts or the reader's, or key 0 with tips accepted).
 */
export async function notFirstTip(
  ctx: QueryCtx,
  o: {
    userId: Id<'users'>
    reader: string
    devicePublicKey: string
    tabContractId: string
    chainEpoch: string
  }
): Promise<boolean> {
  const grants = await ctx.db
    .query('practiceGrants')
    .withIndex('by_user', (q) => q.eq('userId', o.userId))
    .collect()
  if (
    grants.some(
      (g) =>
        g.kind === 'session' &&
        g.status !== 'failed' &&
        g.devicePublicKey !== o.devicePublicKey
    )
  ) {
    return true
  }
  const account = await tabAccountForReader(ctx, {
    readerAddress: o.reader,
    tabContractId: o.tabContractId,
    chainEpoch: o.chainEpoch,
  })
  const accounts = await ctx.db
    .query('tabAccounts')
    .withIndex('by_user', (q) => q.eq('userId', o.userId))
    .collect()
  if (account && !accounts.some((a) => a._id === account._id)) {
    accounts.push(account)
  }
  for (const a of accounts) {
    const accepted = await ctx.db
      .query('tabReceipts')
      .withIndex('by_account_accepted', (q) => q.eq('tabAccountId', a._id))
      .first()
    if (accepted) return true
  }
  if (!account) return false
  const key = await tabKey(ctx, account._id, HELD_KEY_ID)
  if (!key) return false
  return (
    (!!key.publicKey && key.publicKey !== o.devicePublicKey) ||
    BigInt(key.acceptedTotal) > BigInt(0)
  )
}

// ---------------------------------------------------------------------------
// Hold and sign (the page)

/**
 * Fixes the first tip's receipt for a fresh account and stores it as an
 * unsigned hold. Signed in, from a session the account's passkey made
 * within 10 minutes, with a protected device key. Repeating a `requestId`
 * returns the same hold.
 */
export const hold = mutation({
  args: {
    devicePublicKey: v.string(),
    extractable: v.optional(v.boolean()),
    requestId: v.string(),
    articleId: v.id('articles'),
    amountCents: v.number(),
    highlight: v.optional(v.union(highlightValidator, v.null())),
    /** The press, for an id made before the page knew a number. */
    pressId: v.optional(v.string()),
    /** The reader who pressed: another caller is refused with nothing
     * written (`lib/forAccount.ts`). */
    forAccount: forAccountArg,
  },
  handler: async (ctx, args): Promise<HeldTip> => {
    requireOn()
    const now = Date.now()
    const userId = await requireUserId(ctx)
    requireForAccount(userId, args.forAccount)
    requireProtectedKey(args.extractable)
    const device = args.devicePublicKey.toLowerCase()
    if (!isHexOfLength(device, 32) || /^0+$/.test(device)) {
      holdError('HOLD_INVALID', 'Invalid device key.')
    }
    if (!validRequestId(args.requestId)) {
      holdError(
        'HOLD_INVALID',
        'requestId must be 1 to 100 letters, digits, "-" or "_".'
      )
    }
    // The same press again: the same hold, in whatever state it is now.
    const same = await ctx.db
      .query('firstTipHolds')
      .withIndex('by_request', (q) => q.eq('requestId', args.requestId))
      .first()
    if (same) {
      if (
        same.userId !== userId ||
        same.devicePublicKey !== device ||
        same.articleId !== args.articleId ||
        same.amountCents !== args.amountCents ||
        same.highlight?.text !== args.highlight?.text ||
        same.highlight?.startOffset !== args.highlight?.startOffset ||
        same.highlight?.endOffset !== args.highlight?.endOffset
      ) {
        holdError('HOLD_INVALID', 'requestId belongs to another request.')
      }
      if (same.status === 'accepted') {
        const status = await resolvedHold(ctx, same)
        return heldTip({ ...same, status }, true, now)
      }
      return heldTip(same, true, now)
    }
    if (await tipRowByRequest(ctx, args.requestId)) {
      holdError('HOLD_INVALID', 'requestId belongs to another request.')
    }
    const present = await presentRevision(ctx, userId)
    const caller = callerOf(args)
    if (
      !isPresentId(
        args.requestId,
        present.text,
        caller && { ...caller, seen: null }
      )
    )
      oldId(present, caller)

    const chain = requireTabChain()
    const config = await ctx.db
      .query('chainConfig')
      .withIndex('by_network', (q) => q.eq('network', chain.network))
      .first()
    if (!config || config.chainEpoch !== chain.chainEpoch || !config.minTip) {
      tabError('CHAIN_CONFIG_MISSING', 'The chain configuration is not loaded.')
    }
    if (!tabReadyForOperation(process.env, config, now)) {
      tabError('TAB_NOT_READY', 'Quick tips are unavailable right now.')
    }
    // Practice money on, and the tip within the gift.
    let practice: ReturnType<typeof practiceConfig>
    try {
      practice = practiceConfig()
    } catch (error) {
      if (error instanceof SponsorRefusal) holdError(error.code, error.message)
      throw error
    }
    if (
      args.amountCents !== HELD_TIP_CENTS ||
      args.amountCents > practice.giftCents
    ) {
      holdError('HOLD_AMOUNT', 'Only a $1 first tip is held.')
    }

    // The reader is the user's passkey account: its verified address once
    // the deploy is recorded, the account row before that.
    const user = await ctx.db.get(userId)
    const verified = verifiedStellarAddress(user, chain.passphrase)
    const reader =
      verified && StrKey.isValidContract(verified)
        ? verified
        : ((await passkeyAccountOf(ctx, userId, chain.passphrase))
            ?.contractId ?? null)
    if (!reader || !StrKey.isValidContract(reader)) {
      holdError(
        'PRACTICE_NOT_PASSKEY',
        'Practice money goes to a passkey account.'
      )
    }
    const rawSession = await getAuthSessionId(ctx)
    const sessionId = rawSession
      ? (ctx.db.normalizeId('authSessions', rawSession) ?? undefined)
      : undefined
    await passkeySessionCredential(ctx, {
      userId,
      reader,
      passphrase: chain.passphrase,
      sessionId,
      now,
    })

    if (await liveHoldOf(ctx, userId, now)) {
      holdError('HOLD_LIVE', 'Your first tip is still on its way.')
    }
    const day = utcDay(now)
    const today = await ctx.db
      .query('firstTipHolds')
      .withIndex('by_user_created', (q) =>
        q.eq('userId', userId).gte('createdAt', Date.parse(`${day}T00:00:00Z`))
      )
      .take(HOLDS_PER_DAY)
    if (today.length >= HOLDS_PER_DAY) {
      holdError('HOLD_DAY_LIMIT', 'Try your first tip again tomorrow.')
    }
    if (
      await notFirstTip(ctx, {
        userId,
        reader,
        devicePublicKey: device,
        tabContractId: chain.tabContractId,
        chainEpoch: chain.chainEpoch,
      })
    ) {
      holdError('HOLD_NOT_FIRST', 'This is not a first tip.')
    }

    const { article, chainArticle, writerAddress } = await checkTipArticle(
      ctx,
      chain,
      args.articleId,
      { userId, address: reader }
    )
    const price = await ctx.db.query('xlmPriceCache').first()
    if (!price || !tabPriceIsFresh(price, now)) {
      tabError('TAB_PRICE_UNAVAILABLE', 'No current XLM price is available.')
    }
    const amount = centsToStroops(args.amountCents, price.priceUsd)
    if (amount < BigInt(config.minTip)) {
      tabError('TAB_BELOW_MINIMUM', 'The tip is below the minimum.')
    }
    if (amount > tabLimits(process.env, price.priceUsd).tipMax) {
      tabError('TAB_ABOVE_TIP_MAX', 'The tip is above the tab tip maximum.')
    }
    const highlightId = args.highlight
      ? (await tipPassage(article, args.highlight)).highlightKey
      : null

    const id = await ctx.db.insert('firstTipHolds', {
      userId,
      requestId: args.requestId,
      status: 'unsigned',
      devicePublicKey: device,
      reader,
      network: chain.network,
      chainEpoch: chain.chainEpoch,
      tabContractId: chain.tabContractId,
      articleId: article._id,
      writerAddress,
      amountCents: args.amountCents,
      amount: amount.toString(),
      priceUsd: price.priceUsd,
      priceSource: price.source,
      priceFetchedAt: price.fetchedAt,
      clientRef: newClientRefHex(),
      contentHash: chainArticle.contentHash,
      articleKey: chainArticle.articleKey,
      highlightId,
      ...(args.highlight !== undefined ? { highlight: args.highlight } : {}),
      ...(sessionId ? { sessionId } : {}),
      day,
      expiresAt: now + HOLD_LIFE_MS,
      createdAt: now,
      updatedAt: now,
    })
    // One run at the end of its life, in case it is never signed.
    await ctx.scheduler.runAt(
      now + HOLD_LIFE_MS + 1,
      internal.firstTips.check,
      {
        holdId: id,
      }
    )
    return heldTip((await ctx.db.get(id))!, false, now)
  },
})

/**
 * Stores the device key's signature of a hold, verified against that key
 * over the payload recomputed here. A signature that does not verify
 * stores nothing. The same signature again is answered the same.
 */
export const sign = mutation({
  args: { holdId: v.id('firstTipHolds'), signature: v.string() },
  handler: async (ctx, args): Promise<{ status: 'held' | 'accepted' }> => {
    requireOn()
    const now = Date.now()
    const { userId, sessionId } = await requireCaller(ctx)
    const row = await ctx.db.get(args.holdId)
    if (!row || row.userId !== userId) {
      holdError('HOLD_NOT_FOUND', 'Held tip not found.')
    }
    if (
      row.status !== 'accepted' &&
      (!row.sessionId || row.sessionId !== sessionId)
    )
      holdError('SIGN_IN_AGAIN', 'Sign in again.')
    const signature = args.signature.toLowerCase()
    if (!isHexOfLength(signature, 64)) {
      tabError('TAB_INVALID_SIGNATURE', 'The voucher signature is malformed.')
    }
    if (row.status === 'held' || row.status === 'accepted') {
      if (row.signature === signature) {
        if (
          row.status === 'accepted' &&
          (await resolvedHold(ctx, row)) === 'failed'
        )
          holdError('HOLD_FAILED', 'This tip did not go through.')
        return { status: row.status }
      }
      holdError('HOLD_SIGNED', 'This tip is already signed.')
    }
    if (row.status === 'failed') {
      holdError('HOLD_FAILED', 'This tip did not go through.')
    }
    if (!holdIsLive(row, now)) {
      holdError('HOLD_EXPIRED', 'This tip did not go through.')
    }
    const chain = requireTabChain()
    if (
      row.tabContractId !== chain.tabContractId ||
      row.chainEpoch !== chain.chainEpoch
    ) {
      holdError('HOLD_FAILED', 'This tip did not go through.')
    }
    // Another tip came first (the page gave up on this hold and sent the
    // press, or any tip, through today's path): this one is never signed,
    // so it never blocks a tip and is never accepted. Nothing is written;
    // the page lets it go, or its end fails it.
    if (
      (await tipRowByRequest(ctx, row.requestId)) ||
      (await notFirstTip(ctx, {
        userId: row.userId,
        reader: row.reader,
        devicePublicKey: row.devicePublicKey,
        tabContractId: chain.tabContractId,
        chainEpoch: chain.chainEpoch,
      }))
    ) {
      holdError('HOLD_NOT_FIRST', 'This is not a first tip.')
    }
    // Recheck publication only for a new signature. A retry of a stored
    // signature returns the original outcome above.
    await requirePublishedTipArticle(ctx, row.articleId)
    if (
      !verifyEd25519(
        row.devicePublicKey,
        heldPayload(row, chain.passphrase),
        signature
      )
    ) {
      tabError('TAB_INVALID_SIGNATURE', 'The voucher signature is not valid.')
    }
    await ctx.db.patch(row._id, {
      status: 'held',
      signature,
      signedAt: now,
      updatedAt: now,
    })
    noteStage('hold_signed')
    if (await giftFor(ctx, row)) noteStage('hold_ready')
    // The hold's own chain of checks, until it is accepted or ends.
    await ctx.scheduler.runAfter(CHECK_STEP_MS, internal.firstTips.check, {
      holdId: row._id,
    })
    // The gift landed before the signature: accepted now, not at the
    // first check.
    if (await giftLanded(ctx, row)) {
      await ctx.scheduler.runAfter(0, internal.firstTips.acceptOne, {
        holdId: row._id,
      })
    }
    return { status: 'held' }
  },
})

/**
 * Lets go of the caller's hold that is not accepted yet: the page could not
 * sign it, or ends its press unsent. The hold fails (`HOLD_RELEASED`) and is
 * never accepted. Answers the row's status after that: `accepted` when
 * Quilltip accepted it first. A closed receipt must not be reported
 * as a hold that was never accepted. Never `failed` while the receipt may only
 * be missing here (`whyUnknown`).
 */
export const release = mutation({
  args: { holdId: v.id('firstTipHolds') },
  handler: async (ctx, args): Promise<HoldResult> => {
    const userId = await requireUserId(ctx)
    const row = await ctx.db.get(args.holdId)
    if (!row || row.userId !== userId) {
      holdError('HOLD_NOT_FOUND', 'Held tip not found.')
    }
    if (row.status === 'unsigned' || row.status === 'held') {
      await failRow(ctx, row, 'HOLD_RELEASED', Date.now())
      return { status: (await whyUnknown(ctx, row.createdAt)) ?? 'failed' }
    }
    const why =
      row.status === 'failed' && (await whyUnknown(ctx, row.createdAt))
    return why ? { status: why } : holdResult(row, await resolvedHold(ctx, row))
  },
})

type HoldResult = {
  status: HoldRow['status'] | WhyUnknown
  failure?: string
}

/** A terminal receipt can include a partial payment. Keep that history
 * distinct from a hold that failed before the writer could be credited. */
function holdResult(row: HoldRow, status: HoldRow['status']): HoldResult {
  return row.status === 'accepted' && status === 'failed'
    ? { status, failure: 'TAB_NOT_ACCEPTED' }
    : { status }
}

async function resolvedHold(ctx: QueryCtx, row: HoldRow) {
  if (row.status !== 'accepted') return row.status
  const state = await holdReceiptState(ctx, row)
  if (!state) holdError('HOLD_UNCONFIRMED', 'Checking your first tip.')
  return state
}

/** Also what became of a sent saved first tip (`savedTips.mine`). */
export async function holdReceiptState(
  ctx: QueryCtx,
  row: Pick<
    HoldRow,
    | 'receiptId'
    | 'tipRowId'
    | 'network'
    | 'amountCents'
    | 'reader'
    | 'userId'
    | 'requestId'
    | 'articleId'
    | 'amount'
    | 'writerAddress'
    | 'clientRef'
    | 'chainEpoch'
  >
) {
  if (!row.receiptId || !row.tipRowId) return null
  const receipt = await ctx.db.get(row.receiptId)
  const tip = await ctx.db.get(row.tipRowId)
  if (
    !receipt ||
    !tip ||
    receipt.network !== row.network ||
    tip.amountCents !== row.amountCents ||
    tip.expectedTipperAddress !== row.reader ||
    tip.tipperId !== row.userId ||
    tip.requestId !== row.requestId ||
    receipt.articleId !== row.articleId ||
    receipt.amount !== row.amount ||
    receipt.writerAddress !== row.writerAddress ||
    receipt.clientRef !== row.clientRef ||
    receipt.chainEpoch !== row.chainEpoch
  )
    return null
  return (await tabReceiptEvidence(ctx, tip, receipt))?.state ?? null
}

/**
 * The caller's hold for a press: its state, and whether its gift is
 * reserved or sent (`ready`). Null when there is none. Switching off can
 * be reversed before a check runs. Only a committed failure is final.
 * Remaining life and time past expiry are measured against
 * the same server clock at read time, even while off. Expiry alone does
 * not change the row's status here; `check` fails it at the end of its life.
 * Without an accepted receipt only `not-yet` or `not-here` while the receipt
 * may be missing here (`whyUnknown`).
 */
export const state = query({
  args: { requestId: v.string() },
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx)
    if (!userId) return null
    const row = await ctx.db
      .query('firstTipHolds')
      .withIndex('by_request', (q) => q.eq('requestId', args.requestId))
      .first()
    if (row && row.userId !== userId) return null
    if (row?.status !== 'accepted') {
      const why = await whyUnknown(
        ctx,
        row?.createdAt ?? textOfId(args.requestId)
      )
      if (why) return { status: why }
    }
    if (!row) return null
    const now = Date.now()
    const timing = {
      expiresAt: row.expiresAt,
      lifeMs: Math.max(0, row.expiresAt - now),
      expiredMs: Math.max(0, now - row.expiresAt),
    }
    const status =
      row.status === 'accepted' ? await holdReceiptState(ctx, row) : row.status
    if (!status) return null
    return {
      holdId: row._id,
      status,
      ready: status === 'held' && (await giftFor(ctx, row)) !== null,
      failure:
        status === 'failed'
          ? (holdResult(row, status).failure ?? row.failure ?? 'HOLD_FAILED')
          : null,
      ...timing,
    }
  },
})

// ---------------------------------------------------------------------------
// Acceptance (Quilltip)

export type AcceptAnswer =
  | { status: 'accepted'; accepted: SubmittedTabTip }
  | { status: 'waiting'; why: string }
  | { status: 'failed'; failure: string }
  | { status: 'none' }

async function failRow(
  ctx: MutationCtx,
  row: HoldRow,
  failure: string,
  now: number
): Promise<AcceptAnswer> {
  await ctx.db.patch(row._id, {
    status: 'failed',
    failure: failure.slice(0, 100),
    updatedAt: now,
  })
  return { status: 'failed', failure }
}

/** Whether the hold's gift is sent and indexed, and its account recorded. */
async function giftLanded(ctx: QueryCtx, row: HoldRow): Promise<boolean> {
  const gift = await giftFor(ctx, row)
  if (
    !gift ||
    gift.status !== 'sent' ||
    gift.indexedAt === undefined ||
    gift.reader !== row.reader
  ) {
    return false
  }
  const user = await ctx.db.get(row.userId)
  const chain = requireTabChain()
  return verifiedStellarAddress(user, chain.passphrase) === row.reader
}

/**
 * Why the hold's account can never open at its address, as the gift's own
 * answer names it; null while it is open or may still open. The same
 * reading as a first grant's replay (`practiceStore.deviceReplay`).
 */
async function accountWillNotOpen(
  ctx: QueryCtx,
  row: HoldRow
): Promise<string | null> {
  const chain = requireTabChain()
  const account = await passkeyAccountOf(ctx, row.userId, chain.passphrase)
  if (!account || account.contractId !== row.reader) {
    return 'PRACTICE_NOT_PASSKEY'
  }
  if (account.deployed) return null
  if (account.feeOverCap) return 'PRACTICE_ACCOUNT_FEE'
  if (account.stage === 'failed' && !account.willRetry) {
    return 'PRACTICE_ACCOUNT_FAILED'
  }
  return null
}

/**
 * Whether the hold's first gift was asked for and closed with nothing
 * sent, with no other ask open: the node did not queue it (any other close
 * fails the hold, `failHoldsOfGift`), so it may be asked again.
 */
async function giftNotQueued(ctx: QueryCtx, row: HoldRow): Promise<boolean> {
  const grants = await ctx.db
    .query('practiceGrants')
    .withIndex('by_user', (q) => q.eq('userId', row.userId))
    .collect()
  const mine = grants.filter(
    (g) => g.kind === 'session' && g.devicePublicKey === row.devicePublicKey
  )
  return mine.length > 0 && mine.every((g) => g.status === 'failed')
}

/**
 * Whether tab readiness refuses only because the Tab's state is old: it
 * refuses now, the last whole read of the Tab is not in the future, and
 * that read would be ready on its own terms (this epoch and Tab, not
 * paused, both keys listed, the same token), had it just been stored.
 */
export function lateStateOnly(
  env: Record<string, string | undefined>,
  config: Doc<'chainConfig'> | null,
  now: number
): boolean {
  const readAt = config?.tabStateReadAt
  if (!config || readAt === undefined || !(readAt <= now)) return false
  if (evaluateTabReadiness(env, config, now).ready) return false
  return evaluateTabReadiness(env, { ...config, refreshedAt: readAt }, readAt)
    .ready
}

async function acceptRow(
  ctx: MutationCtx,
  row: HoldRow,
  now: number
): Promise<AcceptAnswer> {
  // Off: no hold is live, and nothing is prepared or countersigned for one.
  if (
    !firstTipHoldsEnabled() &&
    (row.status === 'unsigned' || row.status === 'held')
  ) {
    return failRow(ctx, row, 'HOLD_OFF', now)
  }
  if (row.status === 'failed') {
    return { status: 'failed', failure: row.failure ?? 'HOLD_FAILED' }
  }
  if (row.status === 'accepted') {
    const status = await holdReceiptState(ctx, row)
    if (!status) return { status: 'waiting', why: 'error' }
    if (status === 'failed')
      return { status: 'failed', failure: 'TAB_NOT_ACCEPTED' }
    // The same submit again: `submitTabTip` answers the same acceptance.
    const accepted = await submitTabTip(ctx, {
      sessionId: row.sessionId,
      userId: row.userId,
      prepareId: row.tipRowId!,
      receipt: heldReceipt(row),
      signature: row.signature!,
      now,
    })
    return { status: 'accepted', accepted }
  }
  if (!(await originLive(ctx, row)))
    return failRow(ctx, row, 'SIGN_IN_AGAIN', now)
  if (now > row.expiresAt) return failRow(ctx, row, 'HOLD_EXPIRED', now)
  if (row.status === 'unsigned') return { status: 'waiting', why: 'unsigned' }
  const chain = requireTabChain()
  if (
    await notFirstTip(ctx, {
      userId: row.userId,
      reader: row.reader,
      devicePublicKey: row.devicePublicKey,
      tabContractId: chain.tabContractId,
      chainEpoch: chain.chainEpoch,
    })
  ) {
    return failRow(ctx, row, 'HOLD_NOT_FIRST', now)
  }
  // Nothing is countersigned before the gift is confirmed and indexed and
  // the account's deploy is recorded.
  if (!(await giftLanded(ctx, row))) return { status: 'waiting', why: 'gift' }
  // A Tab state refresh that is late, with the last state read whole saying
  // not paused, may pass within the hold's life: wait. A pause, or any
  // other readiness refusal, fails the hold through the prepare.
  if (lateStateOnly(process.env, await cachedChainConfig(ctx), now)) {
    return { status: 'waiting', why: 'state' }
  }

  // The acceptance every tab tip has: the same prepare, at the price and
  // with the reference the reader signed, then the same submit. Any refusal
  // throws and writes nothing (`acceptHold` records it).
  const prepared = await prepareTabTip(ctx, {
    sessionId: row.sessionId,
    userId: row.userId,
    requestId: row.requestId,
    articleId: row.articleId,
    keyId: HELD_KEY_ID,
    amountCents: row.amountCents,
    ...(row.highlight ? { highlight: row.highlight } : {}),
    held: {
      holdId: row._id,
      clientRef: row.clientRef,
      priceUsd: row.priceUsd,
      source: row.priceSource,
      fetchedAt: row.priceFetchedAt,
    },
    now,
  })
  const accepted = await submitTabTip(ctx, {
    sessionId: row.sessionId,
    userId: row.userId,
    prepareId: prepared.prepareId,
    receipt: heldReceipt(row),
    signature: row.signature!,
    now,
  })
  await ctx.db.patch(row._id, {
    status: 'accepted',
    tipRowId: prepared.prepareId,
    receiptId: accepted.receiptId,
    acceptedAt: now,
    updatedAt: now,
  })
  if (!accepted.alreadyAccepted) await requestSettlement(ctx, now)
  noteStage('tip_accepted')
  return { status: 'accepted', accepted }
}

/**
 * Accepts a held first tip once its gift is sent and indexed (internal).
 * Waits (`waiting`) before that; fails an expired hold, and while the
 * switch is off fails a live one (`HOLD_OFF`). A refusal by the prepare or
 * the submit throws and writes nothing: `acceptHold` records it.
 */
export const accept = internalMutation({
  args: { holdId: v.id('firstTipHolds') },
  handler: async (ctx, args): Promise<AcceptAnswer> => {
    const row = await ctx.db.get(args.holdId)
    if (!row) return { status: 'none' }
    return acceptRow(ctx, row, Date.now())
  },
})

/** The user's newest hold, if any (internal). */
export const newestHold = internalQuery({
  args: { userId: v.id('users') },
  handler: async (ctx, args): Promise<Id<'firstTipHolds'> | null> => {
    const row = await ctx.db
      .query('firstTipHolds')
      .withIndex('by_user_created', (q) => q.eq('userId', args.userId))
      .order('desc')
      .first()
    return row?._id ?? null
  },
})

/** `acceptHold` for the user's newest hold, from the gift's own path. */
export const acceptFor = internalAction({
  args: { userId: v.id('users') },
  handler: async (ctx, args): Promise<AcceptAnswer> => acceptHold(ctx, args),
})

/**
 * Fails a hold that is not accepted yet (internal): a refusal at
 * acceptance, or a first gift refused for good. A failed hold is never
 * accepted. Answers from the row as it is then: a hold another run
 * accepted first stays accepted and is answered so.
 */
export const failHold = internalMutation({
  args: { holdId: v.id('firstTipHolds'), failure: v.string() },
  handler: async (ctx, args): Promise<AcceptAnswer> => {
    const now = Date.now()
    const row = await ctx.db.get(args.holdId)
    if (!row) return { status: 'none' }
    if (row.status === 'unsigned' || row.status === 'held') {
      return failRow(ctx, row, args.failure, now)
    }
    return acceptRow(ctx, row, now)
  },
})

/** The user's hold for a press (internal), if any, and its status. */
export const holdOf = internalQuery({
  args: { userId: v.id('users'), requestId: v.string() },
  handler: async (
    ctx,
    args
  ): Promise<
    ({ holdId: Id<'firstTipHolds'>; endIsUntold?: true } & HoldResult) | null
  > => {
    const row = await ctx.db
      .query('firstTipHolds')
      .withIndex('by_request', (q) => q.eq('requestId', args.requestId))
      .first()
    if (!row || row.userId !== args.userId) return null
    const status =
      row.status === 'accepted' ? await holdReceiptState(ctx, row) : row.status
    if (!status) return null
    return {
      holdId: row._id,
      ...holdResult(row, status),
      // Its receipt may only be missing here: no end is told of it.
      ...((await whyUnknown(ctx, row.createdAt)) ? { endIsUntold: true } : {}),
    }
  },
})

/**
 * The user's newest hold that waits on the first gift for this device key
 * (internal): not accepted or failed yet. Null otherwise.
 */
export const holdForGift = internalQuery({
  args: { userId: v.id('users'), devicePublicKey: v.string() },
  handler: async (ctx, args): Promise<Id<'firstTipHolds'> | null> => {
    const recent = await ctx.db
      .query('firstTipHolds')
      .withIndex('by_user_created', (q) =>
        q.eq('userId', args.userId).gte('createdAt', Date.now() - HOLD_LIFE_MS)
      )
      .order('desc')
      .take(HOLDS_PER_DAY + 1)
    const device = args.devicePublicKey.toLowerCase()
    const row = recent.find(
      (h) =>
        (h.status === 'unsigned' || h.status === 'held') &&
        h.devicePublicKey === device
    )
    return row?._id ?? null
  },
})

/**
 * What asking again for a held hold's first gift needs (internal): the
 * user, the device key and the session the hold was made from. Null unless
 * the switch is on and the hold is held and live.
 */
export const giftAsk = internalQuery({
  args: { holdId: v.id('firstTipHolds') },
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.holdId)
    if (
      !firstTipHoldsEnabled() ||
      !row ||
      row.status !== 'held' ||
      !holdIsLive(row, Date.now()) ||
      !row.sessionId ||
      // Signed out since: nothing is asked under a session that ended.
      !(await originLive(ctx, row))
    ) {
      return null
    }
    return {
      userId: row.userId,
      devicePublicKey: row.devicePublicKey,
      sessionId: row.sessionId,
    }
  },
})

/**
 * Refusals at acceptance that may pass later in the hold's life: the
 * account or its key not indexed yet, or the index behind. Any other
 * refusal fails the hold.
 */
export const WAIT_CODES = new Set([
  'TAB_READER_UNVERIFIED',
  'TAB_NO_ACCOUNT',
  'TAB_KEY_UNKNOWN',
  'TAB_CHAIN_STATE_UNKNOWN',
  'TAB_RECONCILE_PENDING',
])

/** The code of a refusal, also as Convex passes it through an action. */
export function refusalCode(error: unknown): string | null {
  const data = (error as { data?: unknown } | null)?.data
  let parsed: unknown = data
  if (typeof data === 'string') {
    try {
      parsed = JSON.parse(data)
    } catch {
      return null
    }
  }
  const code = (parsed as { code?: unknown } | null)?.code
  return typeof code === 'string' ? code : null
}

/**
 * Runs `accept` for a hold, or for the user's newest hold, from an action,
 * and records a refusal: a code in `WAIT_CODES`, or an error with no code,
 * leaves the hold to its next try (its life bounds the wait); any other
 * code fails that same hold. The answer after a refusal is the row's.
 */
export async function acceptHold(
  ctx: ActionCtx,
  of: { holdId: Id<'firstTipHolds'> } | { userId: Id<'users'> }
): Promise<AcceptAnswer> {
  const holdId =
    'holdId' in of
      ? of.holdId
      : await ctx.runQuery(internal.firstTips.newestHold, of)
  if (!holdId) return { status: 'none' }
  try {
    return await ctx.runMutation(internal.firstTips.accept, { holdId })
  } catch (error) {
    const code = refusalCode(error)
    if (code === null || WAIT_CODES.has(code)) {
      return { status: 'waiting', why: code ?? 'error' }
    }
    return ctx.runMutation(internal.firstTips.failHold, {
      holdId,
      failure: code,
    })
  }
}

/** One hold's acceptance, scheduled by `check` (internal). */
export const acceptOne = internalAction({
  args: { holdId: v.id('firstTipHolds') },
  handler: async (ctx, args): Promise<AcceptAnswer> => acceptHold(ctx, args),
})

/**
 * One check of one hold (internal, scheduled by `hold` and `sign`). A hold
 * past its life, or whose account cannot open, fails, and the chain ends.
 * A held hold whose gift is sent and indexed and whose account is recorded
 * is asked for acceptance (`acceptOne`); one whose gift the node did not
 * queue has it asked again (`practice.askGiftAgain`), at most
 * `HOLD_GIFT_ASKS` times. While a held hold lives, the next check is scheduled
 * `CHECK_STEP_MS` later; the first one after its life ends the chain. With
 * the run `hold` set at the end of its life, one hold makes at most
 * `HOLD_LIFE_MS / CHECK_STEP_MS + 2` checks. An unsigned hold is checked
 * only at the end of its life. While the switch is off, a check fails the
 * hold (`HOLD_OFF`) and ends the chain.
 */
export const check = internalMutation({
  args: { holdId: v.id('firstTipHolds') },
  handler: async (ctx, args): Promise<'ended' | 'next'> => {
    const now = Date.now()
    const row = await ctx.db.get(args.holdId)
    if (!row || (row.status !== 'unsigned' && row.status !== 'held')) {
      return 'ended'
    }
    if (!firstTipHoldsEnabled()) {
      await failRow(ctx, row, 'HOLD_OFF', now)
      return 'ended'
    }
    if (now > row.expiresAt) {
      await failRow(ctx, row, 'HOLD_EXPIRED', now)
      return 'ended'
    }
    // The account cannot open at its address: no gift can back the hold.
    const closed = await accountWillNotOpen(ctx, row)
    if (closed) {
      await failRow(ctx, row, closed, now)
      return 'ended'
    }
    if (await giftLanded(ctx, row)) {
      await ctx.scheduler.runAfter(0, internal.firstTips.acceptOne, {
        holdId: row._id,
      })
    } else if (
      row.status === 'held' &&
      row.sessionId &&
      (row.giftAsks ?? 0) < HOLD_GIFT_ASKS &&
      // Signed out since: no gift is asked for a session that ended.
      (await originLive(ctx, row)) &&
      (await giftNotQueued(ctx, row))
    ) {
      // Asked again by Quilltip, as an open page asks: under the hold's own
      // session, a bounded number of times.
      await ctx.db.patch(row._id, {
        giftAsks: (row.giftAsks ?? 0) + 1,
        updatedAt: now,
      })
      await ctx.scheduler.runAfter(0, internal.practice.askGiftAgain, {
        holdId: row._id,
      })
    }
    await ctx.scheduler.runAfter(CHECK_STEP_MS, internal.firstTips.check, {
      holdId: row._id,
    })
    return 'next'
  },
})

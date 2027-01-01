/**
 * Tip from wallet: a reader tips a writer from an article with one wallet
 * approval, with or without a Quilltip account (Stellar testnet).
 *
 * The same direct payment path as `convex/tipsV2.ts` (`prepareTips`, the
 * submission rows, the verifier and the indexer), with a different payer:
 * the wallet that signs, known only by its address.
 *
 * Flow for the browser:
 * 1. `terms` says whether the article takes a wallet tip, before any press.
 * 2. `prepare` with a new `requestId`, the paying address and the observer
 *    key that only this browser holds (the server keeps its SHA-256). The
 *    server binds
 *    network, epoch, Core, the registered payee, the token, the quoted base
 *    units, the article, the canonical line, the expiry (`maxTime`) and one
 *    `client_ref` before anything is signed.
 * 3. The wallet signs that one `Core.tip`. After `sendTransaction` returns
 *    `PENDING` or `DUPLICATE`: `recordSubmitted`. When the wallet refused or
 *    nothing was sent: `recordSendFailed`.
 * 4. Watch `receipt` with the observer key. Only the verifier or the indexer
 *    confirms (one successful transaction, its one exact `Tipped` event), and
 *    the confirming mutation projects the tip once into the counts and the
 *    writer's earnings as already paid. A wallet tip never touches a balance.
 *
 * 5. A recorded hash gets one RPC check. Every other outcome comes from the
 *    sweep (convex/walletTipSweep.ts), one job a minute for all wallet
 *    tips: it reads Core's events, so a paid tip is found by its
 *    `client_ref` without the page and without the indexer, an unsent one
 *    ends once the network's ledgers pass its `maxTime`, and ended unsent
 *    tips are deleted.
 *
 * `terms` and `prepare` refuse with `WALLET_TIPS_OFF` unless
 * `WALLET_TIPS_ENABLED=true`. `recordSubmitted`, `recordSendFailed`,
 * `receipt` and the sweep are not gated, so a tip started before a
 * switch-off still resolves. Errors are `ConvexError` data `{ code,
 * message }` with codes from `TIP_V2_ERROR_CODES`.
 *
 * Limits: prepare is limited per browser (observer key) and record per
 * tip. No limit is keyed on a paying address, which no call here proves,
 * and none is shared by every caller, so one caller cannot use up another's
 * budget.
 */
import { getAuthUserId } from './lib/liveSession'
import { ConvexError, v } from 'convex/values'
import type { Doc, Id } from './_generated/dataModel'
import {
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from './_generated/server'
import { creditOf } from './lib/articleCredit'
import { CREDITED_PAYEE } from './lib/creditedPayee'
import { consumeFixedWindow } from './lib/fixedWindowLimit'
import { presentationName } from './lib/profileCopies'
import { applyFailure, loadTipRows } from './lib/chain/submissionStore'
import {
  cachedCoreConfig,
  feeAndNet,
  freshPrice,
  minimumCents,
  prepareTips,
  requireCoreOpen,
  requireTipChain,
  requireTippableArticle,
  tipError,
  tipStatusFor,
  walletTipsEnabled,
  type PreparedTip,
  type TipUiState,
  type TipV2ErrorCode,
  type TipV2ErrorData,
} from './lib/chain/tipPrepare'
import { recordSubmittedHash } from './chain/submissions'

/** The one amount the article offers from a wallet, in US cents. */
export const WALLET_TIP_CENTS = 100
/** Record calls per wallet tip per window. A repeated hash is free. */
export const WALLET_RECORD_LIMIT = 10
export const RECORD_WINDOW_MS = 60_000
/** Rate-limit keys of this module: the sweep deletes them once spent. */
export const WALLET_LIMIT_PREFIX = 'walletTips:'
const OBSERVER_KEY = /^[0-9a-f]{64}$/

const highlightValidator = v.object({
  text: v.string(),
  startOffset: v.number(),
  endOffset: v.number(),
  startContainerPath: v.optional(v.string()),
  endContainerPath: v.optional(v.string()),
})

function requireOn(): void {
  if (!walletTipsEnabled()) {
    tipError('WALLET_TIPS_OFF', 'Tips from a wallet are not on here.')
  }
}

/** SHA-256 of the observer key's text, lowercase hex. */
export async function observerKeyHash(key: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(key)
  )
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, '0')
  ).join('')
}

/**
 * The wallet tip the observer key opens, or null. The key is the only
 * credential: no account, cookie or address reads a wallet tip.
 */
async function observedSubmission(
  ctx: QueryCtx,
  submissionId: Id<'chainSubmissions'>,
  observerKey: string
): Promise<Doc<'chainSubmissions'> | null> {
  if (!OBSERVER_KEY.test(observerKey)) return null
  const submission = await ctx.db.get(submissionId)
  if (
    !submission ||
    submission.payerKind !== 'wallet' ||
    !submission.observerKeyHash ||
    (submission.kind !== 'tip' && submission.kind !== 'tip_batch')
  ) {
    return null
  }
  return (await observerKeyHash(observerKey)) === submission.observerKeyHash
    ? submission
    : null
}

async function requireObserved(
  ctx: MutationCtx,
  submissionId: Id<'chainSubmissions'>,
  observerKey: string
): Promise<Doc<'chainSubmissions'>> {
  const submission = await observedSubmission(ctx, submissionId, observerKey)
  if (!submission) tipError('NOT_FOUND', 'Tip not found.')
  return submission
}

/** One more record call on this tip; only its key holder can make it. */
async function consumeRecord(
  ctx: MutationCtx,
  submissionId: Id<'chainSubmissions'>
): Promise<void> {
  const limit = await consumeFixedWindow(
    ctx,
    `${WALLET_LIMIT_PREFIX}record:${submissionId}`,
    WALLET_RECORD_LIMIT,
    RECORD_WINDOW_MS,
    Date.now()
  )
  if (!limit.ok) {
    tipError('RATE_LIMITED', 'Too many requests. Wait a moment.', {
      retryAfterMs: limit.retryAfterMs,
    })
  }
}

export type WalletTipTerms = {
  /** The switch is on and every article-level check passes now. */
  eligible: boolean
  reason: TipV2ErrorCode | null
  network: 'TESTNET'
  amountCents: number
  minTipCents: number | null
  /** The registered payee: the writer's verified payout address. */
  payee: string | null
  coreContractId: string | null
  tokenContractId: string | null
}

/**
 * Whether this article takes a wallet tip now, for anyone: the switch, the
 * chain configuration, a registered article whose payee is the writer's
 * verified payout address, Core not paused and a fresh price. It does not
 * depend on the balance contract. Prepare still decides each tip.
 */
export const terms = query({
  args: { articleId: v.id('articles') },
  handler: async (ctx, args): Promise<WalletTipTerms> => {
    const out: WalletTipTerms = {
      eligible: false,
      reason: null,
      network: 'TESTNET',
      amountCents: WALLET_TIP_CENTS,
      minTipCents: null,
      payee: null,
      coreContractId: null,
      tokenContractId: null,
    }
    try {
      requireOn()
      const chain = requireTipChain()
      out.coreContractId = chain.coreContractId
      out.tokenContractId = chain.tokenContractId
      const target = await requireTippableArticle(ctx, args.articleId, chain)
      out.payee = target.chainArticle.authorAddress
      const minTip = await requireCoreOpen(ctx, chain)
      const price = await freshPrice(ctx, Date.now())
      if (!price) {
        tipError('PRICE_UNAVAILABLE', 'The XLM price is not available.')
      }
      out.minTipCents = minimumCents(minTip, price.priceUsd)
      if (out.minTipCents > WALLET_TIP_CENTS) {
        tipError('BELOW_MINIMUM', 'The smallest tip is above $1.')
      }
      // The cached config must match the contracts the browser builds for.
      if (!(await cachedCoreConfig(ctx, chain))) {
        tipError('CHAIN_CONFIG_MISSING', 'Tipping is not configured.')
      }
      out.eligible = true
    } catch (error) {
      if (!(error instanceof ConvexError)) throw error
      out.reason =
        ((error.data as Partial<TipV2ErrorData>).code as TipV2ErrorCode) ?? null
    }
    return out
  },
})

export type PreparedWalletTip = PreparedTip & {
  /** The registered content version this tip is bound to. */
  boundContentVersion: number | null
  /**
   * The server's time (ms) when it answered: the browser measures `maxTime`
   * against this clock, not its own.
   */
  serverNow: number
}

/**
 * Builds and binds one wallet tip (the article, or one line of it) before
 * the wallet signs. No account needed; a signed-in reader's tip is also
 * theirs. A repeated `requestId` with the same payer, observer and request
 * returns the stored tip.
 */
export const prepare = mutation({
  args: {
    requestId: v.string(),
    articleId: v.id('articles'),
    amountCents: v.number(),
    highlight: v.optional(v.union(highlightValidator, v.null())),
    payerAddress: v.string(),
    observerKey: v.string(),
  },
  handler: async (ctx, args): Promise<PreparedWalletTip> => {
    requireOn()
    if (!OBSERVER_KEY.test(args.observerKey)) {
      tipError('INVALID_PREPARE', 'observerKey must be 64 hex digits.')
    }
    // The one amount offered: a caller cannot bind another.
    if (args.amountCents !== WALLET_TIP_CENTS) {
      tipError('INVALID_PREPARE', 'A wallet tip is $1.')
    }
    const userId = await getAuthUserId(ctx)
    const prepared = await prepareTips(ctx, {
      userId,
      wallet: {
        address: args.payerAddress.trim(),
        observerKeyHash: await observerKeyHash(args.observerKey),
      },
      requestId: args.requestId,
      mode: args.highlight ? 'highlight' : 'direct',
      items: [
        {
          articleId: args.articleId,
          amountCents: args.amountCents,
          highlight: args.highlight ?? null,
        },
      ],
      now: Date.now(),
    })
    const submission = await ctx.db.get(prepared.submissionId)
    return {
      ...prepared,
      boundContentVersion: submission?.boundContentVersion ?? null,
      serverNow: Date.now(),
    }
  },
})

/**
 * Step 3: `sendTransaction` returned `PENDING` or `DUPLICATE`. Stores the
 * hash once and schedules verification; the same hash again is a no-op.
 */
export const recordSubmitted = mutation({
  args: {
    submissionId: v.id('chainSubmissions'),
    observerKey: v.string(),
    txHash: v.string(),
  },
  handler: async (ctx, args) => {
    // Not gated by the switch: a tip already signed must still be recorded.
    const submission = await requireObserved(
      ctx,
      args.submissionId,
      args.observerKey
    )
    // The same hash again changes nothing and costs nothing.
    if (
      submission.txHash &&
      submission.txHash === args.txHash.trim().toLowerCase()
    ) {
      return recordSubmittedHash(ctx, args.submissionId, args.txHash)
    }
    await consumeRecord(ctx, args.submissionId)
    return recordSubmittedHash(ctx, args.submissionId, args.txHash)
  },
})

/**
 * Step 3: the wallet refused, or nothing was sent. Only a prepared tip with
 * no hash can fail this way, so a tip that may have landed never does.
 */
export const recordSendFailed = mutation({
  args: {
    submissionId: v.id('chainSubmissions'),
    observerKey: v.string(),
    reason: v.union(
      v.literal('wallet_rejected'),
      v.literal('simulation_failed'),
      v.literal('send_error')
    ),
  },
  handler: async (ctx, args): Promise<{ status: 'FAILED' }> => {
    const submission = await requireObserved(
      ctx,
      args.submissionId,
      args.observerKey
    )
    await consumeRecord(ctx, args.submissionId)
    if (submission.txHash) {
      tipError('INVALID_STATE', 'This tip was sent; it is being checked.')
    }
    const result = await applyFailure(ctx, {
      submissionId: args.submissionId,
      from: 'PREPARED',
      reason: args.reason,
      now: Date.now(),
    })
    if (result === 'skipped') {
      tipError('INVALID_STATE', 'Only a prepared, unsent tip can be dropped.')
    }
    return { status: 'FAILED' }
  },
})

export type WalletTipReceipt = {
  submissionId: Id<'chainSubmissions'>
  network: 'TESTNET'
  status: Doc<'chainSubmissions'>['status']
  /** `confirmed` is the only state that may say Sent. */
  uiState: TipUiState
  canRetry: boolean
  needsReview: boolean
  failureReason: string | null
  txHash: string | null
  maxTime: number
  payerAddress: string
  amountCents: number
  article: { id: Id<'articles'>; title: string; slug: string }
  /** Who is paid: Quilltip for a text it put up itself. */
  writerName: string
  /** The tipped line's text, or null for the article. */
  line: string | null
  /** The bound quote, in base units of the token. */
  quote: { gross: string; fee: string; net: string }
  /** The verified on-chain amounts, once confirmed. */
  paid: { gross: string; fee: string; net: string } | null
}

/**
 * The receipt of one wallet tip, for the browser that started it: null
 * without its observer key. It names the article, the line, the amounts
 * and the outcome, and nothing of any account.
 */
export const receipt = query({
  args: {
    submissionId: v.id('chainSubmissions'),
    observerKey: v.string(),
  },
  handler: async (ctx, args): Promise<WalletTipReceipt | null> => {
    const submission = await observedSubmission(
      ctx,
      args.submissionId,
      args.observerKey
    )
    if (!submission) return null
    const [first] = await loadTipRows(ctx, submission)
    if (!first) return null
    const row = first.row
    const status = await tipStatusFor(ctx, submission)
    const item = status.items[0]
    const gross = BigInt(row.grossBaseUnits ?? '0')
    // Core's rule: 2.5% to the platform, floored; the writer gets the rest.
    const { fee, net } = feeAndNet(gross)
    // The account's own name: the copy on the tip can be an earlier one.
    const writer = await ctx.db.get(row.authorId)
    return {
      submissionId: submission._id,
      network: 'TESTNET',
      status: submission.status,
      uiState: status.uiState,
      canRetry: status.canRetry,
      needsReview: status.needsReview,
      failureReason: row.failureReason ?? null,
      txHash: submission.txHash ?? null,
      maxTime: submission.maxTime,
      payerAddress: submission.payerAddress ?? '',
      amountCents: row.amountCents,
      article: {
        id: row.articleId,
        title: row.articleTitle,
        slug: row.articleSlug,
      },
      writerName: (await creditOf(ctx, row.articleId))
        ? CREDITED_PAYEE
        : (presentationName(writer?.name || writer?.username) ?? ''),
      line:
        first.table === 'highlightTips'
          ? (row as Doc<'highlightTips'>).highlightText
          : null,
      quote: {
        gross: gross.toString(),
        fee: fee.toString(),
        net: net.toString(),
      },
      paid:
        status.uiState === 'confirmed' &&
        item?.chain?.feeBaseUnits &&
        item.chain.netBaseUnits
          ? {
              gross: item.chain.grossBaseUnits,
              fee: item.chain.feeBaseUnits,
              net: item.chain.netBaseUnits,
            }
          : null,
    }
  },
})

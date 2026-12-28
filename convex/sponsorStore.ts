/**
 * The fee sponsor's records (`convex/sponsor.ts` calls these): who asked,
 * what was prepared, and the limits. Internal, except two public queries:
 * `passkeyTipAvailable`, a single boolean for the newcomer sheet, and
 * `passkeyWriterAvailability`, two booleans for a passkey writer's tips block.
 *
 * Every sponsored balance call and article registration is bound to the user
 * who asked and to that user's own verified passkey account; an account
 * deploy is recorded the same way with no user. A registration also holds
 * the article's `chainSubmissions` row, which receives the hash before the
 * send and is confirmed by the indexer like any registration. A request moves through
 * reserved → prepared → submitting → pending (signed, hash stored BEFORE the
 * send) → sent, or to failed. So a request is submitted at most once, and a
 * transaction that may have reached the network is never recorded as failed
 * without the network's answer.
 *
 * The daily fee budget counts what was paid AND what is committed. An open
 * request (prepared and not expired, submitting or pending) commits the most
 * its envelope may cost: its cap plus the inclusion fee, then the signed
 * envelope's fee. A request is refused when that commitment would pass the
 * budget, so concurrent requests cannot overshoot it.
 */
import { ConvexError, v } from 'convex/values'
import {
  sweep,
  claimDue,
  checkWindow,
  finishCheck,
} from './lib/sponsor/fundingWorker'
import {
  applyReview,
  listReviews,
  previewReview,
  readReview,
} from './lib/sponsor/fundingReview'
import {
  claimKey,
  fundingEvidence,
  listArgs,
  listPage,
  reviewArgs,
  reviewInput,
  reviewPlan,
} from './lib/sponsor/fundingCheckArgs'
import { requireProtectedKey } from './lib/chain/keyProtection'
import { assertBackupSponsorCallAllowed } from './lib/passkey/backupCut'
import { storedSponsoredKey } from './lib/sponsor/run'
import { StrKey } from '@stellar/stellar-sdk'
import {
  internalMutation,
  internalQuery,
  query,
  type MutationCtx,
  type QueryCtx,
} from './_generated/server'
import { getAuthUserId, liveIdentity, originLive } from './lib/liveSession'
import { internal } from './_generated/api'
import type { Doc, Id } from './_generated/dataModel'
import { opsUserIds } from './chain/indexer'
import { isRegistrationOpen } from './passkeys'
import {
  chainArticleFor,
  currentAnchor,
  passkeyAuthorContext,
  recordRegistration,
} from './chain/articles'
import { markSubmitted } from './chain/submissions'
import { readChainEnv } from './lib/chain/env'
import { savedTipsEnabled } from './lib/chain/savedTip'
import { nextFeeWait, noteFeeRefused } from './lib/feeWait'
import { writeDetail } from './lib/sponsor/clientError'
import { applyFailure } from './lib/chain/submissionStore'
import { consumeFixedWindow } from './lib/fixedWindowLimit'
import { verifiedStellarAddress } from './lib/walletVerification'
import {
  fundingMode,
  OPEN_REGISTRATIONS_PER_USER,
  PER_USER_PER_DAY,
  PER_USER_PER_HOUR,
  READINESS_LEASE_MS,
  READINESS_TTL_MS,
  REGISTRATIONS_PER_DAY,
  REGISTRATIONS_PER_HOUR,
  REPREPARES_PER_DAY,
  REPREPARES_PER_HOUR,
  REQUEST_TTL_MS,
  SPONSORED_CALLS,
  sponsorEnabled,
  sponsorSendingStopped,
} from './lib/sponsor/policy'
import { SUBMIT_TIME_BOUND_S } from './lib/sponsor/run'

const HOUR_MS = 60 * 60_000
const DAY_MS = 24 * HOUR_MS

function sponsorError(code: string, message: string): never {
  throw new ConvexError({ code, message })
}

/** The UTC day a timestamp falls in, as `YYYY-MM-DD`. */
export function utcDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10)
}

/** Fees paid today, as booked when each request finished. */
export async function daySpent(ctx: QueryCtx, day: string) {
  const row = await ctx.db
    .query('sponsorDays')
    .withIndex('by_day', (q) => q.eq('day', day))
    .unique()
  return { row, spent: row ? BigInt(row.spentStroops) : BigInt(0) }
}

export async function addDaySpent(ctx: MutationCtx, day: string, fee: bigint) {
  if (fee <= BigInt(0)) return
  const { row, spent } = await daySpent(ctx, day)
  const next = (spent + fee).toString()
  if (row) await ctx.db.patch(row._id, { spentStroops: next })
  else await ctx.db.insert('sponsorDays', { day, spentStroops: next })
}

// Limit only the admission of reviewed adds. Reserve the slot in the same
// transaction that reads this range, before releasing any review. Every
// transition capable of extending the slot checks the original expiry.
export const FUNDING_SLOTS = 256

export function activeFunding(ctx: QueryCtx, now: number) {
  return ctx.db
    .query('sponsoredCalls')
    .withIndex('by_funding_commit', (q) => q.gt('fundingCommitUntil', now))
}

export function committedFee(row: Doc<'sponsoredCalls'>, now: number) {
  if (
    row.status === 'pending' ||
    (row.status === 'submitting' && (!row.funding || now < row.expiresAt)) ||
    (row.status === 'prepared' && now < row.expiresAt)
  )
    return BigInt(row.feeStroops)
  return BigInt(0)
}

export function carriedFee(
  row: Doc<'sponsoredCalls'>,
  day: string,
  now: number
) {
  return row.day < day && row.funding && row.funding.feeState !== 'unprovable'
    ? committedFee(row, now)
    : BigInt(0)
}

/** Today's commitments include an unprovable envelope's maximum on its
 * original day only. A still open fee carries even on a credited add. */
export async function dayCommitted(ctx: QueryCtx, day: string) {
  const now = Date.now()
  let sum = BigInt(0)
  for (const status of ['prepared', 'submitting', 'pending'] as const) {
    const rows = await ctx.db
      .query('sponsoredCalls')
      .withIndex('by_day_status', (q) => q.eq('day', day).eq('status', status))
      .collect()
    for (const r of rows) sum += committedFee(r, now)
  }
  // Admission bounds this range. Count every fee even if a historical
  // import exceeds that bound. Other services have no funding slot gate.
  for await (const row of activeFunding(ctx, now))
    sum += carriedFee(row, day, now)
  return sum
}

export async function checkCommit(
  ctx: MutationCtx,
  day: string,
  commit: bigint,
  budget: bigint
) {
  const { spent } = await daySpent(ctx, day)
  const committed = await dayCommitted(ctx, day)
  if (spent + committed + commit > budget) {
    sponsorError(
      'SPONSOR_BUDGET_REACHED',
      "Today's sponsored fees are used up."
    )
  }
}

/** Refuses the first window that is full; a throw rolls all of them back. */
async function consumeLimits(
  ctx: MutationCtx,
  now: number,
  windows: ReadonlyArray<readonly [string, number, number]>
): Promise<void> {
  for (const [key, limit, windowMs] of windows) {
    const r = await consumeFixedWindow(ctx, key, limit, windowMs, now)
    if (!r.ok) {
      sponsorError(
        'SPONSOR_RATE_LIMITED',
        `Too many sponsored calls. Try again in ${Math.ceil(r.retryAfterMs / 60_000)} min.`
      )
    }
  }
}

async function checkBudgetOpen(
  ctx: MutationCtx,
  day: string,
  budget: bigint
): Promise<void> {
  const { spent } = await daySpent(ctx, day)
  if (spent + (await dayCommitted(ctx, day)) >= budget) {
    sponsorError(
      'SPONSOR_BUDGET_REACHED',
      "Today's sponsored fees are used up."
    )
  }
}

export async function consumeBalanceLimits(
  ctx: MutationCtx,
  userId: Id<'users'>,
  now: number
) {
  await consumeLimits(ctx, now, [
    [`sponsor:hour:${userId}`, PER_USER_PER_HOUR, HOUR_MS],
    [`sponsor:day:${userId}`, PER_USER_PER_DAY, DAY_MS],
  ])
}

export function randomRequestId(): string {
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

const keyValidator = v.union(
  v.null(),
  v.object({
    publicKey: v.string(),
    validUntil: v.number(),
    spendLimit: v.string(),
    extractable: v.boolean(),
  })
)
const callValidator = v.union(
  v.literal('open_session'),
  v.literal('deposit'),
  v.literal('register_key'),
  v.literal('revoke_key')
)

// Keep the original route only for readers who have never used checked
// funding. A rollback must never turn a retry into an unchecked deposit.
async function requireOriginalRoute(
  ctx: QueryCtx,
  reader: string,
  amount: string
) {
  if (amount === '0') return
  if (
    fundingMode() !== 'legacy' ||
    (await ctx.db
      .query('sponsoredCalls')
      .withIndex('by_reader_funding_open', (q) =>
        q.eq('reader', reader).gte('fundingOpen', false)
      )
      .first())
  )
    sponsorError('SPONSOR_UNAVAILABLE', 'This funding route is unavailable.')
}

/**
 * Checks the caller and the limits, then records the request. The reader is
 * always the caller's own verified contract address: a wallet (G) reader
 * pays its own fees and is refused here.
 */
export const reserve = internalMutation({
  args: {
    userId: v.id('users'),
    call: callValidator,
    amount: v.string(),
    key: keyValidator,
    keyId: v.union(v.null(), v.number()),
    passphrase: v.string(),
    dailyBudgetStroops: v.string(),
    now: v.number(),
  },
  handler: async (ctx, args) => {
    const origin = await liveIdentity(ctx)
    if (!origin || origin.userId !== args.userId)
      throw new Error('Not authenticated')
    await assertBackupSponsorCallAllowed(ctx, args.userId, args.call)
    if (args.key) requireProtectedKey(args.key.extractable)
    const registersKey =
      args.call === 'open_session' || args.call === 'register_key'
    if (registersKey !== (args.key !== null)) {
      sponsorError('SPONSOR_INVALID', 'The device key does not fit this call.')
    }
    const user = await ctx.db.get(args.userId)
    const reader = verifiedStellarAddress(user, args.passphrase)
    if (!reader || !StrKey.isValidContract(reader)) {
      sponsorError(
        'SPONSOR_READER_NOT_PASSKEY',
        'Only a verified passkey account is sponsored.'
      )
    }
    await requireOriginalRoute(ctx, reader, args.amount)
    const day = utcDay(args.now)
    await checkBudgetOpen(ctx, day, BigInt(args.dailyBudgetStroops))
    await consumeBalanceLimits(ctx, args.userId, args.now)
    const requestId = randomRequestId()
    const callId = await ctx.db.insert('sponsoredCalls', {
      requestId,
      userId: args.userId,
      reader,
      call: args.call,
      amount: args.amount,
      key: storedSponsoredKey(args.key),
      keyId: args.keyId,
      status: 'reserved',
      entries: [],
      maxExpiration: 0,
      feeStroops: '0',
      day,
      // Expiry is compared with the mutation's own clock, so it is set by it.
      expiresAt: Date.now() + REQUEST_TTL_MS,
      createdAt: args.now,
      updatedAt: args.now,
    })
    await ctx.db.insert('sponsoredCallOrigins', {
      callId,
      sessionId: origin.sessionId,
    })
    return { requestId, reader }
  },
})

/** Request statuses no submit has claimed: nothing was signed by the sponsor. */
const UNCLAIMED = new Set(['reserved', 'prepared'])
/** Request statuses whose transaction may land. */
const IN_FLIGHT = new Set(['submitting', 'pending'])

/**
 * An article's registration for the caller's own deployed passkey account,
 * paid by the sponsor (`sponsor.prepareArticleRegistration`). In one
 * mutation:
 * 1. the caller is a passkey writer with a deployed account and owns the
 *    published article (`passkeyAuthorContext`);
 * 2. registered already: `alreadyOn` for this address, nothing counted;
 *    for another address `REGISTERED_ELSEWHERE`;
 * 3. a request for the article that a submit claimed, or any submission for
 *    it that can still land: `REGISTRATION_PENDING`. The caller's own
 *    unclaimed requests for it are closed (nothing was sent);
 * 4. the page's version, hash and Arweave id against the server's anchor:
 *    `ARTICLE_CHANGED` on any difference. The call is built from the
 *    server's anchor only;
 * 5. the day's budget and the writer's limits (a first prepare counts as a
 *    registration and a sponsored call; one that replaced an unclaimed
 *    request counts as a re-prepare);
 * 6. the article's records and the sponsor's request.
 */
export const reserveRegistration = internalMutation({
  args: {
    userId: v.id('users'),
    articleId: v.id('articles'),
    contentVersion: v.number(),
    contentHash: v.string(),
    arweaveId: v.union(v.string(), v.null()),
    dailyBudgetStroops: v.string(),
    now: v.number(),
  },
  handler: async (
    ctx,
    args
  ): Promise<
    | { alreadyOn: true }
    | {
        alreadyOn: false
        requestId: string
        reader: string
        coreContractId: string
        articleRef: string
        contentHash: string
        arweaveId: string | null
      }
  > => {
    const origin = await liveIdentity(ctx)
    if (!origin || origin.userId !== args.userId)
      throw new Error('Not authenticated')
    const c = await passkeyAuthorContext(ctx, args.userId, args.articleId)
    const reader = c.verifiedAddress
    const row = await chainArticleFor(ctx, c.article._id, c.chain.chainEpoch)
    if (row?.status === 'REGISTERED') {
      if (row.authorAddress === reader) return { alreadyOn: true }
      sponsorError(
        'REGISTERED_ELSEWHERE',
        'This article is registered to another address.'
      )
    }

    // The mutation's own clock decides what is expired, never a caller's.
    const clock = Date.now()
    const earlier = await ctx.db
      .query('sponsoredCalls')
      .withIndex('by_article', (q) => q.eq('articleId', c.article._id))
      .order('desc')
      .take(50)
    if (earlier.some((r) => IN_FLIGHT.has(r.status))) {
      sponsorError(
        'REGISTRATION_PENDING',
        'A registration for this article is still in progress.'
      )
    }
    // At most OPEN_REGISTRATIONS_PER_USER open requests across the writer's
    // articles, checked before any row is written. This article's own
    // unclaimed request does not count: the prepare below replaces it.
    const mine = await ctx.db
      .query('sponsoredCalls')
      .withIndex('by_user_created', (q) =>
        q.eq('userId', args.userId).gte('createdAt', clock - DAY_MS)
      )
      .collect()
    const open = mine.filter(
      (r) =>
        r.call === 'register_article' &&
        (IN_FLIGHT.has(r.status) ||
          (UNCLAIMED.has(r.status) &&
            clock < r.expiresAt &&
            r.articleId !== c.article._id))
    ).length
    if (open >= OPEN_REGISTRATIONS_PER_USER) {
      sponsorError(
        'SPONSOR_RATE_LIMITED',
        'Too many registrations waiting for a signature. Try again in 5 min.'
      )
    }
    let superseded = 0
    for (const r of earlier) {
      if (!UNCLAIMED.has(r.status)) continue
      await ctx.db.patch(r._id, {
        status: 'failed',
        error: 'SPONSOR_SUPERSEDED',
        feeStroops: '0',
        updatedAt: args.now,
      })
      if (r.article) {
        await applyFailure(ctx, {
          submissionId: r.article.chainSubmissionId,
          from: 'PREPARED',
          reason: 'sponsor_superseded',
          now: args.now,
        })
      }
      superseded++
    }
    if (row?.lastSubmissionId) {
      const last = await ctx.db.get(row.lastSubmissionId)
      if (
        last &&
        (last.status === 'SUBMITTED' ||
          (last.status === 'PREPARED' &&
            Math.floor(clock / 1000) <= last.maxTime))
      ) {
        sponsorError(
          'REGISTRATION_PENDING',
          'A registration for this article is still in progress.'
        )
      }
    }

    const anchor = await currentAnchor(c.article)
    if (
      args.contentVersion !== (c.article.contentVersion ?? 1) ||
      args.contentHash !== anchor.contentHash ||
      args.arweaveId !== anchor.arweaveId
    ) {
      sponsorError(
        'ARTICLE_CHANGED',
        'The article changed. Reload it and try again.'
      )
    }

    const day = utcDay(args.now)
    await checkBudgetOpen(ctx, day, BigInt(args.dailyBudgetStroops))
    await consumeLimits(
      ctx,
      args.now,
      superseded > 0
        ? [
            [
              `sponsor:reprepare:hour:${args.userId}`,
              REPREPARES_PER_HOUR,
              HOUR_MS,
            ],
            [
              `sponsor:reprepare:day:${args.userId}`,
              REPREPARES_PER_DAY,
              DAY_MS,
            ],
          ]
        : [
            [`sponsor:hour:${args.userId}`, PER_USER_PER_HOUR, HOUR_MS],
            [`sponsor:day:${args.userId}`, PER_USER_PER_DAY, DAY_MS],
            [
              `sponsor:register:hour:${args.userId}`,
              REGISTRATIONS_PER_HOUR,
              HOUR_MS,
            ],
            [
              `sponsor:register:day:${args.userId}`,
              REGISTRATIONS_PER_DAY,
              DAY_MS,
            ],
          ]
    )

    const requestId = randomRequestId()
    const expiresAt = clock + REQUEST_TTL_MS
    const submission = await recordRegistration(ctx, c, {
      row,
      requestId: `sp_${requestId}`,
      author: reader,
      splits: [],
      anchor,
      now: args.now,
      // The latest the sponsor's transaction can land: a claim before
      // `expiresAt`, then its own time bound.
      maxTime: Math.ceil(expiresAt / 1000) + SUBMIT_TIME_BOUND_S + 60,
    })
    const e = submission.expectedArticle!
    const callId = await ctx.db.insert('sponsoredCalls', {
      requestId,
      userId: args.userId,
      reader,
      call: 'register_article',
      amount: '0',
      key: null,
      keyId: null,
      articleId: c.article._id,
      article: {
        chainSubmissionId: submission._id,
        coreContractId: c.chain.coreContractId,
        articleRef: e.articleRef!,
        contentHash: anchor.contentHash,
        arweaveId: anchor.arweaveId,
      },
      status: 'reserved',
      entries: [],
      maxExpiration: 0,
      feeStroops: '0',
      day,
      expiresAt,
      createdAt: args.now,
      updatedAt: args.now,
    })
    await ctx.db.insert('sponsoredCallOrigins', {
      callId,
      sessionId: origin.sessionId,
    })
    return {
      alreadyOn: false,
      requestId,
      reader,
      coreContractId: c.chain.coreContractId,
      articleRef: e.articleRef!,
      contentHash: anchor.contentHash,
      arweaveId: anchor.arweaveId,
    }
  },
})

async function byRequest(
  ctx: MutationCtx,
  requestId: string
): Promise<Doc<'sponsoredCalls'>> {
  const row = await ctx.db
    .query('sponsoredCalls')
    .withIndex('by_request', (q) => q.eq('requestId', requestId))
    .unique()
  if (!row) sponsorError('SPONSOR_UNKNOWN_REQUEST', 'Unknown request.')
  return row
}

// Deployment is a server job. A reader's approval is specific to the
// session that requested it through the last commitment before send.
async function requireSponsorOrigin(
  ctx: MutationCtx,
  row: Doc<'sponsoredCalls'>
) {
  if (row.call !== 'deploy') {
    const [caller, origin] = await Promise.all([
      liveIdentity(ctx),
      ctx.db
        .query('sponsoredCallOrigins')
        .withIndex('by_call', (q) => q.eq('callId', row._id))
        .unique(),
    ])
    if (
      !caller ||
      !origin ||
      caller.userId !== row.userId ||
      caller.sessionId !== origin.sessionId ||
      !(await originLive(ctx, {
        userId: row.userId,
        sessionId: origin.sessionId,
      }))
    )
      throw new Error('Sign in again')
  }
}

/**
 * Stores the prepared entries and commits the most the call may cost
 * (`commitStroops`: its cap plus the inclusion fee) against the day.
 * Refused when that would pass the budget with everything already paid or
 * committed today.
 */
export const recordPrepared = internalMutation({
  args: {
    requestId: v.string(),
    entries: v.array(v.string()),
    maxExpiration: v.number(),
    commitStroops: v.string(),
    dailyBudgetStroops: v.string(),
    now: v.number(),
  },
  handler: async (ctx, args) => {
    const row = await byRequest(ctx, args.requestId)
    if (row.funding) {
      sponsorError(
        'SPONSOR_BAD_STATE',
        'The request is not awaiting preparation.'
      )
    }
    await requireSponsorOrigin(ctx, row)
    if (row.status !== 'reserved') {
      sponsorError(
        'SPONSOR_BAD_STATE',
        'The request is not awaiting preparation.'
      )
    }
    await requireOriginalRoute(ctx, row.reader, row.amount)
    await checkCommit(
      ctx,
      row.day,
      BigInt(args.commitStroops),
      BigInt(args.dailyBudgetStroops)
    )
    await ctx.db.patch(row._id, {
      status: 'prepared',
      entries: args.entries,
      maxExpiration: args.maxExpiration,
      feeStroops: args.commitStroops,
      updatedAt: args.now,
    })
  },
})

/**
 * Records an account deploy before anything is signed: the same budget
 * check and commitment as a balance call, in one mutation.
 */
export const reserveDeploy = internalMutation({
  args: {
    reader: v.string(),
    commitStroops: v.string(),
    dailyBudgetStroops: v.string(),
    now: v.number(),
  },
  handler: async (ctx, args) => {
    const day = utcDay(args.now)
    await checkCommit(
      ctx,
      day,
      BigInt(args.commitStroops),
      BigInt(args.dailyBudgetStroops)
    )
    const requestId = randomRequestId()
    await ctx.db.insert('sponsoredCalls', {
      requestId,
      reader: args.reader,
      call: 'deploy',
      amount: '0',
      key: null,
      keyId: null,
      status: 'submitting',
      entries: [],
      maxExpiration: 0,
      feeStroops: args.commitStroops,
      day,
      // Expiry is compared with the mutation's own clock, so it is set by it.
      expiresAt: Date.now() + REQUEST_TTL_MS,
      createdAt: args.now,
      updatedAt: args.now,
    })
    return { requestId }
  },
})

/**
 * Hands a prepared request to exactly one submit: same user, not expired,
 * not claimed before.
 */
export const claim = internalMutation({
  args: {
    requestId: v.string(),
    userId: v.id('users'),
    /** The entry that claims it: a balance call or a registration. */
    kind: v.union(v.literal('balance'), v.literal('register_article')),
  },
  handler: async (ctx, args) => {
    // The mutation's own clock, never a caller's.
    const now = Date.now()
    const row = await byRequest(ctx, args.requestId)
    if (!row.userId || row.userId !== (args.userId as Id<'users'>)) {
      sponsorError('SPONSOR_UNKNOWN_REQUEST', 'Unknown request.')
    }
    const kind =
      row.call === 'register_article'
        ? 'register_article'
        : (SPONSORED_CALLS as readonly string[]).includes(row.call)
          ? 'balance'
          : null
    if (
      row.funding ||
      kind !== args.kind ||
      (kind === 'register_article' && !row.article)
    ) {
      sponsorError('SPONSOR_BAD_STATE', 'This request is of another kind.')
    }
    if (kind === 'balance')
      await requireOriginalRoute(ctx, row.reader, row.amount)
    if (row.status !== 'prepared') {
      sponsorError('SPONSOR_BAD_STATE', 'This request was already used.')
    }
    // A throw rolls the mutation back, so an expired row keeps its status;
    // it can never be claimed because the time check runs on every claim.
    if (now >= row.expiresAt) {
      sponsorError('SPONSOR_EXPIRED', 'The request expired. Nothing was sent.')
    }
    await requireSponsorOrigin(ctx, row)
    if (row.userId)
      await assertBackupSponsorCallAllowed(ctx, row.userId, row.call)
    if (kind === 'register_article') {
      // The article is read again before anything is signed: one deleted,
      // unpublished or no longer the caller's after the prepare is not
      // registered at the sponsor's cost. The request stays unclaimed. One
      // deleted and one now another writer's get the same answer, as at
      // the prepare.
      const article = row.articleId ? await ctx.db.get(row.articleId) : null
      if (!article || article.authorId !== row.userId) {
        sponsorError('NOT_FOUND', 'Article not found.')
      }
      if (!article.published) {
        sponsorError('NOT_PUBLISHED', 'Publish the article first.')
      }
    }
    await ctx.db.patch(row._id, { status: 'submitting', updatedAt: now })
    return row
  },
})

/**
 * Reserve the envelope before signing. Store its hash, fee and
 * its time bound first. Throws unless the request is `submitting`, so a
 * transaction is never sent without this record.
 */
export const markSigned = internalMutation({
  args: {
    requestId: v.string(),
    txHash: v.string(),
    envelopeFee: v.string(),
    maxTime: v.number(),
    now: v.number(),
  },
  handler: async (ctx, args) => {
    const row = await byRequest(ctx, args.requestId)
    if (row.funding) {
      sponsorError('SPONSOR_BAD_STATE', 'The request is not being submitted.')
    }
    await requireSponsorOrigin(ctx, row)
    // The last write before the sending: the stop holds here as well when it
    // was set after this call began. Nothing is signed, so the request closes
    // as failed and gives its fee back.
    if (sponsorSendingStopped()) {
      sponsorError(
        'SPONSOR_SENDING_STOPPED',
        'All sponsored sending is stopped.'
      )
    }
    if (row.status !== 'submitting') {
      sponsorError('SPONSOR_BAD_STATE', 'The request is not being submitted.')
    }
    await requireOriginalRoute(ctx, row.reader, row.amount)
    if (!Number.isSafeInteger(args.maxTime) || args.maxTime <= 0) {
      sponsorError(
        'SPONSOR_BAD_STATE',
        'The envelope needs an upper time bound.'
      )
    }
    if (row.call === 'register_article') {
      // The article's submission takes the hash in the same mutation, so the
      // indexer and the verifier know the transaction before it is sent.
      const submission = row.article
        ? await ctx.db.get(row.article.chainSubmissionId)
        : null
      const taken = await ctx.db
        .query('chainSubmissions')
        .withIndex('by_tx', (q) => q.eq('txHash', args.txHash))
        .first()
      if (
        !submission ||
        submission.status !== 'PREPARED' ||
        submission.txHash ||
        taken
      ) {
        sponsorError(
          'SPONSOR_BAD_STATE',
          'The article registration is not awaiting a transaction.'
        )
      }
      await ctx.db.patch(submission._id, { maxTime: args.maxTime })
      await markSubmitted(ctx, submission, args.txHash, args.now)
    }
    await ctx.db.patch(row._id, {
      status: 'pending',
      txHash: args.txHash,
      feeStroops: args.envelopeFee,
      maxTime: args.maxTime,
      signedAt: Math.floor(Date.now() / 1000),
      updatedAt: args.now,
    })
  },
})

/** The result is known and succeeded: book the fee charged, once. */
export const finish = internalMutation({
  args: {
    requestId: v.string(),
    txHash: v.string(),
    feeStroops: v.string(),
    now: v.number(),
  },
  handler: async (ctx, args) => {
    const row = await byRequest(ctx, args.requestId)
    if (row.funding || row.status === 'sent' || row.status === 'failed') return
    await ctx.db.patch(row._id, {
      status: 'sent',
      txHash: args.txHash,
      feeStroops: args.feeStroops,
      updatedAt: args.now,
    })
    await addDaySpent(ctx, row.day, BigInt(args.feeStroops))
  },
})

/**
 * Closes a request as failed and releases its commitment. A request whose
 * transaction may have been sent (`pending`) is closed only with `force`:
 * when the node refused it, when the network answered FAILED (with the fee
 * charged), or when the node's clock is past its time bound with no trace.
 */
export const fail = internalMutation({
  args: {
    requestId: v.string(),
    error: v.string(),
    feeStroops: v.optional(v.string()),
    force: v.optional(v.boolean()),
    now: v.number(),
  },
  handler: async (ctx, args) => {
    const row = await byRequest(ctx, args.requestId)
    if (row.funding || row.status === 'sent' || row.status === 'failed') return
    if (row.status === 'pending' && !args.force) return
    await ctx.db.patch(row._id, {
      status: 'failed',
      error: args.error.slice(0, 120),
      feeStroops: args.feeStroops ?? '0',
      updatedAt: args.now,
    })
    if (row.article) {
      // The article's submission follows: unsent, it fails now; sent, it
      // fails only with the network's answer for this request's hash.
      await applyFailure(ctx, {
        submissionId: row.article.chainSubmissionId,
        from: row.status === 'pending' ? 'SUBMITTED' : 'PREPARED',
        reason: `sponsor:${args.error.slice(0, 60)}`,
        ...(row.txHash ? { txHash: row.txHash } : {}),
        now: args.now,
      })
    }
    // A transaction that reached the ledger and failed still cost a fee.
    if (args.feeStroops) {
      await addDaySpent(ctx, row.day, BigInt(args.feeStroops))
    }
  },
})

/**
 * What the reconciler closes, oldest first and from any day: every pending
 * request older than `olderThanMs`, and every request left in `submitting`
 * past the request lifetime (nothing was signed for those, so nothing can
 * land).
 */
export async function readOpenRows(
  ctx: QueryCtx,
  args: { now: number; olderThanMs: number }
) {
  const pending = await ctx.db
    .query('sponsoredCalls')
    .withIndex('by_status_updated', (q) =>
      q.eq('status', 'pending').lt('updatedAt', args.now - args.olderThanMs)
    )
    .filter((q) => q.eq(q.field('fundingOpen'), undefined))
    .take(50)
  const abandoned = await ctx.db
    .query('sponsoredCalls')
    .withIndex('by_status_updated', (q) =>
      q.eq('status', 'submitting').lt('updatedAt', args.now - REQUEST_TTL_MS)
    )
    .filter((q) => q.eq(q.field('fundingOpen'), undefined))
    .take(50)
  return { pending, abandoned }
}

export const openRows = internalQuery({
  args: { now: v.number(), olderThanMs: v.number() },
  handler: async (ctx, args) => {
    const { pending, abandoned } = await readOpenRows(ctx, args)
    return {
      pending: pending.map((r) => ({
        requestId: r.requestId,
        txHash: r.txHash ?? null,
        maxTime: r.maxTime ?? 0,
        signedAt: r.signedAt ?? 0,
      })),
      abandoned: abandoned.map((r) => r.requestId),
    }
  },
})

/**
 * For a rollback to a backend without registrations only (run by the
 * operator with `convex run`): that backend's schema refuses
 * `register_article` rows, so they go first. Refuses while one is in flight,
 * because its transaction can still land; the reconciler closes those. An
 * unclaimed one releases its article submission first, as a re-prepare does.
 * Returns the rows, for the window's record; `dryRun` deletes nothing.
 */
export const dropRegistrationCalls = internalMutation({
  args: { dryRun: v.boolean() },
  handler: async (ctx, args) => {
    const now = Date.now()
    const rows: Doc<'sponsoredCalls'>[] = []
    for await (const r of ctx.db.query('sponsoredCalls')) {
      if (
        r.call === 'register_article' ||
        r.articleId !== undefined ||
        r.article !== undefined
      ) {
        rows.push(r)
      }
    }
    const inFlight = rows.filter((r) => IN_FLIGHT.has(r.status)).length
    if (inFlight > 0) {
      sponsorError(
        'REGISTRATION_PENDING',
        `${inFlight} registration(s) in flight. Wait for the reconciler, then run again.`
      )
    }
    if (!args.dryRun) {
      for (const r of rows) {
        if (UNCLAIMED.has(r.status) && r.article) {
          await applyFailure(ctx, {
            submissionId: r.article.chainSubmissionId,
            from: 'PREPARED',
            reason: 'sponsor_rollback',
            now,
          })
        }
        await ctx.db.delete(r._id)
      }
    }
    return { dropped: args.dryRun ? 0 : rows.length, rows }
  },
})

// ----- Readiness -----

/** What a check says about the service's last call confirmed on chain. */
async function lastCallWarnings(
  ctx: QueryCtx,
  service: string,
  now: number
): Promise<string[]> {
  if (service === 'practice') {
    const grant = await ctx.db
      .query('practiceGrants')
      .withIndex('by_status_updated', (q) => q.eq('status', 'sent'))
      .first()
    return grant ? [] : ['no_confirmed_grant_yet']
  }
  const call = await ctx.db
    .query('sponsoredCalls')
    .withIndex('by_status_updated', (q) => q.eq('status', 'sent'))
    .order('desc')
    .first()
  if (!call) return ['no_confirmed_call_yet']
  return now - call.updatedAt > 24 * 60 * 60_000
    ? ['no_confirmed_call_in_24h']
    : []
}

export const readiness = internalQuery({
  args: { service: v.string() },
  handler: async (ctx, args) =>
    ctx.db
      .query('signerReadiness')
      .withIndex('by_service', (q) => q.eq('service', args.service))
      .unique(),
})

/**
 * Records a check and answers with its warnings. With `lastCall`, those of
 * `lastCallWarnings` come last. A pass sets `ready` until `readyUntil` and
 * schedules the expiry; a later pass takes that expiry back and schedules its
 * own. The lease of the check is released.
 */
export const recordReadiness = internalMutation({
  args: {
    service: v.string(),
    ready: v.boolean(),
    failed: v.array(v.string()),
    warnings: v.array(v.string()),
    fingerprint: v.string(),
    grantLimits: v.optional(
      v.object({
        dailyCap: v.string(),
        readerCap: v.string(),
        keyCap: v.string(),
      })
    ),
    /** What the practice treasury can pay above its floor, if read. */
    spendable: v.optional(v.string()),
    lastCall: v.optional(v.boolean()),
  },
  handler: async (ctx, args): Promise<string[]> => {
    const now = Date.now()
    const warnings = args.lastCall
      ? [...args.warnings, ...(await lastCallWarnings(ctx, args.service, now))]
      : args.warnings
    const readyUntil = args.ready ? now + READINESS_TTL_MS : 0
    const row = await ctx.db
      .query('signerReadiness')
      .withIndex('by_service', (q) => q.eq('service', args.service))
      .unique()
    const doc = {
      service: args.service,
      ready: args.ready,
      readyUntil,
      failed: args.failed,
      warnings,
      fingerprint: args.fingerprint,
      checkedAt: now,
      checkingUntil: 0,
      // Undefined removes the last check's limits: never kept past a check
      // that could not read them.
      grantLimits: args.grantLimits,
      spendable: args.spendable,
      // When a first gift's fee is too high, and when that is over.
      ...(savedTipsEnabled()
        ? nextFeeWait(row, args, now)
        : { feeCalm: undefined, feeHighUntil: undefined }),
    }
    if (row) await ctx.db.patch(row._id, doc)
    else await ctx.db.insert('signerReadiness', doc)
    if (args.ready) await planExpiry(ctx, args.service, readyUntil)
    return warnings
  },
})

/** Plans the end of `ready`, in place of the end planned before. */
async function planExpiry(
  ctx: MutationCtx,
  service: string,
  readyUntil: number
): Promise<void> {
  const planned = await ctx.db
    .query('readinessExpiries')
    .withIndex('by_service', (q) => q.eq('service', service))
    .unique()
  const earlier = planned && (await ctx.db.system.get(planned.job))
  if (earlier?.state.kind === 'pending') {
    await ctx.scheduler.cancel(earlier._id)
  }
  const job = await ctx.scheduler.runAt(
    readyUntil,
    internal.sponsorStore.expireReadiness,
    { service, readyUntil }
  )
  if (planned) await ctx.db.patch(planned._id, { job })
  else await ctx.db.insert('readinessExpiries', { service, job })
}

/** Clears `ready` at its end, unless a later check extended it. */
export const expireReadiness = internalMutation({
  args: { service: v.string(), readyUntil: v.number() },
  handler: async (ctx, args) => {
    const row = await ctx.db
      .query('signerReadiness')
      .withIndex('by_service', (q) => q.eq('service', args.service))
      .unique()
    if (row && row.ready && row.readyUntil <= args.readyUntil) {
      await ctx.db.patch(row._id, { ready: false })
    }
  },
})

/**
 * Takes the lease to run a check, so concurrent callers with a stale record
 * run one check between them. False while another caller holds it, and when a
 * check ended after the caller read the record: `seen` is the `checkedAt` it
 * read, 0 without a record.
 */
export const leaseReadinessCheck = internalMutation({
  args: { service: v.string(), seen: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const now = Date.now()
    const row = await ctx.db
      .query('signerReadiness')
      .withIndex('by_service', (q) => q.eq('service', args.service))
      .unique()
    if (row && (row.checkingUntil ?? 0) > now) return false
    if (args.seen !== undefined && (row?.checkedAt ?? 0) !== args.seen) {
      return false
    }
    const lease = now + READINESS_LEASE_MS
    if (row) await ctx.db.patch(row._id, { checkingUntil: lease })
    else
      await ctx.db.insert('signerReadiness', {
        service: args.service,
        ready: false,
        readyUntil: 0,
        failed: ['not_checked'],
        warnings: [],
        fingerprint: '',
        checkedAt: 0,
        checkingUntil: lease,
      })
    return true
  },
})

/**
 * Logs an error's detail for operators. Scheduled by the public entries, so
 * the detail never appears in their own log lines (which a development
 * deployment returns to the caller).
 */
export const logDetail = internalMutation({
  args: { source: v.string(), code: v.string(), detail: v.string() },
  handler: async (_ctx, args) => writeDetail(args),
})

/**
 * The causes behind readiness, for operations users only (`OPS_USER_IDS`);
 * null for everyone else.
 */
export const getSignerReadiness = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx)
    if (!userId || !opsUserIds().has(userId)) return null
    return ctx.db.query('signerReadiness').collect()
  },
})

/** A first gift was refused for its fee at the send (internal). */
export const noteGiftFee = internalMutation({
  args: {},
  handler: async (ctx) => noteFeeRefused(ctx, 'practice'),
})

/**
 * The one public answer: can a first tip with a passkey go through now?
 * True only when the fee sponsor (it deploys the account) and the practice
 * treasury (it gives the first money) are both switched on and both ready,
 * and a new account and its first grant fit their fee caps.
 * `ready` is written only by mutations (a passing check sets it, a scheduled
 * expiry clears it), so a subscribed client sees the change. Nothing about
 * why leaves the server.
 */
export const passkeyTipAvailable = query({
  args: {},
  handler: async (ctx): Promise<boolean> => {
    if (!sponsorEnabled()) return false
    if (process.env.PRACTICE_GRANTS_ENABLED?.trim() !== 'true') return false
    return (await signerReadinessRows(ctx)) !== null
  },
})

/**
 * The public answer for a passkey writer's tips block (Write):
 * - `registration`: passkeys can be made here (`isRegistrationOpen`, the
 *   same switch as `passkeys:registrationIsOpen`);
 * - `turnOnTips`: the sponsor pays for an article's registration now: the
 *   sponsor is switched on and ready, and v2 is on with a Core contract.
 * Nothing about why leaves the server. `ready` is written only by
 * mutations, so a subscribed client sees it change.
 */
export const passkeyWriterAvailability = query({
  args: {},
  returns: v.object({ registration: v.boolean(), turnOnTips: v.boolean() }),
  handler: async (ctx) => {
    const registration = isRegistrationOpen()
    if (!sponsorEnabled()) {
      return { registration, turnOnTips: false }
    }
    let chainOn = false
    try {
      const chain = readChainEnv()
      chainOn = chain.v2Enabled && !!chain.coreContractId
    } catch {
      chainOn = false
    }
    if (!chainOn) return { registration, turnOnTips: false }
    const sponsor = await ctx.db
      .query('signerReadiness')
      .withIndex('by_service', (q) => q.eq('service', 'sponsor'))
      .unique()
    return { registration, turnOnTips: sponsor?.ready === true }
  },
})

/**
 * Readiness warnings that stop a first tip, while calls for readers who
 * have an account go on: a new account's deploy or a first grant would be
 * over its fee cap now, or the network refused to simulate it.
 */
const FIRST_TIP_STOPS = new Set([
  'deploy_fee_over_cap',
  'deploy_not_simulated',
  'grant_fee_over_cap',
  'grant_not_simulated',
])

/**
 * The sponsor's and the practice treasury's readiness rows when both are
 * ready and neither has a warning that stops a first tip, or null
 * (`passkeyTipAvailable`, `practiceOffer.offer`).
 */
export async function signerReadinessRows(ctx: QueryCtx): Promise<{
  sponsor: Doc<'signerReadiness'>
  practice: Doc<'signerReadiness'>
} | null> {
  const rows: Record<string, Doc<'signerReadiness'>> = {}
  for (const service of ['sponsor', 'practice']) {
    const row = await ctx.db
      .query('signerReadiness')
      .withIndex('by_service', (q) => q.eq('service', service))
      .unique()
    if (!row?.ready) return null
    if (row.warnings.some((w) => FIRST_TIP_STOPS.has(w))) return null
    rows[service] = row
  }
  return { sponsor: rows.sponsor!, practice: rows.practice! }
}

// Private recovery only. None of these paths grant signing authority.
export const sweepFunding = internalMutation({ args: {}, handler: sweep })
export const claimFunding = internalMutation({
  args: { id: v.id('sponsoredCalls') },
  handler: claimDue,
})
export const checkFundingWindow = internalQuery({
  args: { key: claimKey },
  handler: checkWindow,
})
export const finishFunding = internalMutation({
  args: { key: claimKey, evidence: fundingEvidence },
  handler: finishCheck,
})

export const listFundingReviews = internalQuery({
  args: listArgs,
  returns: listPage,
  handler: listReviews,
})

export const fundingReviewInput = internalQuery({
  args: { requestId: v.string() },
  returns: reviewInput,
  handler: readReview,
})

export const previewFundingReview = internalQuery({
  args: reviewArgs,
  returns: v.union(reviewPlan, v.null()),
  handler: previewReview,
})

export const applyFundingReview = internalMutation({
  args: { ...reviewArgs, approve: reviewPlan },
  returns: v.boolean(),
  handler: applyReview,
})

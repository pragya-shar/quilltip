/**
 * Tab functions (docs/architecture/v2/06-app-integration.md, section 6.3;
 * 05-flows-and-admin.md, sections 5.5 to 5.9).
 *
 * The reader prepares and submits tab tips here; Convex verifies each voucher
 * and countersigns it. On-chain tab state comes only from the event indexer
 * (`convex/lib/chain/tabEventHandlers.ts`). Settlement is in the settler,
 * which reads `tabSettlement.selectCandidates`.
 */
import { recordShareSource } from './lib/counts/shareSource'
import { consumeFixedWindow } from './lib/fixedWindowLimit'
import {
  liveIdentity,
  getAuthSessionId,
  getAuthUserId,
} from './lib/liveSession'
import { requireProtectedKey } from './lib/chain/keyProtection'
import { ConvexError, v } from 'convex/values'
import { paginationOptsValidator, type PaginationOptions } from 'convex/server'
import { internal } from './_generated/api'
import type { Doc, Id } from './_generated/dataModel'
import {
  internalMutation,
  internalQuery,
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from './_generated/server'
import { readChainEnv } from './lib/chain/env'
import { EXPIRING_LEDGERS } from './lib/chain/settler'
import { requestSettlement } from './lib/chain/settleSchedule'
import { isHexOfLength } from './lib/chain/ids'
import { markedLedger } from './lib/chain/ledgerMark'
import {
  MAX_KEY_LIFETIME_LEDGERS,
  currentLedgerEstimate,
  TAB_UNACCEPTED_LOOKBACK_MS,
  TAB_UNACCEPTED_MAX_PAGES,
  TAB_UNACCEPTED_PAGE,
  askJoins,
  olderTips,
  expireUnacceptedTabTipsPage,
  goneForGood,
  unacceptedTabTipCutoff,
  insertTabAccount,
  listedKeys,
  listedPairs,
  newTipsPaused,
  openPrepares,
  pairOutstanding,
  prepareTabTip,
  preparedInSession,
  preparesByPage,
  requireOriginatingSession,
  releaseTabPrepare,
  tipRowByRequest,
  requireFreshPrice,
  renewalStands,
  requireTabChain,
  reservedOf,
  readerSpendable,
  submitTabTip,
  tabAccountForReader,
  tabError,
  tabKey,
  tabTipLimitsView,
  resolveUnpaidPairs,
  updateKeySettleBy,
  unblockAccountPairs,
  voidEpochPairs,
} from './lib/chain/tabLedger'
import { requireTabReady } from './lib/chain/tabReadiness'
import {
  highlightValidator,
  leftPressValidator,
  pressFieldsValidator,
} from './lib/chain/tipArgs'
import {
  callerOf,
  endOldPages as setOldPages,
  isEndedPage,
  pressOf,
  pressRowOf,
  renewRevisions,
  renewalOf,
  standingOf,
  textOfPrepare,
  whyUnknown,
} from './lib/chain/tipRevision'
import {
  hasUncertainChoice,
  prepareAnswer,
  recentOutcomes,
  tipRequestStates,
} from './lib/chain/tipRequestState'
import { namedExtraContract } from './lib/chain/tokens'
import { sweepEndedPairs } from './lib/chain/settlementStore'
import { backupMinKeyId, isKeyCut } from './lib/passkey/backupCut'
import { endOtherUses } from './lib/passkey/stopOthers'
import { verifiedStellarAddress } from './lib/walletVerification'

const receiptValidator = v.object({
  amount: v.string(),
  articleId: v.string(),
  clientRef: v.string(),
  contentHash: v.string(),
  cumulativeAfter: v.string(),
  highlightId: v.union(v.string(), v.null()),
  seq: v.number(),
})

export const MAX_PENDING_KEYS = 8

async function requireCaller(ctx: QueryCtx) {
  const identity = await liveIdentity(ctx)
  if (!identity) {
    throw new ConvexError({
      code: 'UNAUTHENTICATED',
      message: 'Sign in first.',
    })
  }
  return identity
}

async function requireUserId(ctx: QueryCtx): Promise<Id<'users'>> {
  return (await requireCaller(ctx)).userId
}

// ---------------------------------------------------------------------------
// Tab tips (5.6)

/**
 * Step 1 of a tab tip. Checks every acceptance rule and returns the pair's
 * `seq`, `cumulative_before`, the receipt fields and the earlier leaf hashes.
 * Repeating a `requestId` returns the same prepared tip.
 *
 * `seenRevision` and `pressId`: the number the page knew as the finger went
 * down, and the press's own id; `leftPressId`: the earlier presses whose tip
 * it may take over. `firstPressId`: the first press of the tip that this one
 * goes on with. The answer then has the press's own step, how long ago the
 * last change by another press was, and the reader's other tips that may still
 * be sent (`prepareTabTip`). A press stopped for the same saved tip gets
 * its step as `stoppedRevision` instead of `revision`. It must not sign.
 * Where the tip it goes on with was accepted, under whatever id, the
 * answer is `accepted`, with that receipt.
 */
export const prepareTip = mutation({
  args: {
    // The balance at the press. Optional for pages opened before this check.
    expectedReader: v.optional(
      v.object({ userId: v.id('users'), readerAddress: v.string() })
    ),
    replacesRequestId: v.optional(v.string()),
    requestId: v.string(),
    articleId: v.id('articles'),
    amountCents: v.number(),
    keyId: v.number(),
    highlight: v.optional(v.union(highlightValidator, v.null())),
    ...pressFieldsValidator,
    leftPressId: leftPressValidator,
  },
  handler: async (
    ctx,
    {
      expectedReader,
      seenRevision,
      pressId,
      firstPressId,
      leftPressId,
      ...args
    }
  ) => {
    const { userId, sessionId } = await requireCaller(ctx)
    const press = pressOf({ seenRevision, pressId, firstPressId, leftPressId })
    // Key numbers repeat across balances. A delayed prepare would otherwise
    // block the new reader's identical choice even if nothing gets signed.
    if (
      expectedReader &&
      (expectedReader.userId !== userId ||
        expectedReader.readerAddress !==
          (await verifiedAddressOf(ctx, userId))?.address)
    )
      tabError('TAB_READER_CHANGED', 'The reader or linked wallet changed.')
    if (await hasUncertainChoice(ctx, userId, args))
      tabError('TAB_TIP_PENDING', 'Checking the earlier tip.')
    const prepared = await prepareAnswer(
      ctx,
      await prepareTabTip(ctx, {
        ...args,
        press,
        sessionId,
        userId,
        now: Date.now(),
      })
    )
    if ('accepted' in prepared) return prepared
    // Replaying an old request id can return a prepare from before a relink.
    if (
      expectedReader &&
      prepared.readerAddress !== expectedReader.readerAddress
    )
      tabError('TAB_READER_CHANGED', 'The tip belongs to another wallet.')
    return prepared
  },
})

/**
 * Closes a prepared tip that was not accepted. True only when it is closed: a
 * submit for it is refused from then on. False says nothing about the tip (it
 * may be accepted, or belong to someone else), so a lost response or an
 * accepted submit is never turned into permission to start a second tip.
 *
 * `prepareId`: the row the device holds. A page loaded again after a press
 * may know the tip by its request id alone; then only a row this same session
 * prepared is closed, and another session's answers false.
 *
 * `pressId` and `leftPressId`: the presses the call speaks for. A tip that
 * another press has is not closed, and the answer is `another-press`. A page
 * of an earlier release reads every word but false as "closed", so without
 * `pressId` that answer is false. Closed, but not known to be unsent
 * (`whyUnknown`): false too, and `checkTipRequests` says why. False as well
 * while another tip of the same first press was or can be accepted
 * (`goneForGood`).
 */
export const releasePrepare = mutation({
  args: {
    requestId: v.string(),
    prepareId: v.optional(v.union(v.id('tips'), v.id('highlightTips'))),
    pressId: v.optional(v.string()),
    leftPressId: leftPressValidator,
  },
  handler: async (
    ctx,
    { requestId, prepareId, ...named }
  ): Promise<boolean | 'another-press'> => {
    const { userId, sessionId } = await requireCaller(ctx)
    const caller = callerOf(named)
    const row = await tipRowByRequest(ctx, requestId)
    if (!row || row.tipperId !== userId) return false
    const press = await pressRowOf(ctx, row._id)
    if (standingOf(press?.pressId, caller) === 'other')
      return caller ? 'another-press' : false
    if (prepareId !== undefined && row._id !== prepareId) return false
    if (row.status === 'PREPARED') {
      if (
        prepareId === undefined &&
        !(await preparedInSession(ctx, row._id, sessionId))
      )
        return false
      await requireOriginatingSession(ctx, row._id, sessionId)
    }
    if (!(await releaseTabPrepare(ctx, row))) return false
    // Another press can have gone on with this tip under an id of its own.
    const closed = (await ctx.db.get(row._id))!
    if (!(await goneForGood(ctx, { row: closed, press }, userId))) return false
    return (await whyUnknown(ctx, textOfPrepare(press))) === null
  },
})

/**
 * Step 3 of a tab tip, in one mutation: verifies the session-key signature
 * over the recomputed payload, re-checks I-22, countersigns, and stores the
 * receipt and the pair's latest voucher. Repeating an accepted submit returns
 * the same acceptance.
 *
 * `shareCode`: the share link the reader opened the article from, if any.
 * Checked on the server and recorded only for another signed-in person's
 * link to this article (`recordShareSource`); it never changes the tip and
 * never refuses it.
 *
 * `pressId`: the press that signed. Refused with `TAB_ANOTHER_PRESS` when
 * another one has taken the tip over: nothing was accepted for this press.
 */
export const submitTip = mutation({
  args: {
    prepareId: v.union(v.id('tips'), v.id('highlightTips')),
    receipt: receiptValidator,
    signature: v.string(),
    shareCode: v.optional(v.string()),
    pressId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const { userId, sessionId } = await requireCaller(ctx)
    const now = Date.now()
    callerOf(args)
    const { shareCode, ...tip } = args
    // Before acceptance, so the counts see the source when they first count
    // the tip; a refused tip rolls this back with everything else.
    await recordShareSource(ctx, {
      prepareId: args.prepareId,
      userId,
      shareCode,
    })
    const accepted = await submitTabTip(ctx, {
      ...tip,
      sessionId,
      userId,
      now,
    })
    // Settle soon after acceptance when the deployment asks for it
    // (`TAB_SETTLE_AFTER_ACCEPT_MS`); otherwise the cron's due rules apply.
    if (!accepted.alreadyAccepted) await requestSettlement(ctx, now)
    return accepted
  },
})

// ---------------------------------------------------------------------------
// Tab operations (5.5, 5.9). The reader's wallet signs these; the indexer
// applies their events. Prepare checks the inputs and returns what the
// client needs to build the call.

/**
 * Best effort after the wallet's transaction succeeds. A call proves nothing
 * about a payment. Only the regular indexer can apply an event. Live callers
 * get the same answer, including when another reader just requested a poll.
 */
export const refreshAfterWalletConfirmation = mutation({
  args: {},
  returns: v.null(),
  handler: async (ctx): Promise<null> => {
    const now = Date.now()
    const identity = await liveIdentity(ctx)
    if (!identity) return null
    const { userId } = identity

    const chain = readChainEnv()
    if (!chain.tabContractId || !chain.coreContractId) return null
    const readerAddress = verifiedStellarAddress(
      await ctx.db.get(userId),
      chain.passphrase
    )
    if (!readerAddress) return null
    const account = await tabAccountForReader(ctx, {
      readerAddress,
      tabContractId: chain.tabContractId,
      chainEpoch: chain.chainEpoch,
    })
    if (account?.userId !== userId || account.network !== chain.network)
      return null

    // Both limits and the job commit together. The minute cron remains the
    // fallback if a call is lost, coalesced, or the indexer is already busy.
    const reader = await consumeFixedWindow(
      ctx,
      'tab-poll:reader:' + userId,
      1,
      30_000,
      now
    )
    if (!reader.ok) return null
    const all = await consumeFixedWindow(ctx, 'tab-poll:all', 1, 10_000, now)
    if (all.ok)
      await ctx.scheduler.runAfter(0, internal.chain.indexer.pollEvents, {})
    return null
  },
})

type ReaderContext = {
  chain: ReturnType<typeof requireTabChain>
  user: Doc<'users'>
  readerAddress: string
  account: Doc<'tabAccounts'> | null
  ledger: number
}

/**
 * The verified reader, their account and the indexer's ledger. `ledger`
 * false: a request that needs no ledger (stopping a key in Quilltip) works
 * while the indexer is behind; its answer then carries ledger 0.
 */
async function readerContext(
  ctx: MutationCtx,
  now: number,
  options: { ledger: boolean } = { ledger: true }
): Promise<ReaderContext> {
  const userId = await requireUserId(ctx)
  const chain = requireTabChain()
  const user = await ctx.db.get(userId)
  const readerAddress = verifiedStellarAddress(user, chain.passphrase)
  if (!user || !readerAddress) {
    tabError('TAB_READER_UNVERIFIED', 'Verify your Stellar wallet first.')
  }
  const account = await tabAccountForReader(ctx, {
    readerAddress,
    tabContractId: chain.tabContractId,
    chainEpoch: chain.chainEpoch,
  })
  if (account && account.userId !== user._id) {
    tabError(
      'TAB_ACCOUNT_OTHER_USER',
      'This address has a tab under another account.'
    )
  }
  const ledger = options.ledger
    ? await currentLedgerEstimate(ctx, chain, now)
    : await currentLedgerEstimate(ctx, chain, now).catch(() => 0)
  return { chain, user, readerAddress, account, ledger }
}

function operationResult(c: ReaderContext) {
  return {
    tabContractId: c.chain.tabContractId,
    tokenContractId: c.chain.tokenContractId,
    readerAddress: c.readerAddress,
    networkPassphrase: c.chain.passphrase,
    currentLedger: c.ledger,
  }
}

function checkAmount(amount: string, allowZero: boolean): void {
  if (
    !/^(0|[1-9][0-9]{0,30})$/.test(amount) ||
    (!allowZero && amount === '0')
  ) {
    tabError('INVALID_PREPARE', 'Invalid amount.')
  }
}

function checkKeyParams(
  c: ReaderContext,
  key: { publicKey: string; validUntil: number; spendLimit: string }
): void {
  if (!isHexOfLength(key.publicKey, 32) || /^0+$/.test(key.publicKey)) {
    tabError('INVALID_PREPARE', 'Invalid session public key.')
  }
  if (
    !Number.isInteger(key.validUntil) ||
    key.validUntil <= c.ledger ||
    key.validUntil > c.ledger + MAX_KEY_LIFETIME_LEDGERS
  ) {
    tabError('INVALID_PREPARE', 'Invalid key expiry ledger.')
  }
  checkAmount(key.spendLimit, false)
}

/**
 * Records a new key only when the client declares it non-extractable.
 * The flag is a client declaration. Earlier keys remain usable through
 * their existing lifecycle, and already registered keys cannot be reused.
 */
export async function declareKey(
  ctx: MutationCtx,
  c: Omit<ReaderContext, 'ledger'>,
  key: { publicKey: string; extractable: boolean },
  now: number
): Promise<void> {
  requireProtectedKey(key.extractable)
  if (c.account) {
    const publicKey = key.publicKey.toLowerCase()
    const registered = await ctx.db
      .query('tabSessionKeys')
      .withIndex('by_account_key', (q) => q.eq('tabAccountId', c.account!._id))
      .filter((q) => q.eq(q.field('publicKey'), publicKey))
      .first()
    if (registered)
      tabError('TAB_KEY_ALREADY_REGISTERED', 'This key is already registered.')
  }
  const account =
    c.account ??
    (await insertTabAccount(ctx, {
      network: c.chain.network,
      chainEpoch: c.chain.chainEpoch,
      userId: c.user._id,
      readerAddress: c.readerAddress,
      tabContractId: c.chain.tabContractId,
      now,
    }))
  const pendingKeys = [
    ...account.pendingKeys.filter((k) => k.publicKey !== key.publicKey),
    { publicKey: key.publicKey, extractable: key.extractable, declaredAt: now },
  ].slice(-MAX_PENDING_KEYS)
  await ctx.db.patch(account._id, { pendingKeys, updatedAt: now })
}

const keyArgs = {
  publicKey: v.string(),
  validUntil: v.number(),
  spendLimit: v.string(),
  extractable: v.boolean(),
}

/**
 * What the server knows about this reader's tips, by request id: accepted
 * (with the receipt's own facts), still open, closed, or nothing prepared.
 * A device asks it when it lost the answer to a submit, so a tip ends as
 * sent or as a confirmed refusal, never on a guess. A mutation, so "closed"
 * is decided at the server's current time, not a cached read. Reads only.
 */
export const checkTipRequests = mutation({
  args: {
    requestIds: v.array(v.string()),
    prepareIds: v.optional(v.array(v.string())),
  },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx)
    return tipRequestStates(ctx, {
      userId,
      requestIds: args.requestIds,
      prepareIds: args.prepareIds,
      now: Date.now(),
    })
  },
})

/**
 * After an older release ran for a while and this one runs again, before new
 * tips go on (docs/DEPLOYMENT.md, "Renew the tip numbers"): every number and
 * every request id of an open page is an old one from here on, so each press
 * from before is refused once (`tipRevision.ts`). Run by the operator while
 * new tips are held back.
 *
 * `complete` is the answer to wait for. It writes nothing while a tip can
 * still be accepted: a page of an earlier release would call that one not
 * charged. A run after it is complete changes nothing while the numbers stand
 * (`renewalStands`); else it renews once more. Without `apply` nothing is
 * written at all. After the database was put back to a copy it is not this
 * one: `renewRevisions` with `restored` then belongs to that step.
 */
export const renewNumbers = internalMutation({
  args: { apply: v.optional(v.boolean()) },
  handler: async (ctx, { apply }) => {
    const now = Date.now()
    if (!newTipsPaused())
      tabError('TIPS_ARE_ON', 'Hold back new tips first (TAB_NEW_TIPS_PAUSED).')
    const { open, more, lastEndsAt } = await openPrepares(ctx, now)
    const ended = open === 0 && !more
    const stands = ended && (await renewalStands(ctx))
    const renews = apply === true && ended && !stands
    if (renews) await renewRevisions(ctx, { now, restored: false })
    return {
      complete: stands || renews,
      renewed: renews,
      open,
      more,
      lastEndsAt: lastEndsAt && new Date(lastEndsAt).toISOString(),
    }
  },
})

/**
 * Ends new tips from pages of an earlier release, which name no number: their
 * press can be one from before another tab's tip (docs/DEPLOYMENT.md, "End new
 * tips from old pages"). What such a page prepared, signed or saved goes on.
 * Run by the operator. Without `ended` it writes nothing and counts the tips
 * of the last day, by the page that prepared them.
 */
export const endOldPages = internalMutation({
  args: { ended: v.optional(v.boolean()) },
  handler: async (ctx, { ended }) => {
    const now = Date.now()
    const isLook = ended === undefined
    const changed = !isLook && (await setOldPages(ctx, { now, ended }))
    const since = (await renewalOf(ctx))?.oldPagesEndedAt
    return {
      since: since === undefined ? null : new Date(since).toISOString(),
      changed,
      // A look alone: a long count never stands in the way of the switch.
      lastDay: isLook ? await preparesByPage(ctx, now - 86_400_000) : null,
    }
  },
})

/**
 * What must still hold after an older release ran (docs/DEPLOYMENT.md, "Step
 * back to a release without tip numbers"), before the numbers are renewed and
 * new tips go on. Run by the operator before the step back and after it. It
 * writes nothing, and answers with numbers, times and yes or no alone.
 *
 * `before`: the time of the first run. Only joins made up to it count, so that
 * the second run looks at those of the first, and `olderTips` counts what an
 * older release began since then (`null` without it).
 */
export const checkWayBack = internalMutation({
  args: { before: v.optional(v.string()) },
  handler: async (ctx, { before }) => {
    const now = Date.now()
    const until = before === undefined ? now : Date.parse(before)
    if (Number.isNaN(until)) tabError('INVALID_TIME', '`before` is no time.')
    const text = (time: number | null | undefined) =>
      time ? new Date(time).toISOString() : null
    // First, so that no later look takes from what they may read.
    const joins = await askJoins(ctx, until)
    const renewal = await renewalOf(ctx)
    const open = await openPrepares(ctx, now)
    const ended = open.open === 0 && !open.more
    return {
      at: new Date(now).toISOString(),
      paused: newTipsPaused(),
      joins: { ...joins, newestAt: text(joins.newestAt) },
      olderTips: before === undefined ? null : await olderTips(ctx, until),
      cutoff: {
        since: text(renewal?.oldPagesEndedAt),
        // The rule of a prepare itself, for a page that names no number.
        holds: isEndedPage(renewal, undefined),
      },
      openPrepares: { ...open, lastEndsAt: text(open.lastEndsAt) },
      renewal: {
        at: text(renewal?.renewedAt),
        count: renewal?.texts.length ?? 0,
        complete: ended && (await renewalStands(ctx)),
      },
    }
  },
})

/** `Tab.open_session`: deposit and first key in one call. */
export const prepareOpen = mutation({
  args: { amount: v.string(), ...keyArgs },
  handler: async (ctx, args) => {
    const now = Date.now()
    const c = await readerContext(ctx, now)
    await requireTabReady(ctx)
    await requireFreshPrice(ctx, now)
    checkAmount(args.amount, true)
    checkKeyParams(c, args)
    await declareKey(ctx, c, args, now)
    return operationResult(c)
  },
})

/**
 * `Tab.deposit`: a top-up, or a first deposit with no device key. The
 * contract creates the account on a first deposit, so the server records
 * it here as `prepareOpen` does; the indexer applies the `Deposited` event
 * to it.
 */
export const prepareDeposit = mutation({
  args: { amount: v.string() },
  handler: async (ctx, args) => {
    const now = Date.now()
    const c = await readerContext(ctx, now)
    await requireTabReady(ctx)
    await requireFreshPrice(ctx, now)
    checkAmount(args.amount, false)
    if (!c.account)
      await insertTabAccount(ctx, {
        network: c.chain.network,
        chainEpoch: c.chain.chainEpoch,
        userId: c.user._id,
        readerAddress: c.readerAddress,
        tabContractId: c.chain.tabContractId,
        now,
      })
    return operationResult(c)
  },
})

/** `Tab.register_key` (rotation or a lost key). */
export const prepareRegisterKey = mutation({
  args: keyArgs,
  handler: async (ctx, args) => {
    const now = Date.now()
    const c = await readerContext(ctx, now)
    await requireFreshPrice(ctx, now)
    checkKeyParams(c, args)
    await declareKey(ctx, c, args, now)
    return operationResult(c)
  },
})

/**
 * `Tab.revoke_key`. Convex stops accepting under the key at once (section
 * 3.5, item 5); the `KeyRevoked` event later lowers its expiry.
 */
export const prepareRevokeKey = mutation({
  args: {
    keyId: v.number(),
    /** The linked wallet whose balance the key belongs to, as the page read
     * it. Key ids start again for each balance, so the id alone names no
     * key once the account or its wallet has changed. Optional only for
     * pages loaded before it was added. */
    readerAddress: v.optional(v.string()),
    /** The reader turns quick tips off on another device: the passkey uses
     * before this stop give no right to a new key either. Never sent for a
     * key the page stops by itself, which can come right after a sign-in. */
    otherDevice: v.optional(v.literal(true)),
  },
  handler: async (ctx, args) => {
    const now = Date.now()
    // Stopping a key needs no ledger: it works while the indexer is behind.
    const c = await readerContext(ctx, now, { ledger: false })
    if (
      args.readerAddress !== undefined &&
      args.readerAddress !== c.readerAddress
    )
      tabError(
        'TAB_READER_CHANGED',
        'This key belongs to the balance of another wallet.'
      )
    const key = c.account ? await tabKey(ctx, c.account._id, args.keyId) : null
    if (!key) tabError('TAB_KEY_UNKNOWN', 'This session key is not registered.')
    await ctx.db.patch(key._id, {
      revoked: true,
      revokedInApp: true,
      updatedAt: now,
    })
    if (args.otherDevice)
      await endOtherUses(ctx, {
        userId: c.user._id,
        sessionId: await getAuthSessionId(ctx),
      })
    return { ...operationResult(c), keyId: args.keyId }
  },
})

/** `Tab.withdraw_start`. The tab becomes `CLOSING` when the event arrives. */
export const prepareWithdrawStart = mutation({
  args: {},
  handler: async (ctx) => {
    const c = await readerContext(ctx, Date.now())
    if (!c.account) tabError('TAB_NO_ACCOUNT', 'Open a tab first.')
    if (c.account.status === 'CLOSING')
      tabError('TAB_CLOSING', 'A withdrawal is already pending.')
    if (c.account.status !== 'OPEN')
      tabError('TAB_CLOSED', 'This tab is closed.')
    return operationResult(c)
  },
})

/** `Tab.withdraw`, after `unlock_ledger`. */
export const prepareWithdraw = mutation({
  args: {},
  handler: async (ctx) => {
    const c = await readerContext(ctx, Date.now())
    if (!c.account || c.account.status !== 'CLOSING') {
      tabError('TAB_NO_WITHDRAWAL', 'No withdrawal is pending.')
    }
    return {
      ...operationResult(c),
      withdrawUnlockLedger: c.account.withdrawUnlockLedger ?? null,
    }
  },
})

// ---------------------------------------------------------------------------
// Reads

async function verifiedAddressOf(
  ctx: QueryCtx,
  owner?: Id<'users'>
): Promise<{
  userId: Id<'users'>
  address: string
  chain: ReturnType<typeof readChainEnv>
} | null> {
  const userId = owner ?? (await getAuthUserId(ctx))
  if (!userId) return null
  const chain = readChainEnv()
  const user = await ctx.db.get(userId)
  const address = verifiedStellarAddress(user, chain.passphrase)
  return address ? { address, chain, userId } : null
}

export const recentTipOutcomes = query({
  args: { articleId: v.optional(v.id('articles')) },
  handler: async (ctx, { articleId }) => {
    const caller = await liveIdentity(ctx)
    return caller
      ? recentOutcomes(ctx, caller.userId, articleId, caller.sessionId)
      : null
  },
})

function boundedPage(opts: PaginationOptions) {
  return {
    ...opts,
    numItems: Math.min(100, Math.max(1, Math.trunc(opts.numItems))),
    maximumRowsRead: 100,
  }
}

async function writerPairs(ctx: QueryCtx, owner?: Id<'users'>) {
  const me = await verifiedAddressOf(ctx, owner)
  const tabContractId = me?.chain.tabContractId
  if (!me || !tabContractId) return null
  const rows = ctx.db
    .query('tabVouchers')
    .withIndex('by_writer_chain', (q) =>
      q
        .eq('writerAddress', me.address)
        .eq('chainEpoch', me.chain.chainEpoch)
        .eq('tabContractId', tabContractId)
        .eq('authorId', me.userId)
    )
    .filter((q) => q.eq(q.field('network'), me.chain.network))
  return { me, rows }
}

/** A tip that is not settled after this long is stuck. A normal one settles
 * within minutes. */
const STUCK_AFTER_MS = 24 * 60 * 60 * 1000

/**
 * The writer's pairs that are truly stuck: the one rule of both voucher
 * exports. An export names the reader's address, because `Tab.settle_own`
 * takes it (`Voucher.reader`), so a pair that settles in the normal way is in
 * no export. The rows are chosen inside the read, so no answer, count or
 * cursor shows that others were left out.
 *
 * Stuck is an active pair with something unpaid, and one of:
 * - its oldest unpaid tip was accepted more than 24 hours ago;
 * - it is parked, since that tip or a later one. The mark can outlive the
 *   payment of the pair, so a tip accepted after it is not stuck by it;
 * - its key's settle window ends within two days (`EXPIRING_LEDGERS`). No tip
 *   is accepted in the window's seven days, so none of these is new. While
 *   the ledger is not known, this one says nothing.
 *
 * A pair skipped as `SHORTFALL` is not parked: it waits its 24 hours.
 */
async function stuckPairs(ctx: QueryCtx) {
  const owned = await writerPairs(ctx)
  if (!owned) return null
  const { chain } = owned.me
  const now = Date.now()
  const ledger = await currentLedgerEstimate(ctx, chain, now).catch(() => 0)
  const rows = owned.rows.filter((q) => {
    // A field that is not set is below every number, so each lower bound
    // leaves its row out.
    const oldest = q.field('oldestUnsettledAt')
    const parkedSince = q.field('parked.since')
    const settleBy = q.field('settleBy')
    return q.and(
      q.eq(q.field('state'), 'ACTIVE'),
      q.eq(q.field('unsettled'), true),
      q.or(
        q.and(q.gt(oldest, 0), q.lt(oldest, now - STUCK_AFTER_MS)),
        q.and(
          q.gt(parkedSince, 0),
          q.or(q.eq(oldest, undefined), q.lte(oldest, parkedSince))
        ),
        q.and(
          q.gte(settleBy, ledger),
          q.lte(settleBy, ledger + EXPIRING_LEDGERS)
        )
      )
    )
  })
  return { chain, rows }
}

/** What `Tab.settle_own` takes, hex-encoded, and the contract it is for:
 * nothing else of the pair, its reader or its tips. */
function exportedVoucher(row: Doc<'tabVouchers'>) {
  return {
    tabContractId: row.tabContractId,
    reader: row.readerAddress,
    writer: row.writerAddress,
    keyId: row.keyId,
    cumulative: row.cumulative,
    receiptsRoot: row.receiptsRoot,
    signature: row.signature,
    acceptor: row.acceptance.acceptor,
    acceptanceSignature: row.acceptance.signature,
  }
}
const stillOwed = (row: Doc<'tabVouchers'>) => pairOutstanding(row) > BigInt(0)

/** The verified writer can export the vouchers of stuck pairs in pages, and
 * settle each one directly on the chain (`stuckPairs`). */
export const writerVoucherPage = query({
  args: { paginationOpts: paginationOptsValidator },
  handler: async (ctx, { paginationOpts }) => {
    const stuck = await stuckPairs(ctx)
    if (!stuck)
      tabError('TAB_WRITER_REQUIRED', 'Verify your earnings address first.')
    const { chainEpoch, network, passphrase } = stuck.chain
    // Only the size and the place of the page: a caller's limit on the rows
    // read would end a page early, and so count the rows left out.
    const { numItems, cursor } = boundedPage(paginationOpts)
    const batch = await stuck.rows.paginate({ numItems, cursor })
    return {
      page: batch.page.filter(stillOwed).map((row) => ({
        version: 1 as const,
        networkPassphrase: passphrase,
        network,
        chainEpoch,
        tokenContractId: row.tokenContractId,
        ...exportedVoucher(row),
      })),
      isDone: batch.isDone,
      continueCursor: batch.continueCursor,
    }
  },
})

async function myTabAccount(ctx: QueryCtx) {
  const me = await verifiedAddressOf(ctx)
  if (!me?.chain.tabContractId) return null
  const account = await tabAccountForReader(ctx, {
    readerAddress: me.address,
    tabContractId: me.chain.tabContractId,
    chainEpoch: me.chain.chainEpoch,
  })
  if (
    !account ||
    account.userId !== me.userId ||
    account.network !== me.chain.network
  )
    return null
  return { me, account }
}

function keyView(k: Doc<'tabSessionKeys'>, minKeyId: number | null = null) {
  return {
    keyId: k.keyId,
    publicKey: k.publicKey ?? null,
    validUntilLedger: k.validUntilLedger,
    spendLimit: k.spendLimit,
    spentOnChain: k.spentOnChain,
    acceptedTotal: k.acceptedTotal,
    revoked: k.revoked || isKeyCut(k.keyId, minKeyId),
    extractable: k.extractable,
  }
}
function pairView(p: Doc<'tabVouchers'>) {
  return {
    keyId: p.keyId,
    writer: p.writerAddress,
    seq: p.seq,
    cumulative: p.cumulative,
    paidOnChain: p.paidOnChain,
    leafHashes: p.leafHashes,
    state: p.state,
  }
}

/** Full history is paged separately from the live tab snapshot. */
export const readerKeyPage = query({
  args: { paginationOpts: paginationOptsValidator },
  handler: async (ctx, { paginationOpts }) => {
    const owned = await myTabAccount(ctx)
    if (!owned) tabError('TAB_NO_ACCOUNT', 'Open a tab first.')
    const minKeyId = await backupMinKeyId(ctx, owned.me.userId)
    const batch = await ctx.db
      .query('tabSessionKeys')
      .withIndex('by_account_key', (q) =>
        q.eq('tabAccountId', owned.account._id)
      )
      .order('desc')
      .paginate(boundedPage(paginationOpts))
    return { ...batch, page: batch.page.map((k) => keyView(k, minKeyId)) }
  },
})

export const readerPairPage = query({
  args: { paginationOpts: paginationOptsValidator },
  handler: async (ctx, { paginationOpts }) => {
    const owned = await myTabAccount(ctx)
    if (!owned) tabError('TAB_NO_ACCOUNT', 'Open a tab first.')
    const batch = await ctx.db
      .query('tabVouchers')
      .withIndex('by_pair', (q) => q.eq('tabAccountId', owned.account._id))
      .order('desc')
      .paginate(boundedPage(paginationOpts))
    return { ...batch, page: batch.page.map(pairView) }
  },
})

/** The reader's tab, keys and pairs, or null. */
export const getMyTab = query({
  args: {},
  handler: async (ctx) => {
    const owned = await myTabAccount(ctx)
    if (!owned) return null
    const { me, account } = owned
    // Only which older keys and pairs are listed hangs on it: with a ledger
    // some minutes old, a key that just ended is listed a little longer. The
    // event job's own row would have an open page asked again each minute.
    const ledger = (await markedLedger(ctx, me.chain))?.sequence ?? null
    const minKeyId = await backupMinKeyId(ctx, me.userId)
    const keys = await listedKeys(ctx, account._id, ledger)
    const pairs = await listedPairs(ctx, account._id, keys, ledger)
    return {
      tabContractId: account.tabContractId,
      readerAddress: account.readerAddress,
      status: account.status,
      confirmedBalance: account.confirmedBalance,
      // Unspent practice money in `confirmedBalance`, which a withdrawal
      // leaves there; "0" when none. The value `balance.session` sends.
      gift: account.gift ?? '0',
      // Accepted and unsettled, plus settled amounts whose debit is not
      // indexed yet: `confirmedBalance − outstanding` is always `available`.
      outstanding: reservedOf(account).toString(),
      available: readerSpendable(account).toString(),
      acceptedToday: account.acceptedToday,
      acceptedDay: account.acceptedDay,
      withdrawUnlockLedger: account.withdrawUnlockLedger ?? null,
      // False while the account exists only because an open was prepared:
      // no Tab event for it has been indexed yet.
      onChain:
        account.balanceEventId !== undefined ||
        account.statusEventId !== undefined,
      // What the next quick tip is checked against, as raw values: the
      // client applies the day and the price's age with its own clock.
      tipLimits: await tabTipLimitsView(ctx, {
        network: me.chain.network,
        chainEpoch: me.chain.chainEpoch,
        account,
      }),
      keys: keys.map((k) => keyView(k, minKeyId)),
      pairs: pairs.map(pairView),
    }
  },
})

function writerPairView(row: Doc<'tabVouchers'>) {
  return {
    keyId: row.keyId,
    cumulative: row.cumulative,
    paidOnChain: row.paidOnChain,
    tokenContractId: row.tokenContractId,
    earnedNet: row.earnedNet,
    pendingNet: row.pendingNet,
    state: row.state,
    lastSkipReason: row.lastSkipReason ?? null,
  }
}

// Pair history groups tips by reader even without an address. Only
// internal reconciliation may walk these rows.
export const writerPairPage = internalQuery({
  args: { authorId: v.id('users'), paginationOpts: paginationOptsValidator },
  handler: async (ctx, { authorId, paginationOpts }) => {
    const owned = await writerPairs(ctx, authorId)
    if (!owned)
      tabError('TAB_WRITER_REQUIRED', 'Verify your earnings address first.')
    const batch = await owned.rows.paginate(boundedPage(paginationOpts))
    return { ...batch, page: batch.page.map(writerPairView) }
  },
})

// Single-response clients must never receive a partial sum or voucher file.
// A full row can hold 256 leaf hashes. Keep well below the query byte limit.
async function singleWriterSnapshot(ctx: QueryCtx) {
  const owned = await writerPairs(ctx)
  if (!owned) return null
  const vouchers = await owned.rows.take(501)
  if (vouchers.length > 500)
    tabError('TAB_PAGE_REQUIRED', 'Read the complete history in pages.')
  return { me: owned.me, vouchers }
}

/** The writer's net totals by asset. Individual pairs group tips by reader. */
export const getWriterPending = query({
  args: {},
  handler: async (ctx) => {
    const snapshot = await singleWriterSnapshot(ctx)
    if (!snapshot) return null
    const { me, vouchers } = snapshot
    const totals: Record<string, { earned: string; pending: string }> = {}
    for (const row of vouchers) {
      const t = totals[row.tokenContractId] ?? { earned: '0', pending: '0' }
      totals[row.tokenContractId] = {
        earned: (BigInt(t.earned) + BigInt(row.earnedNet)).toString(),
        pending: (BigInt(t.pending) + BigInt(row.pendingNet)).toString(),
      }
    }
    return { writerAddress: me.address, totals }
  },
})

/**
 * The latest countersigned voucher of every stuck pair, for the writer's own
 * `settle_own` (section 3.7). By the same rule as `writerVoucherPage`, in one
 * answer.
 */
export const getLatestVouchersForWriter = query({
  args: {},
  handler: async (ctx) => {
    const stuck = await stuckPairs(ctx)
    if (!stuck) return null
    // Never a part of the vouchers.
    const rows = await stuck.rows.take(501)
    if (rows.length > 500)
      tabError('TAB_PAGE_REQUIRED', 'Read the complete history in pages.')
    return {
      networkPassphrase: stuck.chain.passphrase,
      vouchers: rows.filter(stillOwed).map(exportedVoucher),
    }
  },
})

// ---------------------------------------------------------------------------
// Settler and operator functions

export const continueUnpaidPairs = internalMutation({
  args: {
    accountId: v.id('tabAccounts'),
    ledger: v.number(),
    after: v.object({ keyId: v.number(), writerAddress: v.string() }),
  },
  handler: async (ctx, { accountId, ledger, after }): Promise<void> => {
    await resolveUnpaidPairs(ctx, accountId, ledger, Date.now(), after)
  },
})

export const continueKeyDeadline = internalMutation({
  args: {
    accountId: v.id('tabAccounts'),
    keyId: v.number(),
    validUntilLedger: v.number(),
    afterWriter: v.string(),
  },
  handler: async (
    ctx,
    { accountId, keyId, validUntilLedger, afterWriter }
  ): Promise<void> => {
    await updateKeySettleBy(
      ctx,
      accountId,
      keyId,
      validUntilLedger,
      Date.now(),
      afterWriter
    )
  },
})

export const continueShortfalls = internalMutation({
  args: {
    accountId: v.id('tabAccounts'),
    now: v.number(),
    depositId: v.string(),
    cursor: v.union(v.string(), v.null()),
  },
  handler: async (
    ctx,
    { accountId, now, depositId, cursor }
  ): Promise<void> => {
    await unblockAccountPairs(ctx, accountId, now, depositId, cursor)
  },
})

/**
 * Marks receipts `UNPAID` for pairs whose key settle window
 * (`valid_until + SETTLE_GRACE`) has ended, whatever the account status. The
 * settler runs the same sweep each cycle. Bounded per call.
 *
 * It takes the ledger from the clock, so it can be ahead of the indexer.
 * Pairs of a listed contract beside `TAB_CONTRACT_ID` close only when
 * `tabContractId` names it, and then by that contract's own position
 * (`sweepEndedPairs`).
 */
export const sweepUnpaid = internalMutation({
  args: {
    limit: v.optional(v.number()),
    tabContractId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const chain = readChainEnv()
    const now = Date.now()
    const ledger = await currentLedgerEstimate(ctx, chain, now)
    return sweepEndedPairs(ctx, {
      extra: namedExtraContract(args.tabContractId),
      ledger,
      limit: Math.min(Math.max(1, args.limit ?? 100), 500),
      now,
    })
  },
})

/**
 * Expires tab tips that were prepared but never accepted (#706), one page of
 * one table per call (`expireUnacceptedTabTipsPage`).
 *
 * The `expire unaccepted tab tips` cron starts a pass with no arguments. A
 * pass reads the `PREPARED` rows created in the window `[cutoff - lookbackMs,
 * cutoff)` (default lookback 24 hours), `tips` first, then `highlightTips`.
 * Each call reads one page of `limit` index rows (default 100) and schedules
 * the next page with the same window, for at most `maxPages` pages per table
 * (default 5). So a call reads at most 100 index rows and one receipt lookup
 * per tab row, and a pass at most 500 index rows per table, however large
 * the tables are.
 *
 * The `sweep unaccepted tab tips` cron runs the same pass once a day with
 * `TAB_UNACCEPTED_SWEEP`: no lower bound on the window, newest first, up to
 * 50 pages per table, so rows left behind by a gap in the 10-minute job (or
 * older than the feature's first deploy) are expired without an operator.
 * If the page-cap warning fires, an operator runs it once with a larger
 * `maxPages`.
 */
export const expireUnacceptedTips = internalMutation({
  args: {
    table: v.optional(v.union(v.literal('tips'), v.literal('highlightTips'))),
    cursor: v.optional(v.union(v.string(), v.null())),
    cutoff: v.optional(v.number()),
    lookbackMs: v.optional(v.number()),
    limit: v.optional(v.number()),
    maxPages: v.optional(v.number()),
    order: v.optional(v.union(v.literal('asc'), v.literal('desc'))),
    page: v.optional(v.number()),
  },
  handler: async (
    ctx,
    args
  ): Promise<{
    table: 'tips' | 'highlightTips'
    cutoff: number
    lookbackMs: number
    read: number
    expired: number
    kept: number
    capped: boolean
    next: {
      table: 'tips' | 'highlightTips'
      cursor: string | null
      page: number
    } | null
  }> => {
    const now = Date.now()
    const table = args.table ?? 'tips'
    // One pass has one cutoff: the first call sets it and passes it to the
    // pages it schedules. It is never later than `now` minus the prepare
    // lifetime and the margin, so no argument can reach a tip that a
    // submit could still accept: a later value is clamped, not refused, so a
    // pass whose clock runs slightly ahead still finishes.
    const latest = unacceptedTabTipCutoff(now)
    const cutoff = Math.min(args.cutoff ?? latest, latest)
    const order = args.order ?? 'asc'
    const whole = (value: number | undefined, fallback: number, max: number) =>
      Math.min(Math.max(1, Math.floor(value ?? fallback)), max)
    const lookbackMs = whole(
      args.lookbackMs,
      TAB_UNACCEPTED_LOOKBACK_MS,
      Number.MAX_SAFE_INTEGER
    )
    const limit = whole(args.limit, TAB_UNACCEPTED_PAGE, 500)
    const maxPages = whole(args.maxPages, TAB_UNACCEPTED_MAX_PAGES, 1000)
    const pageIndex = Math.max(0, Math.floor(args.page ?? 0))
    // A later page whose clock is behind its pass would have to clamp the
    // pass's cutoff, and its cursor belongs to the wider range: it reads
    // nothing and ends this table's part of the pass. The next run covers
    // the rest.
    const behind =
      args.cursor != null && args.cutoff !== undefined && args.cutoff > latest
    if (behind) {
      console.warn(
        '[tabs] an unaccepted tab tip expiry page ran with its clock behind its pass; this table is left to the next run',
        { table, cutoff: args.cutoff, latest }
      )
    }
    const page = behind
      ? { read: 0, expired: 0, kept: [], continueCursor: null }
      : await expireUnacceptedTabTipsPage(ctx, {
          table,
          from: cutoff - lookbackMs,
          cutoff,
          cursor: args.cursor ?? null,
          numItems: limit,
          now,
          order,
        })
    // Either case means an operator should look; no value moves in either.
    if (page.kept.length > 0) {
      console.warn(
        '[tabs] prepared tab tips with a receipt were left alone; the row and its receipt are out of step',
        { table, ids: page.kept }
      )
    }
    const capped = page.continueCursor !== null && pageIndex + 1 >= maxPages
    if (capped) {
      console.warn(
        `[tabs] the unaccepted tab tip expiry reached its page cap; ${order === 'asc' ? 'newer' : 'older'} PREPARED rows in the window were not read this pass`,
        { table, pages: maxPages, limit, cutoff, lookbackMs, order }
      )
    }
    const next =
      page.continueCursor !== null && !capped
        ? { table, cursor: page.continueCursor, page: pageIndex + 1 }
        : table === 'tips'
          ? { table: 'highlightTips' as const, cursor: null, page: 0 }
          : null
    if (next) {
      await ctx.scheduler.runAfter(0, internal.tabs.expireUnacceptedTips, {
        ...next,
        cutoff,
        lookbackMs,
        limit,
        maxPages,
        order,
      })
    }
    return {
      table,
      cutoff,
      lookbackMs,
      read: page.read,
      expired: page.expired,
      kept: page.kept.length,
      capped,
      next,
    }
  },
})

/**
 * After a testnet reset (section 7.4): unsettled receipts of the closed
 * epoch become `VOID_RESET`. Refuses the current epoch. Bounded per call.
 */
export const voidResetEpoch = internalMutation({
  args: { chainEpoch: v.string(), limit: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const chain = readChainEnv()
    if (args.chainEpoch === chain.chainEpoch) {
      tabError(
        'TAB_EPOCH_CURRENT',
        'Start a new CHAIN_EPOCH before voiding this one.'
      )
    }
    return voidEpochPairs(ctx, {
      chainEpoch: args.chainEpoch,
      limit: Math.min(Math.max(1, args.limit ?? 100), 500),
      now: Date.now(),
    })
  },
})

/**
 * Whether this backend holds back new tips, by the question that each prepare
 * asks. For the operator, after a step back or forward: the setting alone
 * does not say that the release that runs now reads it. Writes nothing. A
 * mutation, because a query may answer from its cache.
 */
export const newTipsPause = internalMutation({
  args: {},
  handler: async () => ({ at: Date.now(), paused: newTipsPaused() }),
})

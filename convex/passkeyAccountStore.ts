/**
 * The passkey account's deploy record (`convex/passkeyDeploy.ts` calls these):
 * pending → deploying → deployed, failed or conflict. Internal only, except
 * `retryMyAccount`.
 *
 * One deploy attempt holds the row at a time. `claimDeploy` reads and claims
 * in one mutation and returns what it claimed and the attempt's number.
 * Every later mutation of that attempt names the address and the attempt,
 * and does nothing unless the row is still `deploying` at that address for
 * that attempt. A stale attempt cannot write its outcome over a newer one. A claim left `deploying` past `DEPLOY_LEASE_MS` (an
 * attempt that died) may be claimed again, and `sweepStuckDeploys` does so.
 *
 * `markDeployed` is the one place a passkey account's address becomes the
 * user's verified address: the same three fields a wallet proven through
 * `walletLink.verifyWalletChallenge` sets, so balances, tips and a writer's
 * receiving address treat it the same way.
 */
import { getAuthUserId } from './lib/liveSession'
import { ConvexError, v } from 'convex/values'
import { internal } from './_generated/api'
import type { Doc, Id } from './_generated/dataModel'
import {
  internalMutation,
  internalQuery,
  mutation,
  type MutationCtx,
  type QueryCtx,
} from './_generated/server'
import { isStellarAddressVerified } from './lib/walletVerification'
import { noteFeeRefused } from './lib/feeWait'
import { consumeFixedWindow } from './lib/fixedWindowLimit'
import { accountAddress } from './lib/passkey/account'
import {
  originalCredential,
  type PasskeyAccount,
} from './lib/passkey/accountOf'
import { LAND_MARGIN_MS, NOT_LANDED, canPass } from './lib/passkey/deploy'
import { askTurn, leaveTurn, waitsForTurn } from './lib/sponsor/turns'

/** Most automatic attempts before the account waits for a manual retry. */
export const MAX_DEPLOY_ATTEMPTS = 5
/** Addresses one passkey may have in all: the live one and two replaced. */
export const MAX_ACCOUNT_ADDRESSES = 3
/**
 * Longer than any one attempt: an action runs at most 10 minutes, and so
 * does the sponsor's deploy it calls.
 */
export const DEPLOY_LEASE_MS = 15 * 60_000
/** The account ended with no deploy: a wallet became the verified address. */
export const WALLET_LINKED = 'WALLET_LINKED'
/** Rows the sweep restarts per run. */
const SWEEP_PAGE = 50
/**
 * `pending` rows the sweep restarts per run, and the gap between their
 * runs (about one ledger): the sponsor sends from one source, and the node
 * takes one transaction from a source at a time.
 */
const SWEEP_PENDING_PAGE = 5
const SWEEP_PENDING_GAP_MS = 6_000
/**
 * `pending` rows older than this are not restarted: they stay as before
 * the sweep covered `pending` rows, so the sweep never deploys a backlog.
 */
const SWEEP_PENDING_MAX_AGE_MS = 24 * 60 * 60_000
/**
 * A `failed` account whose gift was sent is tried again this long after its
 * last attempt, at most this many times more, and never once a day has
 * passed since the last one.
 */
export const GIFTED_RETRY_MS = 60 * 60_000
export const GIFTED_ATTEMPTS = 24
const GIFTED_MAX_AGE_MS = 24 * 60 * 60_000
/**
 * The sponsor's calls read for one address: more than every attempt it can
 * have in the time the node keeps a result (each attempt stores one call,
 * and one more for each send the node did not queue). A list cut short could
 * leave out the one deploy that landed.
 */
const OUR_DEPLOYS = 200
/**
 * Conflicts that mean the address cannot become this passkey's account, so
 * a new salt (and the sponsor's current key) gives it another: another user
 * holds the address verified, or the sponsor's key changed before the deploy.
 * Anything else about our own creation is a fault that stops.
 */
export const REPLACEABLE_CONFLICTS = new Set([
  'address_in_use',
  'deployer_changed',
])
const RETRY_MS = [5_000, 30_000, 2 * 60_000, 10 * 60_000]
/**
 * A failure that still says a retry is to come this long after it: the
 * longest wait before a retry, and 10 minutes more for a late start. A
 * retry that ran would have changed the row, so this one is lost.
 */
export const RETRY_LOST_MS = Math.max(...RETRY_MS) + 10 * 60_000
/**
 * Whether a failed account is still tried again by itself. Not when that
 * retry was lost (`RETRY_LOST_MS`): only the person can start the next one.
 * One that waits in the sponsor's line is still to come, however long it is.
 */
export async function retryToCome(
  ctx: QueryCtx,
  account: Pick<PasskeyAccount, 'contractId' | 'retrySince'>,
  now: number
): Promise<boolean> {
  if (account.retrySince === undefined) return false
  if (now - account.retrySince <= RETRY_LOST_MS) return true
  return waitsForTurn(ctx, account.contractId)
}
/**
 * When an attempt run inside a reader's request (`claimDeploy` with
 * `inline`) is checked: past every bound of that request, so a run still
 * alive cannot sign any more. One it left unfinished is taken over then.
 */
export const INLINE_DEPLOY_CHECK_MS = 2 * 60_000
/** Between two looks at a deploy that can still land: half a ledger. */
export const LOOK_MS = 2_500
/** After a deploy's time bound, before the look that finds it did not land:
 * one ledger (`LAND_MARGIN_MS`). */
export const LOOK_MARGIN_MS = LAND_MARGIN_MS
/**
 * The backup look of a waiting attempt, this long after its last look is
 * due (its bound plus `LOOK_MARGIN_MS`). It starts a look only if the
 * attempt still waits: its looks stopped (a look that died). Should a slow
 * last look still be under way, the second is harmless: past the margin no
 * look waits again, and the later of the two finds the attempt ended.
 */
export const BACKUP_LOOK_MS = 10_000

type Account = NonNullable<Doc<'passkeyCredentials'>['account']>

/** Whether the sweep still tries a `failed` account whose gift was sent. */
const sweepTries = (a: Account, now: number): boolean =>
  canPass(a.error) &&
  a.attempts < MAX_DEPLOY_ATTEMPTS + GIFTED_ATTEMPTS &&
  now - a.updatedAt < GIFTED_MAX_AGE_MS

/**
 * What becomes of a passkey account that did not open, for its reader with no
 * verified address (`balance.session`). Null: none, open, or its first try
 * goes on.
 * - `soon`: tried again by itself within minutes (`retryToCome`).
 * - `trying`: those tries are used up, and its gift was sent (`gifted`): the
 *   sweep tries it each hour, and it stays `trying` while one runs.
 * - `ended`: no try is to come by itself. The person can ask for one
 *   (`retryMyAccount`): false for an account that no try can open.
 * It changes with the account's row. Only a day without an attempt ends the
 * sweep's tries with no change of the row: that is seen at the next ask.
 */
export async function openingOf(
  ctx: QueryCtx,
  row: Row | null,
  o: { network: string; gifted: boolean; now: number }
): Promise<'soon' | 'trying' | 'ended' | null> {
  const a = row?.account
  // An account a wallet replaced is not waited for.
  if (!a || a.network !== o.network || a.error === WALLET_LINKED) return null
  const swept = o.gifted && a.attempts >= MAX_DEPLOY_ATTEMPTS
  if (a.stage === 'deploying')
    return a.attempts <= 1 ? null : swept ? 'trying' : 'soon'
  if (a.stage === 'conflict') return 'ended'
  if (a.stage !== 'failed') return null
  const retry = {
    contractId: a.contractId,
    ...(a.retrying === true ? { retrySince: a.updatedAt } : {}),
  }
  if (await retryToCome(ctx, retry, o.now)) return swept ? 'trying' : 'soon'
  return o.gifted && sweepTries(a, o.now) ? 'trying' : 'ended'
}

/** The account with no wait for a sent deploy. */
function settled(a: Account): Account {
  const { waitingUntil, ...rest } = a
  void waitingUntil
  return rest
}

/** When the next look at a deploy that can land until `until` comes. */
export function nextLookMs(until: number, now: number): number {
  return Math.max(0, Math.min(LOOK_MS, until - now + LOOK_MARGIN_MS))
}

/**
 * The row's live account, if this attempt (`attempt`, the count its claim
 * returned) still holds it at `contractId`. An older attempt at the same
 * address, or any attempt at another address, holds nothing.
 */
function held(
  row: Doc<'passkeyCredentials'> | null,
  contractId: string,
  attempt: number
): Account | null {
  const a = row?.account
  if (
    !a ||
    a.stage !== 'deploying' ||
    a.contractId !== contractId ||
    a.attempts !== attempt
  ) {
    return null
  }
  return a
}

/**
 * Claims the row for one attempt and returns what it claimed, with the
 * attempt's number, or null when another attempt holds it or nothing is
 * left to do.
 *
 * A user who has a verified address that is not this account (a wallet
 * linked while the account had failed) keeps it: the row ends with no
 * deploy (`conflict`, `WALLET_LINKED`), as `attachPasskey` makes a
 * sign-in-only passkey when a wallet is verified. A deploy never takes the
 * address from a wallet, and never locks a wallet in.
 *
 * `firstOnly`: only the account's first attempt, still unclaimed. The run
 * scheduled for a new address and the first grant (`practice.grantFirst`,
 * beside its gift, with `inline`) both claim this way, so whichever comes
 * second does nothing, whatever the first one's outcome: a failed attempt
 * is retried by its own scheduled retry only, one chain at the backoff.
 *
 * `inline`: the claim is for a run inside a reader's request. It also
 * schedules `checkInlineDeploy`, which takes the attempt over if that run
 * stopped before it recorded an outcome.
 *
 * `takeover`: only attempt `takeover`, still `deploying` (a run inside a
 * request that stopped; `checkInlineDeploy`).
 *
 * `after`: only while the account has had this many attempts (the sweep's
 * hourly one, scheduled some seconds ahead). An attempt in between, the
 * person's own, was the retry.
 *
 * Accounts are opened one at a time (`lib/sponsor/turns.ts`): while another
 * send has the sponsor's turn, this one waits in line and claims nothing. The
 * account is still opening then, and its turn starts its run.
 */
export const claimDeploy = internalMutation({
  args: {
    rowId: v.id('passkeyCredentials'),
    firstOnly: v.optional(v.boolean()),
    inline: v.optional(v.boolean()),
    takeover: v.optional(v.number()),
    /** With `takeover`: the address that attempt held. */
    contractId: v.optional(v.string()),
    after: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.rowId)
    const a = row?.account
    if (!row || !a) return null
    if (args.after !== undefined && a.attempts !== args.after) return null
    const now = Date.now()
    if (args.takeover !== undefined) {
      // Only the attempt a stopped run left: the same address and number,
      // and not one that waits for its sent deploy (its looks go on).
      if (
        a.stage !== 'deploying' ||
        a.attempts !== args.takeover ||
        a.contractId !== args.contractId ||
        a.waitingUntil !== undefined
      )
        return null
    } else {
      if (
        (args.firstOnly || args.inline) &&
        (a.stage !== 'pending' || a.attempts !== 0)
      ) {
        return null
      }
      // An attempt given back once: no request claims the account again.
      if (args.inline && a.givenBack) return null
      const stuck =
        a.stage === 'deploying' && now - a.updatedAt > DEPLOY_LEASE_MS
      if (a.stage !== 'pending' && a.stage !== 'failed' && !stuck) return null
    }
    const user = await ctx.db.get(row.userId)
    if (
      user &&
      isStellarAddressVerified(user, a.network) &&
      user.stellarAddress !== a.contractId
    ) {
      await ctx.db.patch(row._id, {
        account: {
          ...settled(a),
          stage: 'conflict',
          error: WALLET_LINKED,
          retrying: false,
          updatedAt: now,
        },
      })
      await leaveTurn(ctx, a.contractId)
      return null
    }
    const { turn, waited } = await askTurn(ctx, {
      account: 'sponsor',
      ref: a.contractId,
      run: {
        kind: 'deploy',
        rowId: row._id,
        ...(args.takeover !== undefined ? { takeover: args.takeover } : {}),
      },
    })
    if (!turn) {
      // The attempt is to come: no failure, and none left without a retry.
      if (a.stage === 'failed')
        await ctx.db.patch(row._id, {
          account: { ...a, error: undefined, retrying: true, updatedAt: now },
        })
      return null
    }
    const { inlineCheck, ...rest } = settled(a)
    void inlineCheck
    const check = args.inline
      ? await ctx.scheduler.runAfter(
          INLINE_DEPLOY_CHECK_MS,
          internal.passkeyAccountStore.checkInlineDeploy,
          { rowId: row._id, contractId: a.contractId, attempt: a.attempts + 1 }
        )
      : undefined
    await ctx.db.patch(row._id, {
      account: {
        ...rest,
        stage: 'deploying',
        attempts: a.attempts + 1,
        // This attempt is the retry: none is scheduled behind it any more.
        retrying: false,
        ...(check ? { inlineCheck: check } : {}),
        updatedAt: now,
      },
    })
    // Its first gift goes beside it, as for an account that did not wait.
    if (waited) await startReservedGift(ctx, row.userId)
    return {
      credentialId: row.credentialId,
      publicKeyRaw: row.publicKeyRaw,
      salt: a.salt,
      deployer: a.deployer,
      contractId: a.contractId,
      network: a.network,
      attempts: a.attempts + 1,
    }
  },
})

/** Starts the reader's first gift, if one is reserved and not signed. */
async function startReservedGift(ctx: MutationCtx, userId: Id<'users'>) {
  const gift = await ctx.db
    .query('practiceGrants')
    .withIndex('by_user', (q) => q.eq('userId', userId))
    .order('desc')
    .first()
  if (gift?.status !== 'pending' || !gift.beforeDeploy || gift.txHash) return
  await ctx.scheduler.runAfter(0, internal.practice.sendWhenDeployed, {
    grantId: gift._id,
    attempt: 0,
  })
}

/**
 * The safety net of an attempt run inside a reader's request (scheduled by
 * its claim): when that attempt still holds the row, its run stopped before
 * recording an outcome, and a new attempt takes over at once, instead of
 * after the sweep's lease. Otherwise the attempt ended, and its outcome (and
 * retry, if any) stands.
 */
export const checkInlineDeploy = internalMutation({
  args: {
    rowId: v.id('passkeyCredentials'),
    contractId: v.string(),
    attempt: v.number(),
  },
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.rowId)
    const a = held(row, args.contractId, args.attempt)
    // Ended, or waiting for the deploy it sent: its looks go on.
    if (!a || a.waitingUntil !== undefined) return
    await ctx.scheduler.runAfter(0, internal.passkeyDeploy.deploy, {
      rowId: args.rowId,
      takeover: args.attempt,
      contractId: args.contractId,
    })
  },
})

/**
 * Gives back the first attempt that a reader's request claimed and that
 * ended before its deploy was signed (`passkeyDeploy.deployAccount`, when
 * the request was refused or its first wait passed): the row is `pending`
 * with no attempt again, its check is cancelled, and the scheduled first
 * run starts at once. So a refused first ask costs the account no retry
 * delay. Only while that attempt still holds the row, waits for nothing,
 * its claim's check has not run, and no deploy of ours to this address was
 * ever signed: an attempt that signed one is never given back, so one
 * attempt at most signs and sends. Once per account (`givenBack`): no
 * request claims it again, so refused asks never repeat it. If the run
 * scheduled here is lost, the sweep restarts the account past the lease
 * (`sweepStuckDeploys`). False, with
 * nothing changed, otherwise: the attempt's outcome is then recorded as
 * usual.
 */
export const giveBackInline = internalMutation({
  args: { rowId: v.id('passkeyCredentials'), contractId: v.string() },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.rowId)
    const a = held(row, args.contractId, 1)
    if (!a || a.waitingUntil !== undefined) return false
    // Only while the claim's own check has not run: once it ran, it may
    // have scheduled a run that takes this attempt over, and a second run
    // claiming the attempt given back could sign beside it. Read and
    // cancelled in this one mutation, so the check cannot run in between.
    const check = a.inlineCheck ? await ctx.db.system.get(a.inlineCheck) : null
    if (check?.state.kind !== 'pending') return false
    const ours = await ctx.db
      .query('sponsoredCalls')
      .withIndex('by_reader', (q) => q.eq('reader', args.contractId))
      .collect()
    if (ours.some((c) => c.call === 'deploy' && c.txHash !== undefined)) {
      return false
    }
    const { inlineCheck, ...rest } = a
    await ctx.scheduler.cancel(check._id)
    void inlineCheck
    await ctx.db.patch(args.rowId, {
      account: {
        ...rest,
        stage: 'pending',
        attempts: 0,
        givenBack: true,
        updatedAt: Date.now(),
      },
    })
    await ctx.scheduler.runAfter(0, internal.passkeyDeploy.deploy, {
      rowId: args.rowId,
      firstOnly: true,
    })
    return true
  },
})

/**
 * The backup of a waiting attempt's looks (scheduled at its first wait,
 * past its last look): if the attempt still waits, its looks stopped, and
 * one starts now. Otherwise the wait ended, and this does nothing.
 */
export const lookAgain = internalMutation({
  args: {
    rowId: v.id('passkeyCredentials'),
    contractId: v.string(),
    attempt: v.number(),
  },
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.rowId)
    const a = held(row, args.contractId, args.attempt)
    if (!a || a.waitingUntil === undefined) return
    await ctx.scheduler.runAfter(0, internal.passkeyDeploy.look, args)
  },
})

/**
 * What a look at a waited-for deploy needs (`passkeyDeploy.look`): the
 * attempt still holds the row at `contractId` and waits. Null otherwise.
 */
export const waitingTarget = internalQuery({
  args: {
    rowId: v.id('passkeyCredentials'),
    contractId: v.string(),
    attempt: v.number(),
  },
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.rowId)
    const a = held(row, args.contractId, args.attempt)
    if (!row || !a || a.waitingUntil === undefined) return null
    return {
      credentialId: row.credentialId,
      publicKeyRaw: row.publicKeyRaw,
      salt: a.salt,
      deployer: a.deployer,
      contractId: a.contractId,
      network: a.network,
      attempts: a.attempts,
      waitingUntil: a.waitingUntil,
    }
  },
})

/**
 * Restarts deploys that no run will finish (cron):
 *
 * - attempts that died while `deploying`. A row whose attempts reached
 *   `MAX_DEPLOY_ATTEMPTS` is not restarted: it ends `failed`
 *   (`DEPLOY_STUCK`) and waits for the person's retry;
 * - accounts still `pending` past the lease: the one run scheduled for
 *   them (at creation, after a new address, or after a give-back) was lost
 *   before its claim, and nothing else claims a `pending` row. A `pending`
 *   row holds no attempt and no deploy of ours that can still land (a
 *   give-back needs that none was signed). The restart is that same first
 *   run (`firstOnly`): it claims only a row still `pending` with no
 *   attempt, so a row its own late run took meanwhile is left to that run
 *   and its outcome. A younger row is left to its own run. At most
 *   `SWEEP_PENDING_PAGE` a run, oldest first, one ledger apart; none older
 *   than `SWEEP_PENDING_MAX_AGE_MS`;
 * - accounts that `failed` with their practice money already sent to them:
 *   the reader reads that it is on its way, and has nothing to press. One
 *   attempt an hour (`GIFTED_RETRY_MS`), in what the accounts above leave of
 *   the same `SWEEP_PENDING_PAGE`, when the cause can pass (`canPass`).
 *   After `GIFTED_ATTEMPTS`, or a day without an attempt, none.
 */
export const sweepStuckDeploys = internalMutation({
  args: {},
  returns: v.number(),
  handler: async (ctx) => {
    const now = Date.now()
    const rows = await ctx.db
      .query('passkeyCredentials')
      .withIndex('by_deploy_stage', (q) =>
        q
          .eq('account.stage', 'deploying')
          .lt('account.updatedAt', now - DEPLOY_LEASE_MS)
      )
      .take(SWEEP_PAGE)
    let restarted = 0
    for (const row of rows) {
      const a = row.account!
      if (a.attempts >= MAX_DEPLOY_ATTEMPTS) {
        await ctx.db.patch(row._id, {
          account: {
            ...settled(a),
            stage: 'failed',
            error: 'DEPLOY_STUCK',
            // The last attempt died: no retry is left.
            retrying: false,
            updatedAt: now,
          },
        })
        continue
      }
      await ctx.scheduler.runAfter(0, internal.passkeyDeploy.deploy, {
        rowId: row._id,
      })
      restarted++
    }
    const lost = await ctx.db
      .query('passkeyCredentials')
      .withIndex('by_deploy_stage', (q) =>
        q
          .eq('account.stage', 'pending')
          .gt('account.updatedAt', now - SWEEP_PENDING_MAX_AGE_MS)
          .lt('account.updatedAt', now - DEPLOY_LEASE_MS)
      )
      .take(SWEEP_PENDING_PAGE)
    for (const [i, row] of lost.entries()) {
      await ctx.scheduler.runAfter(
        i * SWEEP_PENDING_GAP_MS,
        internal.passkeyDeploy.deploy,
        { rowId: row._id, firstOnly: true }
      )
      restarted++
    }
    let places = SWEEP_PENDING_PAGE - lost.length
    if (!places) return restarted
    const failed = await ctx.db
      .query('passkeyCredentials')
      .withIndex('by_deploy_stage', (q) =>
        q
          .eq('account.stage', 'failed')
          .gt('account.updatedAt', now - GIFTED_MAX_AGE_MS)
          .lt('account.updatedAt', now - GIFTED_RETRY_MS)
      )
      .take(SWEEP_PAGE)
    for (const row of failed) {
      const a = row.account!
      if (!places) break
      if (!sweepTries(a, now)) continue
      const gift = await ctx.db
        .query('practiceGrants')
        .withIndex('by_reader', (q) => q.eq('reader', a.contractId))
        .filter((q) => q.eq(q.field('status'), 'sent'))
        .first()
      if (!gift) continue
      await ctx.scheduler.runAfter(
        (SWEEP_PENDING_PAGE - places--) * SWEEP_PENDING_GAP_MS,
        internal.passkeyDeploy.deploy,
        { rowId: row._id, after: a.attempts }
      )
      restarted++
    }
    return restarted
  },
})

type Row = Doc<'passkeyCredentials'>

/** Records a confirmed creation; the address becomes the user's verified one. */
async function recordDeployed(
  ctx: MutationCtx,
  row: Row,
  birth: {
    txHash: string
    ledger: number
    birthWasmHash?: string
    birthConstructorArgsHash?: string
  }
): Promise<'recorded' | 'address_in_use'> {
  const a = row.account!
  const now = Date.now()
  const user = await ctx.db.get(row.userId)
  // One verified owner per address, as for a linked wallet. Checked before
  // anything is recorded, so the attempt still holds the row to replace it.
  if (user && !isStellarAddressVerified(user, a.network)) {
    const holders = await ctx.db
      .query('users')
      .withIndex('by_stellar_address', (q) =>
        q.eq('stellarAddress', a.contractId)
      )
      .take(50)
    if (
      holders.some(
        (h) => h._id !== user._id && isStellarAddressVerified(h, a.network)
      )
    ) {
      return 'address_in_use'
    }
  }
  await ctx.db.patch(row._id, {
    account: {
      ...settled(a),
      stage: 'deployed',
      creationTransactionHash: birth.txHash,
      creationLedger: birth.ledger,
      birthWasmHash: birth.birthWasmHash,
      birthConstructorArgsHash: birth.birthConstructorArgsHash,
      error: undefined,
      updatedAt: now,
    },
  })
  await leaveTurn(ctx, a.contractId)
  // Never take the address from a wallet. A wallet linked while this
  // account had failed ends the row at its claim (`claimDeploy`), and a link
  // is refused while the row is pending or deploying, so a verified address
  // here is this account's own; it is still never overwritten.
  if (!user || isStellarAddressVerified(user, a.network)) return 'recorded'
  await ctx.db.patch(user._id, {
    stellarAddress: a.contractId,
    stellarAddressVerifiedAt: now,
    stellarAddressVerifiedNetwork: a.network,
    updatedAt: now,
  })
  return 'recorded'
}

async function recordFailed(
  ctx: MutationCtx,
  row: Row,
  f: { stage: 'failed' | 'conflict'; error: string; retry: boolean }
): Promise<void> {
  const a = row.account!
  // A real one was refused for its fee: a first tip waits, for everyone,
  // until the checks find the fee well under its cap again.
  if (f.error === 'SPONSOR_FEE_OVER_CAP') await noteFeeRefused(ctx, 'sponsor')
  const retrying =
    f.stage === 'failed' && f.retry && a.attempts < MAX_DEPLOY_ATTEMPTS
  await ctx.db.patch(row._id, {
    account: {
      ...settled(a),
      stage: f.stage,
      error: f.error.slice(0, 200),
      retrying,
      updatedAt: Date.now(),
    },
  })
  await leaveTurn(ctx, a.contractId)
  if (retrying) {
    // A waited-for deploy that can no longer land: sent again at once.
    const delay =
      f.error === NOT_LANDED
        ? 0
        : RETRY_MS[Math.min(a.attempts - 1, RETRY_MS.length - 1)]!
    await ctx.scheduler.runAfter(delay, internal.passkeyDeploy.deploy, {
      rowId: row._id,
    })
  }
}

/**
 * After a proven conflict, gives the same passkey a new salt (and the
 * sponsor's current key as deployer), so a new address, and schedules its
 * deploy. The old address is recorded in `retired` and never used again.
 * Returns false (the conflict stays) when the passkey has had
 * `MAX_ACCOUNT_ADDRESSES` already, or the conflict is not one that proves
 * the address cannot be this passkey's.
 *
 * Sound because nothing was promised at the old address: `myPasskey` shows
 * an address only once it is deployed, and it never became the user's
 * verified address. Only a grant may have gone there (`passkeyAccountOf`);
 * that gift is the treasury's loss, logged by code here, never the reader's.
 */
async function replace(
  ctx: MutationCtx,
  row: Row,
  r: { salt: string; deployer: string; reason: string }
): Promise<boolean> {
  const a = row.account!
  if (!REPLACEABLE_CONFLICTS.has(r.reason)) return false
  const retired = a.retired ?? []
  if (retired.length + 1 >= MAX_ACCOUNT_ADDRESSES) return false
  if (!/^[0-9a-f]{64}$/.test(r.salt) || /^0+$/.test(r.salt)) return false
  let contractId: string
  try {
    contractId = accountAddress(r.salt, a.network, r.deployer)
  } catch {
    return false
  }
  const used = new Set([a.contractId, ...retired.map((x) => x.contractId)])
  if (used.has(contractId)) return false
  const now = Date.now()
  await ctx.db.patch(row._id, {
    account: {
      contractId,
      salt: r.salt,
      deployer: r.deployer,
      network: a.network,
      stage: 'pending',
      attempts: 0,
      retired: [
        ...retired,
        {
          contractId: a.contractId,
          salt: a.salt,
          deployer: a.deployer,
          reason: r.reason,
          at: now,
        },
      ],
      updatedAt: now,
    },
  })
  await leaveTurn(ctx, a.contractId)
  console.warn('[passkeyAccount] PASSKEY_ADDRESS_REPLACED')
  await ctx.scheduler.runAfter(0, internal.passkeyDeploy.deploy, {
    rowId: row._id,
    firstOnly: true,
  })
  return true
}

export const markDeployed = internalMutation({
  args: {
    rowId: v.id('passkeyCredentials'),
    contractId: v.string(),
    /** The attempt's number, from its claim. */
    attempt: v.number(),
    txHash: v.string(),
    ledger: v.number(),
    birthWasmHash: v.optional(v.string()),
    birthConstructorArgsHash: v.optional(v.string()),
  },
  returns: v.union(
    v.literal('recorded'),
    v.literal('address_in_use'),
    v.literal('stale')
  ),
  handler: async (ctx, { rowId, contractId, attempt, ...birth }) => {
    const row = await ctx.db.get(rowId)
    if (!row || !held(row, contractId, attempt)) return 'stale' as const
    return recordDeployed(ctx, row, birth)
  },
})

export const markFailed = internalMutation({
  args: {
    rowId: v.id('passkeyCredentials'),
    contractId: v.string(),
    /** The attempt's number, from its claim. */
    attempt: v.number(),
    stage: v.union(v.literal('failed'), v.literal('conflict')),
    error: v.string(),
    retry: v.boolean(),
  },
  returns: v.boolean(),
  handler: async (ctx, { rowId, contractId, attempt, ...f }) => {
    const row = await ctx.db.get(rowId)
    if (!row || !held(row, contractId, attempt)) return false
    await recordFailed(ctx, row, f)
    return true
  },
})

/** `replace` for the attempt that holds the row at `contractId`. */
export const replaceAddress = internalMutation({
  args: {
    rowId: v.id('passkeyCredentials'),
    contractId: v.string(),
    /** The attempt's number, from its claim. */
    attempt: v.number(),
    salt: v.string(),
    deployer: v.string(),
    reason: v.string(),
  },
  returns: v.boolean(),
  handler: async (ctx, { rowId, contractId, attempt, ...r }) => {
    const row = await ctx.db.get(rowId)
    if (!row || !held(row, contractId, attempt)) return false
    return replace(ctx, row, r)
  },
})

/**
 * The sponsor's own deploy transactions for an address, from the hashes it
 * stored before sending, newest first.
 */
export const ourDeploys = internalQuery({
  args: { contractId: v.string() },
  handler: async (ctx, args) => {
    const rows = await ctx.db
      .query('sponsoredCalls')
      .withIndex('by_reader', (q) => q.eq('reader', args.contractId))
      .order('desc')
      .take(OUR_DEPLOYS)
    return rows
      .filter((r) => r.call === 'deploy' && r.txHash)
      .map((r) => ({
        txHash: r.txHash!,
        status: r.status,
        maxTime: r.maxTime ?? null,
      }))
  },
})

/** The signed-in person asks to try their account's setup again. */
export const retryMyAccount = mutation({
  args: {},
  returns: v.boolean(),
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx)
    if (!userId) {
      throw new ConvexError({
        code: 'NOT_SIGNED_IN',
        message: 'Sign in first.',
      })
    }
    const row = await originalCredential(ctx, userId)
    if (!row?.account || row.account.stage !== 'failed') return false
    const limit = await consumeFixedWindow(
      ctx,
      `passkey-deploy-retry:${userId}`,
      5,
      60 * 60_000
    )
    if (!limit.ok) return false
    // The gift is asked for right after this: it waits for the new attempt,
    // and is not refused for what stopped the last one. The network can be
    // cheap again. Any other cause stays on the row, for `passkeyAccountOf`.
    const { error } = row.account
    await ctx.db.patch(row._id, {
      account: {
        ...row.account,
        error: error === 'SPONSOR_FEE_OVER_CAP' ? undefined : error,
        retrying: true,
        updatedAt: Date.now(),
      },
    })
    await ctx.scheduler.runAfter(0, internal.passkeyDeploy.deploy, {
      rowId: row._id,
    })
    return true
  },
})

const outcomeValidator = v.union(
  v.object({
    kind: v.literal('deployed'),
    txHash: v.string(),
    ledger: v.number(),
    birthWasmHash: v.string(),
    birthConstructorArgsHash: v.string(),
  }),
  v.object({ kind: v.literal('conflict'), reason: v.string() }),
  v.object({
    kind: v.literal('failed'),
    error: v.string(),
    retry: v.boolean(),
  }),
  v.object({ kind: v.literal('waiting'), until: v.number() })
)

/**
 * Applies one attempt's outcome, in one mutation, for the attempt that holds
 * the row at `contractId` (a stale attempt changes nothing):
 * - deployed: recorded, and the address becomes the user's verified address;
 *   if another user already holds it verified, it is treated as the
 *   `address_in_use` conflict below;
 * - a replaceable conflict: a new salt (`salt`, chosen by the action) and the
 *   sponsor's current key (`deployer`) give a new address, at most
 *   `MAX_ACCOUNT_ADDRESSES` in all;
 * - anything else: `conflict` or `failed`, with a retry when it can help.
 */
export const finishDeploy = internalMutation({
  args: {
    rowId: v.id('passkeyCredentials'),
    contractId: v.string(),
    /** The attempt's number, from its claim. */
    attempt: v.number(),
    outcome: outcomeValidator,
    salt: v.string(),
    deployer: v.union(v.string(), v.null()),
  },
  returns: v.union(
    v.literal('deployed'),
    v.literal('replaced'),
    v.literal('conflict'),
    v.literal('failed'),
    v.literal('waiting'),
    v.literal('stale')
  ),
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.rowId)
    const a = row && held(row, args.contractId, args.attempt)
    if (!row || !a) return 'stale' as const
    let outcome = args.outcome
    if (outcome.kind === 'waiting') {
      // The row stays held at this attempt, with no run: the looks read
      // the deploy's result, send nothing, and count no attempt.
      const now = Date.now()
      const at = {
        rowId: row._id,
        contractId: a.contractId,
        attempt: a.attempts,
      }
      await ctx.db.patch(row._id, {
        account: { ...a, waitingUntil: outcome.until, updatedAt: now },
      })
      await ctx.scheduler.runAfter(
        nextLookMs(outcome.until, now),
        internal.passkeyDeploy.look,
        at
      )
      if (a.waitingUntil === undefined) {
        // The first wait of this attempt: one backup, should a look die.
        await ctx.scheduler.runAfter(
          Math.max(0, outcome.until + LOOK_MARGIN_MS - now) + BACKUP_LOOK_MS,
          internal.passkeyAccountStore.lookAgain,
          at
        )
      }
      return 'waiting' as const
    }
    if (outcome.kind === 'deployed') {
      const recorded = await recordDeployed(ctx, row, outcome)
      if (recorded === 'recorded') return 'deployed' as const
      outcome = { kind: 'conflict', reason: 'address_in_use' }
    }
    if (outcome.kind === 'conflict' && args.deployer) {
      const replaced = await replace(ctx, row, {
        salt: args.salt,
        deployer: args.deployer,
        reason: outcome.reason,
      })
      if (replaced) return 'replaced' as const
    }
    const error = outcome.kind === 'conflict' ? outcome.reason : outcome.error
    console.warn('[passkeyDeploy] not deployed', { code: error })
    await recordFailed(ctx, row, {
      stage: outcome.kind === 'conflict' ? 'conflict' : 'failed',
      error,
      retry: outcome.kind === 'failed' && outcome.retry,
    })
    return outcome.kind === 'conflict'
      ? ('conflict' as const)
      : ('failed' as const)
  },
})

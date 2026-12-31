/**
 * The reader's balance. One reactive query keyed by
 * the signed-in user, not by a connected wallet: the screens and the tip
 * control read the balance, its limits, this reader's registered devices and
 * the ledger clock from here, so nothing waits for a wallet to load.
 *
 * Figures come from the tab ledger (`convex/lib/chain/tabLedger.ts`) and are
 * explained in `convex/lib/moneyViews.ts` (invariants M1 to M4). Tips are
 * still accepted by `tabs.prepareTip` and `tabs.submitTip`.
 */
import { v } from 'convex/values'
import type { Doc, Id } from './_generated/dataModel'
import { query, type QueryCtx } from './_generated/server'
import { readChainEnv } from './lib/chain/env'
import { practiceConfig } from './lib/practiceConfig'
import { firstTipAgain } from './practiceOffer'
import { openingOf } from './passkeyAccountStore'
import { liveSavedTip } from './lib/chain/savedReader'
import { savedTipsEnabled } from './lib/chain/savedTip'
import {
  practiceHistory,
  refillOffer,
  utcDay,
  type RefillOffer,
} from './practiceStore'
import { cachedChainConfig, tabStateClock } from './lib/chain/tabReadiness'
import {
  accountGuardByUser,
  backupClosedStatus,
  isKeyCut,
} from './lib/passkey/backupCut'
import { originalCredential } from './lib/passkey/accountOf'
import {
  countedOn,
  cursorLedger,
  markedLedger,
  nearAnEnd,
  type LedgerView,
} from './lib/chain/ledgerMark'
import {
  ACCEPT_MARGIN_LEDGERS,
  listedKeys,
  maxCentsWithin,
  potsOf,
  practiceCentsLeft,
  readerSpendable,
  reservedOf,
  TAB_PRICE_MAX_AGE_MS,
  tabAccountForReader,
  tabLimits,
} from './lib/chain/tabLedger'
import {
  cachedPrice,
  caller,
  centsFromBaseUnits,
  minimumTipCents,
  settlementExpectation,
} from './lib/moneyViews'
import { articleTipPayee } from './lib/articleTips'
import { liveIdentity } from './lib/liveSession'
import { presentRevision } from './lib/chain/tipRevision'

/** The tip a single tap sends, in US cents. */
export const DEFAULT_TIP_CENTS = 100
/** The largest amount the quick choices beside the tip button offer. */
export const QUICK_TIP_MAX_CENTS = 500
/** Accepted tips whose `requestId` the session lists, newest first. */
export const RECENT_REQUESTS = 20

/** The ledger a page counts on from: one the event job read, never a guess. */
const clockOf = (view: LedgerView | null) =>
  view && { sequence: view.sequence, closedAt: view.closedAt }

/**
 * Practice money for this reader:
 * - `started`: the first grant was sent (a `session` grant row), or the
 *   index holds one of the reader's keys as granted. It stays true after
 *   the gift is spent: neither the row nor the key's mark is ever undone.
 * - `grantsOn`: practice money is on for this deployment (`practiceConfig`
 *   holds: testnet, `PRACTICE_GRANTS_ENABLED`, valid settings). False
 *   exactly when a grant is refused for that reason; readiness, the price
 *   and the budgets are checked by the grant itself.
 * - `grantWaiting`: a money grant still needs its record or index entry.
 * - `giftCents`: one configured testnet gift.
 * - `refillKeyId`, `refillFor`: practice money again. Present only when a
 *   press would be given now (`practiceStore.refillOffer`): the reader has
 *   less than one gift, and the budgets, the reader's caps and the Tab's
 *   own limits hold one more. The phone holding `refillKeyId` offers it,
 *   and echoes `refillFor` on that press and its retries. Neither field
 *   signs a tip.
 * - `refillNew`: the same, for a phone that does not hold `refillKeyId`. Its
 *   press echoes `refillNew.refillFor` and brings a new device key, the same
 *   one on a retry. That needs a passkey sign-in of the last ten minutes:
 *   this session's lasts until `signedInUntil` (ms), null when it has none.
 *
 * - `opening`: the reader's passkey account did not open, and whether it is
 *   still tried (`openingOf`), for `unopened`: their passkey's row, given only
 *   while they have no verified address. `waits` while their first tip is
 *   saved: the account opens for that tip, when the network costs less, and
 *   no other try counts. Every browser of theirs hears it, also one that has
 *   not heard of the tip: no wallet's money can go to an account that is not
 *   open.
 *
 * Only the signed-in reader's own grants are read; `grantsOn` tells the
 * reader only what their own grant would answer (`PRACTICE_PAUSED` or
 * `PRACTICE_CONFIG_INVALID` exactly when it is false).
 */
async function practiceStatus(
  ctx: QueryCtx,
  userId: Id<'users'>,
  open?: {
    account: Doc<'tabAccounts'>
    keys: Array<{ granted?: boolean }>
    practiceCents: number | null
    sessionId: Id<'authSessions'> | null
    passphrase: string
    ledger: LedgerView | null
    backupClosed?: boolean
  },
  unopened?: { row: Doc<'passkeyCredentials'>; network: string }
): Promise<
  {
    started: boolean
    grantsOn: boolean
    grantWaiting: boolean
    giftCents?: number
    /** Set by `session` only. */
    first?: string
    /** Set by `session` only: the reader's passkey account did not open. */
    opening?: 'soon' | 'trying' | 'ended' | 'waits'
  } & RefillOffer
> {
  const now = Date.now()
  const grants = await ctx.db
    .query('practiceGrants')
    .withIndex('by_user', (q) => q.eq('userId', userId))
    .collect()
  const history = await practiceHistory(grants, utcDay(now))
  const started = history.started || !!open?.keys.some((k) => k.granted)
  const grantWaiting = history.grantWaiting
  const opening =
    unopened &&
    (await openingOf(ctx, unopened.row, {
      network: unopened.network,
      gifted: grants.some(
        (g) =>
          g.status === 'sent' && g.reader === unopened.row.account?.contractId
      ),
      now,
    }))
  const waits =
    !!opening &&
    savedTipsEnabled() &&
    (await liveSavedTip(ctx, userId, now)) !== null
  const account = opening
    ? { opening: waits ? ('waits' as const) : opening }
    : {}
  let cfg: ReturnType<typeof practiceConfig>
  try {
    cfg = practiceConfig(process.env)
  } catch {
    return { started, grantsOn: false, grantWaiting, ...account }
  }
  const offer =
    open && !open.backupClosed && open.practiceCents !== null
      ? await refillOffer(ctx, {
          account: open.account,
          grants,
          history,
          left: open.practiceCents,
          cfg,
          sessionId: open.sessionId,
          passphrase: open.passphrase,
          ledger:
            open.ledger && !open.ledger.stopped
              ? countedOn(open.ledger, now)
              : null,
          now,
        })
      : null
  return {
    started,
    grantsOn: true,
    grantWaiting,
    giftCents: cfg.giftCents,
    ...account,
    ...offer,
  }
}

/**
 * The cached price when prepare would still price a tip with it (younger
 * than `TAB_PRICE_MAX_AGE_MS`), else null: a limit is never stated from a
 * price that no tip can use.
 */
function priceForTips(
  price: { usd: number; at: number } | null
): { usd: number; at: number } | null {
  return price && Date.now() - price.at <= TAB_PRICE_MAX_AGE_MS ? price : null
}

/**
 * Whether no new price has come for 15 minutes, while this one still counts.
 * Such an answer must be given again once the price is too old. A price comes
 * each 5 minutes, and an open page is asked again at least each 10, so it is
 * asked in time and then each minute.
 */
const priceEndsSoon = (price: { at: number } | null): boolean =>
  price !== null && Date.now() - price.at >= TAB_PRICE_MAX_AGE_MS / 2

/**
 * The signed-in reader's balance, or null when signed out.
 *
 * - `status`: `none` (no verified address or no balance yet), `open`, or
 *   `closing` (a withdrawal is pending; no new tips).
 * - `withdrawUnlockLedger`: only while `closing`, the ledger at which the
 *   withdrawal unlocks (null if the index has none).
 * - `availableCents`: what a tip can use now (M2), at the cached price.
 *   `pendingCents`: accepted tips not yet paid on chain, at their own cents.
 * - `recentRequestIds`: the newest accepted tips' request ids, so the client
 *   drops an optimistic tip from this same snapshot, never counting it twice.
 * - `practice`: `started` (the first grant was sent, or a granted key is
 *   indexed; true after it is spent), `grantsOn` (practice money is on) and
 *   `grantWaiting` (a daily grant would wait for the index now), as
 *   `practiceStatus` defines them. `first`: only for a passkey account that
 *   never had a gift or a balance, while a first gift would be given: its
 *   passkey. The first tip may start again (`firstTipAgain`). With no
 *   `accountAddress` beside it, the account did not open yet. `opening`: only
 *   for a passkey account that did not open (`openingOf`).
 * - `ledger`: a ledger the event job read and when, for device-key expiry
 *   without a Stellar RPC read. The client counts on from it. It is up to
 *   about ten minutes old, and about one near a key's end, an unlock or the
 *   end of an old price (`convex/lib/chain/ledgerMark.ts`).
 * - `settlement`: whether settlement is on and how long it normally takes,
 *   and `tabReady`, `tabStateReadAt` and `tabStateMaxSilenceMs`
 *   (`tabStateClock`): tab tips, opening and top-ups are accepted only while
 *   `tabReady` holds and the client's clock is within the limit of the read.
 * - `sessionId`: the auth session this answer is for. With `userId` it is
 *   the pair the client binds these figures to, and shows them only while
 *   the browser's session token names the same pair.
 */
export const session = query({
  args: {},
  handler: async (ctx) => {
    const me = await caller(ctx)
    if (!me) return null
    const { chain } = me
    const price = await cachedPrice(ctx)
    // With the Tab state's read time and the clock limit, so the screens say
    // tips are paused once it passes, by their own clock (no clock here).
    const settlement = {
      ...settlementExpectation(),
      ...tabStateClock(process.env, await cachedChainConfig(ctx)),
    }
    const marked = await markedLedger(ctx, chain)
    const sessionId = me.sessionId
    const base = {
      userId: me.userId,
      sessionId,
      accountAddress: me.address,
      network: 'testnet' as const,
      wallet: me.address
        ? {
            address: me.address,
            verifiedAt: me.user.stellarAddressVerifiedAt ?? 0,
          }
        : null,
      prices: price ? [{ token: 'xlm', usd: price.usd, at: price.at }] : [],
      /** Prepare refuses a price older than this (from `prices[].at`). */
      priceMaxAgeMs: TAB_PRICE_MAX_AGE_MS,
      ledger: clockOf(marked),
      settlement,
      /** This server compares a press with the reader's number (`tipRevision`
       * below). A page that does not read this asks for no number and
       * prepares no tip: an earlier release has neither. */
      comparesTips: true as const,
    }
    const account =
      me.address && chain.tabContractId
        ? await tabAccountForReader(ctx, {
            readerAddress: me.address,
            tabContractId: chain.tabContractId,
            chainEpoch: chain.chainEpoch,
          })
        : null
    const guard = me.address ? await accountGuardByUser(ctx, me.userId) : null
    const backupClosed = await backupClosedStatus(ctx, guard)
    if (
      !account ||
      account.userId !== me.userId ||
      account.status === 'CLOSED'
    ) {
      // Only a reader with no address can wait for a passkey account.
      const original = me.address
        ? null
        : await originalCredential(ctx, me.userId)
      const practice = await practiceStatus(
        ctx,
        me.userId,
        undefined,
        original ? { row: original, network: chain.passphrase } : undefined
      )
      // Only an account that never had a balance or a gift, and waits for none.
      // Skip offering a first gift while passkey recovery/drift has closed intake.
      const first =
        chain.tabContractId &&
        !account &&
        !backupClosed &&
        practice.grantsOn &&
        !practice.started &&
        !practice.grantWaiting
          ? await firstTipAgain(ctx, {
              userId: me.userId,
              address: me.address,
              original,
              passphrase: chain.passphrase,
              now: Date.now(),
            })
          : null
      return {
        ...base,
        ...(backupClosed ? { backupClosed } : {}),
        status: 'none' as const,
        tokens: [],
        availableCents: 0,
        pendingCents: 0,
        limits: null,
        devices: [],
        recentRequestIds: [] as string[],
        onChain: false,
        practice: { ...practice, ...(first ? { first } : {}) },
      }
    }

    // The one definition of spendable (it can be negative: shown as 0).
    const spendable = readerSpendable(account)
    const available = spendable > BigInt(0) ? spendable : BigInt(0)
    const availableCents = price ? centsFromBaseUnits(available, price.usd) : 0
    // Two pots, each less what its own accepted tips still owe: the gift (a
    // granted key spends it, and nothing else) and own money (every other
    // key). The same figures the tip check uses.
    const pots = await potsOf(ctx, account)
    const pot = (n: bigint) => {
      const units = n > BigInt(0) ? n : BigInt(0)
      return {
        available: units.toString(),
        availableCents: price ? centsFromBaseUnits(units, price.usd) : 0,
        converted: true,
      }
    }
    // Practice money is counted in cents: the exact figure, never converted.
    const practiceCents = await practiceCentsLeft(ctx, me.userId)
    const giftPot =
      practiceCents === null
        ? pot(pots.gift)
        : {
            available: (pots.gift > BigInt(0)
              ? pots.gift
              : BigInt(0)
            ).toString(),
            availableCents: practiceCents,
            converted: false,
          }
    // A running figure kept with each receipt's state, never a scan.
    const pendingCents = account.reservedCents ?? 0

    // The newest accepted tips' request ids: one page, not a total.
    const newest = await ctx.db
      .query('tabReceipts')
      .withIndex('by_account_accepted', (q) =>
        q.eq('tabAccountId', account._id)
      )
      .order('desc')
      .take(RECENT_REQUESTS)
    const recentRequestIds: string[] = []
    for (const receipt of newest) {
      const requestId =
        receipt.requestId ??
        ((await ctx.db.get(receipt.tipRowId)) as { requestId?: string } | null)
          ?.requestId
      if (requestId) recentRequestIds.push(requestId)
    }

    const config = await ctx.db
      .query('chainConfig')
      .withIndex('by_network', (q) => q.eq('network', chain.network))
      .first()
    const minTip =
      config && config.chainEpoch === chain.chainEpoch && config.minTip
        ? BigInt(config.minTip)
        : null
    let limits = null
    // Limits only from a price prepare would still use. Time passing does not
    // run a query again: `priceEndsSoon` below sees to that.
    const tipPrice = priceForTips(price)
    try {
      const l = tabLimits(process.env, tipPrice ? tipPrice.usd : null)
      limits = tipPrice
        ? {
            perTipCents: maxCentsWithin(l.tipMax, tipPrice.usd),
            dailyCents: maxCentsWithin(l.dailyLimit, tipPrice.usd),
            acceptedDay: account.acceptedDay,
            acceptedTodayCents:
              account.acceptedTodayCents ??
              centsFromBaseUnits(BigInt(account.acceptedToday), tipPrice.usd),
            minTipCents: minTip ? minimumTipCents(minTip, tipPrice.usd) : null,
            quickTipMaxCents: QUICK_TIP_MAX_CENTS,
            defaultTipCents: DEFAULT_TIP_CENTS,
          }
        : null
    } catch {
      limits = null
    }

    const keys = await listedKeys(ctx, account._id, marked?.sequence ?? null)
    const minKeyId = guard?.minKeyId ?? null
    // A closing balance's unlock ledger, the value `tabs.getMyTab` gives:
    // with `ledger`, the client estimates the day it unlocks. Present only
    // while closing, so an open answer is unchanged.
    const unlock: { withdrawUnlockLedger?: number | null } =
      account.status === 'CLOSING'
        ? { withdrawUnlockLedger: account.withdrawUnlockLedger ?? null }
        : {}
    // Close to one of these the minute counts, so the job's own row is read:
    // a key's last day of new tips, its end, the unlock, and the moment the
    // price is too old for the limits above.
    const ends = [
      ...keys
        .filter((k) => !k.revoked && !isKeyCut(k.keyId, minKeyId))
        .flatMap((k) => [
          k.validUntilLedger - ACCEPT_MARGIN_LEDGERS,
          k.validUntilLedger,
        ]),
      ...(typeof unlock.withdrawUnlockLedger === 'number'
        ? [unlock.withdrawUnlockLedger]
        : []),
    ]
    const ledger =
      marked && (priceEndsSoon(tipPrice) || nearAnEnd(marked, ends, Date.now()))
        ? await cursorLedger(ctx, chain)
        : marked

    return {
      ...base,
      ...(backupClosed ? { backupClosed } : {}),
      ledger: clockOf(ledger),
      ...unlock,
      status:
        account.status === 'CLOSING' ? ('closing' as const) : ('open' as const),
      tokens: [
        {
          token: 'xlm',
          contractId: chain.tokenContractId ?? '',
          confirmed: account.confirmedBalance,
          // Accepted and unsettled, plus settled but not yet debited.
          outstanding: reservedOf(account).toString(),
          available: available.toString(),
          availableCents,
          /** Unspent gift in `confirmed`; "0" when none. */
          gift: account.gift ?? '0',
          pots: { gift: giftPot, own: pot(pots.own) },
        },
      ],
      availableCents,
      pendingCents,
      limits,
      devices: keys.map((k) => ({
        keyId: k.keyId,
        publicKey: k.publicKey ?? null,
        validUntilLedger: k.validUntilLedger,
        revoked: k.revoked || isKeyCut(k.keyId, minKeyId),
        /** Registered by a grantor: it spends the gift only. */
        granted: k.granted === true,
      })),
      recentRequestIds,
      // False while the account exists only because an open was prepared.
      onChain:
        account.balanceEventId !== undefined ||
        account.statusEventId !== undefined,
      practice: await practiceStatus(ctx, me.userId, {
        account,
        keys,
        practiceCents,
        sessionId,
        passphrase: chain.passphrase,
        ledger,
        backupClosed: backupClosed !== null,
      }),
    }
  },
})

/**
 * The number a press is compared with (`tabs.prepareTip`), for the pair it is
 * for, as in `session`. A read of its own: every tip changes the number twice,
 * and a change sends all that a read holds to each open page again.
 */
export const tipRevision = query({
  args: {},
  handler: async (ctx) => {
    const me = await liveIdentity(ctx)
    if (!me) return null
    const { revision } = await presentRevision(ctx, me.userId)
    return { ...me, revision }
  },
})

/**
 * Whether the signed-in reader can tip this article from the balance, and
 * if not, why: the checks of acceptance that depend on the article only
 * (`tabLedger.checkTabTip`). Prepare still decides.
 */
export const tipContext = query({
  args: { articleId: v.id('articles') },
  handler: async (ctx, args) => {
    const me = await caller(ctx)
    const article = await ctx.db.get(args.articleId)
    const no = (reason: string, ownArticle = false) => ({
      tippable: false,
      reason,
      ownArticle,
    })
    if (!article) return no('not-tippable')
    if (me && article.authorId === me.userId) return no('own-article', true)
    const chain = me?.chain ?? readChainEnv()
    const tips = await articleTipPayee(ctx, article, chain)
    if ('refusal' in tips) return no(tips.refusal)
    if (me?.address && me.address === tips.payee) return no('own-article', true)
    return { tippable: true, reason: null, ownArticle: false }
  },
})

/** How many request ids `acceptedRequests` looks up in one call. */
export const ACCEPTED_LOOKUP_MAX = 50

/**
 * Which of these request ids (a device's unanswered tips, at most
 * `ACCEPTED_LOOKUP_MAX`) the server accepted for this reader. The session
 * lists only the newest accepted ids; this answers for the device's own
 * tips at any position, so an accepted tip never stays "Sending" or
 * reserved twice because other tips were accepted after it.
 */
export const acceptedRequests = query({
  args: { requestIds: v.array(v.string()) },
  handler: async (ctx, args) => {
    const me = await caller(ctx)
    if (!me?.address || !me.chain.tabContractId) return []
    const account = await tabAccountForReader(ctx, {
      readerAddress: me.address,
      tabContractId: me.chain.tabContractId,
      chainEpoch: me.chain.chainEpoch,
    })
    if (!account || account.userId !== me.userId) return []
    const accepted: string[] = []
    for (const requestId of args.requestIds.slice(0, ACCEPTED_LOOKUP_MAX)) {
      const receipt = await ctx.db
        .query('tabReceipts')
        .withIndex('by_request', (q) => q.eq('requestId', requestId))
        .first()
      if (receipt?.tabAccountId === account._id) accepted.push(requestId)
    }
    return accepted
  },
})

/** How many stored events of one transaction `depositReceipt` reads. */
const RECEIPT_EVENTS_MAX = 20

/**
 * The signed-in reader's own deposit, by the transaction that made it, once
 * the index has applied it to their balance: the wallet it came from and
 * the amount in stroops. Null until then, and always for a transaction that
 * is not a deposit into this network's Tab by the reader's verified wallet.
 * The Add money sheet finishes on this, never on a change of the balance:
 * another deposit, a tip or a different reader moves the balance too.
 */
export const depositReceipt = query({
  args: { txHash: v.string() },
  handler: async (ctx, args) => {
    const me = await caller(ctx)
    if (!me?.address || !me.chain.tabContractId) return null
    const { chain } = me
    const account = await tabAccountForReader(ctx, {
      readerAddress: me.address,
      tabContractId: me.chain.tabContractId,
      chainEpoch: chain.chainEpoch,
    })
    if (!account || account.userId !== me.userId) return null
    const events = await ctx.db
      .query('chainEvents')
      .withIndex('by_tx', (q) => q.eq('txHash', args.txHash))
      .take(RECEIPT_EVENTS_MAX)
    for (const event of events) {
      if (
        event.type !== 'deposited' ||
        event.handled !== 'done' ||
        event.network !== chain.network ||
        event.chainEpoch !== chain.chainEpoch ||
        event.contractId !== chain.tabContractId ||
        event.topics[1] !== me.address
      )
        continue
      const amount = (event.data as { amount?: unknown } | null)?.amount
      if (typeof amount !== 'string' || !/^[0-9]+$/.test(amount)) continue
      return { txHash: event.txHash, address: me.address, amount }
    }
    return null
  },
})

/**
 * The amounts a tip can take, from public data only (the minimum tip, the
 * per-tip cap and the current price): what a signed-out visitor's tip
 * button states. No balance, no daily remainder, no account. Null when
 * tips are not set up or no price younger than prepare's limit is cached.
 */
export const publicTipTerms = query({
  args: {},
  handler: async (ctx) => {
    const chain = readChainEnv()
    if (!chain.tabContractId) return null
    // Only a price prepare would still use (see `session`).
    const price = priceForTips(await cachedPrice(ctx))
    if (!price) return null
    const config = await ctx.db
      .query('chainConfig')
      .withIndex('by_network', (q) => q.eq('network', chain.network))
      .first()
    const minTip =
      config && config.chainEpoch === chain.chainEpoch && config.minTip
        ? BigInt(config.minTip)
        : null
    try {
      return {
        perTipCents: maxCentsWithin(
          tabLimits(process.env, price.usd).tipMax,
          price.usd
        ),
        minTipCents: minTip ? minimumTipCents(minTip, price.usd) : null,
        quickTipMaxCents: QUICK_TIP_MAX_CENTS,
        defaultTipCents: DEFAULT_TIP_CENTS,
        priceUsd: price.usd,
        priceAt: price.at,
        priceMaxAgeMs: TAB_PRICE_MAX_AGE_MS,
      }
    } catch {
      return null
    }
  },
})

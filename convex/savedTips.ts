/**
 * A newcomer's first tip while the network costs too much: signed now, kept
 * at most seven days, and sent when a first gift is within Quilltip's fee
 * caps again.
 *
 * 1. `save` (signed in with a fresh passkey, on the page): fixes the receipt
 *    of a fresh account (key 0, seq 1, cumulative before 0) at today's price
 *    and stores it `unsigned`, for ten minutes. Only while the way is open
 *    (`lib/savedOffer.ts`).
 * 2. `sign`: the page signs that receipt with its device key. The signature
 *    is verified over the payload recomputed here, and the tip is `saved`.
 * 3. `pass` (every five minutes) and `startNext`: end the tips that may no
 *    longer be sent, and start one run at a time for the next one, while the
 *    fees are within their caps and the saved tips' share of the day has room
 *    (`lib/savedShare.ts`).
 * 4. `practice.sendSaved` (the run): makes the account if it is not there,
 *    gives the first gift, then `accept`, step by step (`step`), with every
 *    check of `lib/chain/savedChecks.ts` before each one.
 * 5. `drop`: the reader takes it back. `seen`: the reader read how it ended;
 *    where it was sent, a press from before that makes no tip any more.
 *    `signedOut`: the browser that saved it signed out, and says so with no
 *    sign-in, for a sign-out that the server never heard of.
 *
 * What is sent is exactly what the reader signed: the same article, writer
 * and amount, or nothing. A tip ends unsent, with its reason, when any of
 * that changed, when the reader signed out or turned quick tips off, and
 * after seven days. The signature is deleted in the write that ends it.
 *
 * Until `accept`, a saved tip has no `tips` row, no count, no writer screen
 * and no settlement candidate.
 *
 * Off unless `FIRST_TIP_SAVED_ENABLED=true` (`savedTipsEnabled`). While off,
 * nothing is saved, signed or sent, and `pass` ends what still waits.
 */
import { getAuthSessionId, getAuthUserId } from './lib/liveSession'
import { ConvexError, v } from 'convex/values'
import { StrKey } from '@stellar/stellar-sdk'
import { internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import {
  internalMutation,
  internalQuery,
  mutation,
  query,
  type QueryCtx,
} from './_generated/server'
import { currentAnchor } from './chain/articles'
import { notFirstTip } from './firstTips'
import { creditOf } from './lib/articleCredit'
import { requireProtectedKey } from './lib/chain/keyProtection'
import { isHexOfLength, newClientRefHex } from './lib/chain/ids'
import { verifyEd25519 } from './lib/chain/voucher'
import { highlightValidator } from './lib/chain/tipArgs'
import {
  cachedChainConfig,
  tabReadyForOperation,
} from './lib/chain/tabReadiness'
import { requestSettlement } from './lib/chain/settleSchedule'
import {
  centsToStroops,
  checkTipArticle,
  isToldAsSent,
  newTipsPaused,
  otherTipsOf,
  prepareTabTip,
  requireTabChain,
  submitTabTip,
  tabAccountForReader,
  tabError,
  tabLimits,
  tipPassage,
  tipRowByRequest,
  validRequestId,
} from './lib/chain/tabLedger'
import {
  HELD_KEY_ID,
  HELD_SEQ,
  HELD_TIP_CENTS,
  heldPayload,
  heldReceipt,
  liveHoldOf,
} from './lib/chain/firstTipHold'
import {
  LAST_START_MS,
  RUN_MS,
  SAVED_DAYS,
  SAVED_LIFE_MS,
  SAVES_PER_DAY,
  UNSIGNED_LIFE_MS,
  endSavedTip,
  isSavedChoice,
  isSavedTipId,
  isWaiting,
  retryDelayMs,
  savedTipsEnabled,
  savedTipsOf,
  toldTipOf,
  type SavedEndReason,
  type SavedRow,
} from './lib/chain/savedTip'
import {
  callerOf,
  changeRevision,
  isPresentId,
  oldId,
  presentRevision,
  textOfId,
  whyUnknown,
  type WhyUnknown,
} from './lib/chain/tipRevision'
import { checkSavedTip } from './lib/chain/savedChecks'
import { readerEnded, settledSavedTip } from './lib/chain/savedReader'
import { firstGate, localDeployment } from './lib/practiceConnection'
import { openGate } from './lib/passkey/callerGate'
import { CREDITED_PAYEE } from './lib/creditedPayee'
import { consumeFixedWindow } from './lib/fixedWindowLimit'
import { forAccountArg, requireForAccount } from './lib/forAccount'
import { originalCredential, passkeyAccountOf } from './lib/passkey/accountOf'
import {
  passkeyConsent,
  passkeySessionCredential,
} from './lib/passkey/sessionCredential'
import { practiceConfig } from './lib/practiceConfig'
import { tokensFor } from './lib/practiceTokens'
import { savedOffer } from './lib/savedOffer'
import { savedGiftHasRoom, waitingTips } from './lib/savedShare'
import { SIGN_IN_AGAIN } from './lib/signInAgain'
import { verifiedStellarAddress } from './lib/walletVerification'
import { DEPLOY_LEASE_MS, retryToCome } from './passkeyAccountStore'
import { offerFor, started } from './practiceOffer'
import { openAlerts, utcDay } from './practiceStore'
import { signerReadinessRows } from './sponsorStore'
import { cachedXlmPrice } from './xlmPrice'

const DAY_MS = 24 * 60 * 60_000
/** Unsigned tips ended in one pass. */
const UNSIGNED_PAGE = 50

function savedError(code: string, message: string): never {
  throw new ConvexError({ code, message })
}

/** One coded refusal for every caller while the switch is off. */
function requireOn(): void {
  if (!savedTipsEnabled())
    savedError('FIRST_TIP_SAVED_OFF', 'Saved first tips are not on here.')
}

async function requireUserId(ctx: QueryCtx): Promise<Id<'users'>> {
  const userId = await getAuthUserId(ctx)
  if (!userId) savedError('UNAUTHENTICATED', 'Sign in first.')
  return userId
}

/** The caller's own tip for a press. */
async function ownTip(ctx: QueryCtx, requestId: string): Promise<SavedRow> {
  const userId = await requireUserId(ctx)
  const row = await tipOf(ctx, requestId)
  if (!row || row.userId !== userId)
    savedError('SAVED_TIP_NOT_FOUND', 'Saved tip not found.')
  return row
}

function tipOf(ctx: QueryCtx, requestId: string) {
  return ctx.db
    .query('savedTips')
    .withIndex('by_request', (q) => q.eq('requestId', requestId))
    .first()
}

/** The caller's browser session, if its row still exists. */
async function sessionOf(ctx: QueryCtx): Promise<Id<'authSessions'> | null> {
  const raw = await getAuthSessionId(ctx)
  return raw ? ctx.db.normalizeId('authSessions', raw) : null
}

/** The user's passkey account: its verified address once the deploy is
 * recorded, the account row before that. Null for a user whose verified
 * address is a wallet's: a first gift never goes there. */
async function readerOf(
  ctx: QueryCtx,
  userId: Id<'users'>,
  passphrase: string
): Promise<string | null> {
  const verified = verifiedStellarAddress(await ctx.db.get(userId), passphrase)
  const reader =
    verified ?? (await passkeyAccountOf(ctx, userId, passphrase))?.contractId
  return reader && StrKey.isValidContract(reader) ? reader : null
}

/** Whether this account had practice money or a tip before. */
async function hadFirstTip(
  ctx: QueryCtx,
  o: {
    userId: Id<'users'>
    reader: string
    /** The device key the first gift would register, if one is named. */
    device: string
    chain: Pick<
      ReturnType<typeof requireTabChain>,
      'tabContractId' | 'chainEpoch'
    >
  }
): Promise<boolean> {
  const { tabContractId, chainEpoch } = o.chain
  return (
    (await tabAccountForReader(ctx, {
      readerAddress: o.reader,
      tabContractId,
      chainEpoch,
    })) !== null ||
    (await started(ctx, o.userId)) ||
    (await notFirstTip(ctx, {
      userId: o.userId,
      reader: o.reader,
      devicePublicKey: o.device,
      tabContractId,
      chainEpoch,
    }))
  )
}

/** What the page signs: the receipt and the voucher's fixed parts. */
export type TipToSave = {
  requestId: string
  status: SavedRow['status']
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
  /** When it ends unsent, on the server's clock: unsigned, or saved. */
  endsAt: number
  /** Why it ended, once it did. An unsigned one was never saved. */
  reason: SavedEndReason | null
  /** Whether its signature was ever here. */
  signed: boolean
  /** How long a signed tip waits, in days. */
  days: number
  /** True when an earlier call with this request id made it. */
  existing: boolean
}

function tipToSave(row: SavedRow, existing: boolean, now: number): TipToSave {
  const over = now >= row.expiresAt
  return {
    requestId: row.requestId,
    status:
      over && (row.status === 'unsigned' || row.status === 'saved')
        ? 'ended'
        : row.status,
    tabContractId: row.tabContractId,
    readerAddress: row.reader,
    writer: row.writerAddress,
    keyId: HELD_KEY_ID,
    seq: HELD_SEQ,
    cumulativeBefore: '0',
    amount: row.amount,
    receipt: heldReceipt(row),
    leafHashes: [],
    endsAt: row.expiresAt,
    reason:
      row.status === 'ended'
        ? (row.reason ?? 'other')
        : over && row.status !== 'sent'
          ? 'expired'
          : null,
    signed: row.signedAt !== undefined,
    days: SAVED_DAYS,
    existing,
  }
}

// ---------------------------------------------------------------------------
// Save and sign (the page)

/**
 * Fixes the first tip's receipt for a fresh account and stores it unsigned,
 * for ten minutes. Signed in, from a session the account's passkey made
 * within ten minutes, with a protected device key. Repeating a `requestId`
 * answers the same tip; after another use of the passkey it stands for that
 * new session.
 */
export const save = mutation({
  args: {
    gate: firstGate,
    devicePublicKey: v.string(),
    extractable: v.optional(v.boolean()),
    requestId: v.string(),
    articleId: v.id('articles'),
    amountCents: v.number(),
    highlight: v.optional(v.union(highlightValidator, v.null())),
    /** The press, for an id made before the page knew a number. */
    pressId: v.optional(v.string()),
    /** The first press of the tip that this one goes on with. */
    firstPressId: v.optional(v.string()),
    /** The other id of that tip, or the one this press asked under before. */
    replacesRequestId: v.optional(v.string()),
    /** The reader who pressed: another caller is refused with nothing
     * written (`lib/forAccount.ts`). */
    forAccount: forAccountArg,
  },
  handler: async (ctx, args): Promise<TipToSave> => {
    requireOn()
    const now = Date.now()
    const userId = await requireUserId(ctx)
    requireForAccount(userId, args.forAccount)
    requireProtectedKey(args.extractable)
    const device = args.devicePublicKey.toLowerCase()
    if (!isHexOfLength(device, 32) || /^0+$/.test(device))
      savedError('SAVED_TIP_INVALID', 'Invalid device key.')
    if (!isSavedTipId(args.requestId))
      savedError('SAVED_TIP_INVALID', 'requestId must be a random UUID.')
    if (
      args.replacesRequestId !== undefined &&
      !validRequestId(args.replacesRequestId)
    )
      savedError('SAVED_TIP_INVALID', 'Invalid replacesRequestId.')
    const sessionId = await sessionOf(ctx)
    const chain = requireTabChain()

    // The same press again: the same tip, in whatever state it is now.
    const same = await tipOf(ctx, args.requestId)
    if (same) {
      if (
        same.userId !== userId ||
        same.devicePublicKey !== device ||
        !isSavedChoice(same, args)
      )
        savedError('SAVED_TIP_INVALID', 'requestId belongs to another request.')
      if (
        same.status === 'unsigned' &&
        now < same.expiresAt &&
        same.sessionId !== sessionId
      ) {
        // The passkey was used again on this page before the signature.
        const credentialId = await passkeySessionCredential(ctx, {
          userId,
          reader: same.reader,
          passphrase: chain.passphrase,
          sessionId,
          now,
        })
        await ctx.db.patch(same._id, {
          sessionId: sessionId!,
          credentialId,
          updatedAt: now,
        })
      }
      return tipToSave(same, true, now)
    }
    if (await tipRowByRequest(ctx, args.requestId))
      savedError('SAVED_TIP_INVALID', 'requestId belongs to another request.')
    const present = await presentRevision(ctx, userId)
    const caller = callerOf(args)
    // The press can go on with a tip that was offered again, and that one may
    // have been sent. Then this is no first tip, whatever stands on the page.
    // Its ids are not kept with it, so both are joined with that press here,
    // also one that has a tip, and also where the press goes on with nothing.
    if (
      caller &&
      (await otherTipsOf(ctx, { ...args, userId }, caller, now, args))
    )
      savedError('SAVED_TIP_NOT_FIRST', 'This is not a first tip.')
    const isOld = !isPresentId(
      args.requestId,
      present.text,
      caller && { ...caller, seen: null }
    )
    if (isOld && caller) oldId(present, caller)
    if (
      !Number.isInteger(args.amountCents) ||
      args.amountCents < 1 ||
      args.amountCents > HELD_TIP_CENTS
    )
      savedError('SAVED_TIP_AMOUNT', 'A saved first tip is $1 at most.')

    const reader = await readerOf(ctx, userId, chain.passphrase)
    if (!reader)
      savedError(
        'PRACTICE_NOT_PASSKEY',
        'Practice money goes to a passkey account.'
      )
    // The passkey approves this one gift and this one tip here. Every later
    // step asks again whether that still stands (`savedChecks.ts`).
    const credentialId = await passkeySessionCredential(ctx, {
      userId,
      reader,
      passphrase: chain.passphrase,
      sessionId,
      now,
    })

    // One tip waits per account. One the reader ended meanwhile is closed
    // here and does not stand in the way.
    if (await settledSavedTip(ctx, userId, now))
      savedError('SAVED_TIP_LIVE', 'Your first tip is saved already.')
    if (await liveHoldOf(ctx, userId, now))
      savedError('TAB_FIRST_TIP_HELD', 'Your first tip is still on its way.')
    const recent = await savedTipsOf(ctx, userId)
    // No new one is begun while an operator holds back new tips, or under an
    // old id of a page that names no press. One that can still be signed on
    // another page is named: this refusal drops none.
    const paused = newTipsPaused()
    if (
      (isOld || paused) &&
      recent.some((r) => r.status === 'unsigned' && now < r.expiresAt)
    )
      savedError('SAVED_TIP_LIVE', 'Your first tip is saved already.')
    // Before every "not now": "nothing was sent" never stands beside a first
    // tip that went out.
    if (await hadFirstTip(ctx, { userId, reader, device, chain }))
      savedError('SAVED_TIP_NOT_FIRST', 'This is not a first tip.')
    if (isOld) oldId(present, caller)
    if (paused)
      savedError('SAVED_TIP_CLOSED', 'A first tip cannot be saved right now.')
    for (const row of recent) {
      // Another press that was never signed: never shown, never sent.
      if (row.status === 'unsigned') await endSavedTip(ctx, row, 'dropped', now)
    }
    const dayStart = Date.parse(`${utcDay(now)}T00:00:00Z`)
    if (recent.filter((r) => r.createdAt >= dayStart).length >= SAVES_PER_DAY)
      savedError('SAVED_TIP_LIMIT', 'Save your first tip again tomorrow.')

    const offer = await savedOffer(ctx, { now, pressed: true })
    const config = await cachedChainConfig(ctx)
    if (
      !offer ||
      !config ||
      config.chainEpoch !== chain.chainEpoch ||
      !config.minTip ||
      !tabReadyForOperation(process.env, config, now)
    )
      savedError('SAVED_TIP_CLOSED', 'A first tip cannot be saved right now.')

    const { article, chainArticle, author, writerAddress } =
      await checkTipArticle(ctx, chain, args.articleId, {
        userId,
        address: reader,
      })
    const { price } = offer
    const amount = centsToStroops(args.amountCents, price.priceUsd)
    if (amount < BigInt(config.minTip))
      tabError('TAB_BELOW_MINIMUM', 'The tip is below the minimum.')
    if (amount > tabLimits(process.env, price.priceUsd).tipMax)
      tabError('TAB_ABOVE_TIP_MAX', 'The tip is above the tab tip maximum.')
    const highlightId = args.highlight
      ? (await tipPassage(article, args.highlight)).highlightKey
      : null
    const { contentHash: textHash } = await currentAnchor(article)

    // Last, so only a save that passed every rule is counted. The proof of
    // the connection is used here and kept nowhere on the tip.
    const gate = await openGate(
      process.env,
      args.gate,
      localDeployment(),
      now,
      'practice-first'
    )
    if (!gate.ok)
      savedError('SAVED_TIP_CLOSED', 'A first tip cannot be saved right now.')
    if (gate.caller !== null) {
      const count = await consumeFixedWindow(
        ctx,
        `practice:save:${gate.caller}`,
        offer.perConnection,
        DAY_MS,
        now
      )
      if (!count.ok)
        savedError(
          'SAVED_TIP_LIMIT',
          'Too many first tips were saved on this connection today.'
        )
    }

    const expiresAt = now + UNSIGNED_LIFE_MS
    const id = await ctx.db.insert('savedTips', {
      userId,
      requestId: args.requestId,
      status: 'unsigned',
      devicePublicKey: device,
      reader,
      network: chain.network,
      chainEpoch: chain.chainEpoch,
      tabContractId: chain.tabContractId,
      articleId: article._id,
      articleTitle: article.title,
      // Who is paid, as the reader is told it: Quilltip for a text it put up
      // itself.
      writerName: (await creditOf(ctx, article._id))
        ? CREDITED_PAYEE
        : author.name || author.username,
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
      articleUpdatedAt: article.updatedAt,
      textHash,
      sessionId: sessionId!,
      credentialId,
      expiresAt,
      nextTryAt: expiresAt,
      tries: 0,
      createdAt: now,
      updatedAt: now,
    })
    if (caller)
      await ctx.db.insert('savedTipPresses', {
        userId,
        savedTipId: id,
        firstPressId: caller.first,
      })
    return tipToSave((await ctx.db.get(id))!, false, now)
  },
})

export type SignedTip =
  | { status: 'saved'; endsAt: number; now: number }
  | { status: 'sent'; sentAt: number }
  | { status: 'ended'; reason: SavedEndReason }

/**
 * Stores the device key's signature of a tip, verified against that key over
 * the payload recomputed here, from the session that saved it, still minutes
 * after its passkey. From here on the tip is saved: it waits seven days. The
 * same signature again is answered the same. A tip that may no longer be sent
 * ends here, with its reason.
 */
export const sign = mutation({
  args: { requestId: v.string(), signature: v.string() },
  handler: async (ctx, args): Promise<SignedTip> => {
    const now = Date.now()
    const row = await ownTip(ctx, args.requestId)
    const signature = args.signature.toLowerCase()
    if (!isHexOfLength(signature, 64))
      tabError('TAB_INVALID_SIGNATURE', 'The voucher signature is malformed.')
    const chain = requireTabChain()
    const verifies = () =>
      verifyEd25519(
        row.devicePublicKey,
        heldPayload(row, chain.passphrase),
        signature
      )
    if (row.status === 'ended')
      return { status: 'ended', reason: row.reason ?? 'other' }
    if (row.status === 'sent' || isWaiting(row, now)) {
      // A lost answer: the tip is what it was, for whoever holds its key.
      if (row.status === 'sent' ? !verifies() : row.signature !== signature)
        savedError('SAVED_TIP_SIGNED', 'This tip is already signed.')
      return row.status === 'sent'
        ? toldOutcome(ctx, row)
        : { status: 'saved', endsAt: row.expiresAt, now }
    }
    requireOn()
    if (now >= row.expiresAt) {
      await endSavedTip(ctx, row, 'expired', now)
      return { status: 'ended', reason: 'expired' }
    }
    // The browser session that saved it, minutes after its passkey: another
    // one saves the tip again first, with the same request id.
    const sessionId = await sessionOf(ctx)
    if (sessionId !== row.sessionId)
      savedError(SIGN_IN_AGAIN, 'Sign in again with your passkey.')
    await passkeySessionCredential(ctx, {
      userId: row.userId,
      reader: row.reader,
      passphrase: chain.passphrase,
      sessionId,
      now,
    })
    if (await settledSavedTip(ctx, row.userId, now))
      savedError('SAVED_TIP_LIVE', 'Your first tip is saved already.')
    if (await tipRowByRequest(ctx, row.requestId))
      savedError('SAVED_TIP_NOT_FIRST', 'This is not a first tip.')
    const check = await checkSavedTip(ctx, row, now)
    if ('end' in check) {
      await endSavedTip(ctx, row, check.end, now)
      return { status: 'ended', reason: check.end }
    }
    if (!verifies())
      tabError('TAB_INVALID_SIGNATURE', 'The voucher signature is not valid.')
    const expiresAt = now + SAVED_LIFE_MS
    await ctx.db.patch(row._id, {
      status: 'saved',
      signature,
      signedAt: now,
      expiresAt,
      nextTryAt: now,
      updatedAt: now,
    })
    return { status: 'saved', endsAt: expiresAt, now }
  },
})

// ---------------------------------------------------------------------------
// The reader's own tip

/** The reader's saved tip is over and was never sent, and this account can
 * still have its first tip: its start is offered to them again. */
export type StartsAgain = {
  state: 'again'
  reader: Id<'users'>
  /** The account's passkey, the only one its start signs in with. */
  credentialId: string
}

/**
 * `StartsAgain`, by the first gift's own rules: nothing waits, the offer for
 * this reader is `save` or `grant` now, and the account is its passkey's
 * alone and has had no practice money and no tip.
 */
async function startsAgain(
  ctx: QueryCtx,
  userId: Id<'users'>,
  rows: SavedRow[],
  now: number
): Promise<StartsAgain | null> {
  if (
    !savedTipsEnabled() ||
    rows.length === 0 ||
    // One that is being signed, or waits, on any of the reader's pages.
    rows.some((r) => r.status !== 'ended' && now < r.expiresAt)
  )
    return null
  if ((await offerFor(ctx, userId, now)).mode === 'none') return null
  const chain = requireTabChain()
  const reader = await readerOf(ctx, userId, chain.passphrase)
  const credential = await originalCredential(ctx, userId)
  if (!reader || !credential || credential.account?.stage === 'conflict')
    return null
  const consent = await passkeyConsent(ctx, {
    userId,
    reader,
    passphrase: chain.passphrase,
    // Whether the account may have it at all: the start asks for the passkey.
    sessionId: null,
    now,
  })
  if (consent === 'PRACTICE_NOT_PASSKEY') return null
  if (await hadFirstTip(ctx, { userId, reader, device: '', chain })) return null
  return {
    state: 'again',
    reader: userId,
    credentialId: credential.credentialId,
  }
}

/**
 * The caller's saved first tip: waiting, sent, or ended unsent, until the
 * reader has seen how it ended. After that, or when a save was never signed,
 * `again` while the account can still have its first tip, else null. A tip that waits in
 * the row and that the reader or the time ended is told as ended at once; any
 * other end is told once it is written. Nothing is told of one that may have
 * been sent although this database has no receipt (`whyUnknown`).
 */
export const mine = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx)
    if (!userId) return null
    const rows = await savedTipsOf(ctx, userId)
    const row = toldTipOf(rows)
    const now = Date.now()
    if (!row || row.seenAt !== undefined)
      return startsAgain(ctx, userId, rows, now)
    let state: 'saved' | 'sent' | 'ended' = 'saved'
    let reason: SavedEndReason | null = null
    if (row.status !== 'saved') {
      const how = await toldOutcome(ctx, row)
      state = how.status
      reason = how.status === 'ended' ? how.reason : null
    } else {
      const ended = await readerEnded(ctx, row, now)
      // A changed account is told once the full check has written it.
      if (ended && ended !== 'account') {
        state = 'ended'
        reason = ended
      }
    }
    if (state !== 'sent') {
      const why = await whyUnknown(ctx, row.createdAt)
      if (why === 'not-here' || (why && state === 'ended')) return null
    }
    const article = await ctx.db.get(row.articleId)
    const author = article?.published
      ? await ctx.db.get(article.authorId)
      : null
    return {
      requestId: row.requestId,
      /** Whose tip this is: the page shows it to that reader only. */
      reader: row.userId,
      state,
      reason,
      articleId: row.articleId,
      /** Null when the article is not there to open. */
      path: article && author ? `/${author.username}/${article.slug}` : null,
      title: article && author ? article.title : row.articleTitle,
      /** Who is paid. */
      writer: (await creditOf(ctx, row.articleId))
        ? CREDITED_PAYEE
        : author
          ? author.name || author.username
          : row.writerName,
      highlight: row.highlight ?? null,
      amountCents: row.amountCents,
      amount: row.amount,
      savedAt: row.signedAt!,
      endsAt: row.expiresAt,
      sentAt: row.sentAt ?? null,
      /** The server's clock at this answer, for `endsAt`. */
      now,
      /** Whether this browser's session is the one that saved it. */
      here: (await sessionOf(ctx)) === row.sessionId,
    }
  },
})

type Outcome =
  | { status: 'ended'; reason: SavedEndReason }
  | { status: 'sent'; sentAt: number }

function outcomeOf(row: SavedRow): Outcome {
  return row.status === 'sent'
    ? { status: 'sent', sentAt: row.sentAt ?? row.updatedAt }
    : { status: 'ended', reason: row.reason ?? 'other' }
}

/** The same as the reader is told it: a tip that was sent and closed unpaid
 * since is not told as sent any more. */
async function toldOutcome(ctx: QueryCtx, row: SavedRow): Promise<Outcome> {
  return row.status === 'sent' && !(await isToldAsSent(ctx, row))
    ? { status: 'ended', reason: 'other' }
    : outcomeOf(row)
}

export type Dropped =
  | { state: 'ended'; reason: SavedEndReason }
  | { state: 'sent'; sentAt: number }
  /** Ended here, but it may have been sent (`whyUnknown`). */
  | { state: WhyUnknown }

/**
 * The reader takes the tip back, from any browser they are signed in to. It
 * ends unsent and its signature is deleted, unless it was sent first: the
 * answer says which, in the words of `mine`. The reader who dropped a tip has
 * read of its end with this answer, so no later page tells them again.
 */
export const drop = mutation({
  args: { requestId: v.string() },
  handler: async (ctx, args): Promise<Dropped> => {
    const now = Date.now()
    const tip = await ownTip(ctx, args.requestId)
    await endSavedTip(ctx, tip, 'dropped', now)
    const row = (await ctx.db.get(tip._id))!
    const how = await toldOutcome(ctx, row)
    const why =
      row.status === 'sent' ? null : await whyUnknown(ctx, row.createdAt)
    if (why) return { state: why }
    if (row.reason === 'dropped' && row.seenAt === undefined)
      await ctx.db.patch(row._id, { seenAt: now })
    return how.status === 'sent'
      ? { state: 'sent', sentAt: how.sentAt }
      : { state: 'ended', reason: how.reason }
  },
})

/**
 * The page that was saving this tip is gone (a reload), and the next one asks
 * what became of it. Its signature may still be under way: a tip that is not
 * signed yet ends here, and `sign` refuses it from then on. Both write the
 * same row, so one of them is first, and the answer stays true.
 *
 * - `none`: it is not saved, and never will be. Also with no row of it: the
 *   ask that makes one may still come, and only the page that is gone could
 *   have signed that.
 * - `signed`: it was signed first. `mine` tells the reader of it.
 * - `told`: the reader has read how it ended.
 * - `not-yet`, `not-here`: it is not saved from here on, but it may have been
 *   sent before (`whyUnknown`).
 *
 * It works with the switch off, as `drop` does.
 */
export const release = mutation({
  args: { requestId: v.string() },
  handler: async (
    ctx,
    args
  ): Promise<'none' | 'signed' | 'told' | WhyUnknown> => {
    const userId = await requireUserId(ctx)
    const row = await tipOf(ctx, args.requestId)
    if (row && row.userId !== userId)
      savedError('SAVED_TIP_NOT_FOUND', 'Saved tip not found.')
    const why = await whyUnknown(
      ctx,
      row?.createdAt ?? textOfId(args.requestId)
    )
    if (!row) return why ?? 'none'
    if (row.signedAt !== undefined) {
      if (row.seenAt !== undefined) return 'told'
      // One that waits is as it was, also while tips are off.
      const open = row.status === 'saved' && why === 'not-yet'
      return row.status === 'sent' || open ? 'signed' : (why ?? 'signed')
    }
    const now = Date.now()
    const over = now >= row.expiresAt
    await endSavedTip(ctx, row, over ? 'expired' : 'dropped', now)
    return why ?? 'none'
  },
})

/**
 * The browser that saved a tip has signed out (`shell/signOut/savedTipNote.ts`).
 * A sign-out that never reached the server leaves its session alive, and the
 * tip would still be sent. No sign-in is left to ask with, so the tip's own
 * random id is the whole proof, and all it can do is end a tip unsent.
 *
 * - `ended`: the tip is not sent, and never will be. This write and `accept`
 *   change the same row, so it is ended or sent, never in between.
 * - `sent`: it was accepted before this.
 * - `none`: no tip has this id, or the time of one that is over has passed.
 *   Also after ending one here that may have been sent (`whyUnknown`): the
 *   page then says nothing and forgets its note.
 *
 * It works with the switch off, as `drop` does: a tip may still wait then.
 */
export const signedOut = mutation({
  args: { requestId: v.string() },
  handler: async (ctx, args): Promise<'ended' | 'sent' | 'none'> => {
    if (!isSavedTipId(args.requestId)) return 'none'
    const row = await tipOf(ctx, args.requestId)
    if (!row) return 'none'
    const now = Date.now()
    if (row.status === 'unsigned' || row.status === 'saved') {
      const over = now >= row.expiresAt
      await endSavedTip(ctx, row, over ? 'expired' : 'signed-out', now)
      return (await whyUnknown(ctx, row.createdAt)) ? 'none' : 'ended'
    }
    if (now >= row.expiresAt) return 'none'
    if (row.status !== 'sent' && (await whyUnknown(ctx, row.createdAt)))
      return 'none'
    return (await toldOutcome(ctx, row)).status
  },
})

/**
 * The reader read how the tip ended: it is not told again.
 *
 * Until then a press for the same tip is stopped (`untoldSavedTip`). One that
 * went down before this and is still on its way, on this page or another, may
 * have been made for it as well. So the first word of a tip that was sent gives
 * the reader a new number, and a prepare that comes later for such a press
 * makes no tip. What is prepared already goes on.
 */
export const seen = mutation({
  args: { requestId: v.string() },
  handler: async (ctx, args): Promise<null> => {
    const now = Date.now()
    const row = await ownTip(ctx, args.requestId)
    if (row.status === 'saved') {
      const reason = await readerEnded(ctx, row, now)
      // Still waiting: there is nothing to have read.
      if (!reason) return null
      await endSavedTip(ctx, row, reason, now)
    }
    if (row.status !== 'unsigned' && row.seenAt === undefined) {
      await ctx.db.patch(row._id, { seenAt: now })
      if (await isToldAsSent(ctx, row))
        await changeRevision(ctx, row.userId, now)
    }
    return null
  },
})

// ---------------------------------------------------------------------------
// The queue

/**
 * Every five minutes: ends the tips that were never signed, looks at every
 * tip that waits (`checkOne`), and starts the next one. With none, it reads
 * two empty index ranges and is done.
 */
export const pass = internalMutation({
  args: {},
  handler: async (ctx): Promise<number> => {
    const now = Date.now()
    const unsigned = await ctx.db
      .query('savedTips')
      .withIndex('by_status_try', (q) =>
        q.eq('status', 'unsigned').lte('nextTryAt', now)
      )
      .take(UNSIGNED_PAGE)
    for (const row of unsigned) await endSavedTip(ctx, row, 'expired', now)
    const saved = await ctx.db
      .query('savedTips')
      .withIndex('by_status_try', (q) => q.eq('status', 'saved'))
      .collect()
    // Each on its own: an article can be large, and one tip that cannot be
    // read must not stand in the way of the others.
    for (const row of saved)
      await ctx.scheduler.runAfter(0, internal.savedTips.checkOne, {
        tipId: row._id,
      })
    if (saved.length > 0)
      await ctx.scheduler.runAfter(0, internal.savedTips.startNext, {})
    return saved.length
  },
})

/** Ends one waiting tip that may no longer be sent (internal). */
export const checkOne = internalMutation({
  args: { tipId: v.id('savedTips') },
  handler: async (ctx, args): Promise<SavedEndReason | null> => {
    const now = Date.now()
    const row = await ctx.db.get(args.tipId)
    if (row?.status !== 'saved') return null
    const check = await checkSavedTip(ctx, row, now)
    if (!('end' in check)) return null
    await endSavedTip(ctx, row, check.end, now)
    return check.end
  },
})

/**
 * Starts one run for the next tip (internal): one at a time for everyone, in
 * the order of their next try. A tip whose gift is already on its way goes on
 * whatever the fees are. Any other waits until both services are ready, their
 * fees are within their caps, and the saved tips' share of today has room.
 */
export const startNext = internalMutation({
  args: {},
  handler: async (ctx): Promise<Id<'savedTips'> | null> => {
    if (!savedTipsEnabled()) return null
    const now = Date.now()
    const rows = await waitingTips(ctx, now)
    if (rows.some((r) => (r.runningUntil ?? 0) > now)) return null
    const due = rows.filter((r) => r.nextTryAt <= now)
    if (due.length === 0) return null
    const open = await moneyOpen(ctx, now)
    const next = due.find(
      (r) => r.grantId || (open && r.expiresAt - now > LAST_START_MS)
    )
    if (!next) return null
    await ctx.db.patch(next._id, { runningUntil: now + RUN_MS, updatedAt: now })
    await ctx.scheduler.runAfter(0, internal.practice.sendSaved, {
      tipId: next._id,
    })
    return next._id
  },
})

/** Whether a first gift for a saved tip can be given now. */
async function moneyOpen(ctx: QueryCtx, now: number): Promise<boolean> {
  let cfg: ReturnType<typeof practiceConfig>
  try {
    cfg = practiceConfig()
  } catch {
    return false
  }
  if (!(await signerReadinessRows(ctx))) return false
  const alerts = await openAlerts(ctx, now)
  if (alerts.unexplained.length > 0 || alerts.unindexed.length > 0) return false
  const price = await cachedXlmPrice(ctx)
  if (!price) return false
  return savedGiftHasRoom(ctx, {
    cfg,
    gift: tokensFor(cfg.giftCents, price.priceUsd, cfg.marginPct),
    day: utcDay(now),
  })
}

export type SavedStep =
  /** Sent, ended, or gone: the run is over. */
  | { do: 'stop' }
  /** Not now: the tip is tried again later. */
  | { do: 'wait'; why: string }
  /** Something of this tip is on its way: look again in a moment. */
  | { do: 'look'; why: string }
  /** Make the account (`credential`: its row). */
  | {
      do: 'deploy'
      credential: Id<'passkeyCredentials'>
      reader: string
      devicePublicKey: string
    }
  /** Give the first gift. */
  | {
      do: 'gift'
      userId: Id<'users'>
      sessionId: Id<'authSessions'>
      reader: string
      devicePublicKey: string
    }
  /** The gift is there: accept the tip. */
  | { do: 'accept' }

/**
 * What the run does next for a tip (internal), after every check again. A tip
 * that may no longer be sent ends here: before the account is made, before
 * the gift, and before the acceptance.
 */
export const step = internalMutation({
  args: { tipId: v.id('savedTips') },
  handler: async (ctx, args): Promise<SavedStep> => {
    const now = Date.now()
    const row = await ctx.db.get(args.tipId)
    if (row?.status !== 'saved') return { do: 'stop' }
    const check = await checkSavedTip(ctx, row, now)
    if ('end' in check) {
      await endSavedTip(ctx, row, check.end, now)
      return { do: 'stop' }
    }
    if ('wait' in check) return { do: 'wait', why: check.wait }
    const { chain, config } = check
    const account = (await passkeyAccountOf(ctx, row.userId, chain.passphrase))!
    const user = await ctx.db.get(row.userId)
    const open =
      account.deployed &&
      verifiedStellarAddress(user, chain.passphrase) === row.reader

    const gift = row.grantId ? await ctx.db.get(row.grantId) : null
    if (gift) {
      if (gift.status !== 'sent') return { do: 'look', why: 'gift' }
      if (gift.indexedAt === undefined) return { do: 'look', why: 'index' }
      return open ? { do: 'accept' } : { do: 'wait', why: 'account' }
    }

    // Nothing is spent for a tip about to end.
    if (row.expiresAt - now <= LAST_START_MS) return { do: 'wait', why: 'late' }
    // The gift at today's price must still cover the amount that was signed,
    // and the Tab must still take that amount. It is never changed.
    const price = await cachedXlmPrice(ctx)
    if (!price) return { do: 'wait', why: 'price' }
    let cfg: ReturnType<typeof practiceConfig>
    try {
      cfg = practiceConfig()
    } catch {
      return { do: 'wait', why: 'paused' }
    }
    const amount = BigInt(row.amount)
    if (
      cfg.giftCents < row.amountCents ||
      tokensFor(cfg.giftCents, price.priceUsd, cfg.marginPct) < amount ||
      amount < BigInt(config.minTip!) ||
      amount > tabLimits(process.env, row.priceUsd).tipMax
    ) {
      await endSavedTip(ctx, row, 'price', now)
      return { do: 'stop' }
    }

    const { reader, devicePublicKey } = row
    if (open)
      return {
        do: 'gift',
        userId: row.userId,
        sessionId: row.sessionId,
        reader,
        devicePublicKey,
      }
    if (account.deployed) return { do: 'wait', why: 'account' }
    const credential = (await originalCredential(ctx, row.userId))!
    const quiet = now - credential.account!.updatedAt
    // Another run makes it now, or is about to: its own retries come first.
    if (account.stage === 'deploying' && quiet <= DEPLOY_LEASE_MS)
      return { do: 'look', why: 'account' }
    if (account.stage === 'pending' && quiet <= DEPLOY_LEASE_MS)
      return { do: 'look', why: 'account' }
    if (await retryToCome(ctx, account, now))
      return { do: 'wait', why: 'account' }
    return { do: 'deploy', credential: credential._id, reader, devicePublicKey }
  },
})

export type Accepted =
  | { status: 'sent'; sentAt: number }
  | { status: 'ended'; reason: SavedEndReason }
  | { status: 'wait'; why: string }

/**
 * Accepts a saved tip whose gift is there (internal): the prepare every quick
 * tip has, at the price and with the reference the reader signed, then the
 * same submit with the stored signature, in one mutation with the tip's own
 * end. A refusal of either throws and writes nothing. It waits while another
 * tip of the same first press can still be accepted: one press, one tip.
 */
export const accept = internalMutation({
  args: { tipId: v.id('savedTips') },
  handler: async (ctx, args): Promise<Accepted> => {
    const now = Date.now()
    const row = await ctx.db.get(args.tipId)
    if (!row) return { status: 'ended', reason: 'other' }
    if (row.status !== 'saved') return outcomeOf(row)
    const check = await checkSavedTip(ctx, row, now)
    if ('end' in check) {
      await endSavedTip(ctx, row, check.end, now)
      return { status: 'ended', reason: check.end }
    }
    if ('wait' in check) return { status: 'wait', why: check.wait }
    const gift = row.grantId ? await ctx.db.get(row.grantId) : null
    if (
      !gift ||
      gift.status !== 'sent' ||
      gift.indexedAt === undefined ||
      gift.reader !== row.reader ||
      gift.savedTipId !== row._id
    )
      return { status: 'wait', why: 'gift' }
    const user = await ctx.db.get(row.userId)
    if (verifiedStellarAddress(user, check.chain.passphrase) !== row.reader)
      return { status: 'wait', why: 'account' }
    const { userId, articleId, amountCents, highlight } = row
    const pressed = await ctx.db
      .query('savedTipPresses')
      .withIndex('by_saved_tip', (q) => q.eq('savedTipId', row._id))
      .unique()
    if (pressed) {
      const others = await otherTipsOf(
        ctx,
        { userId, articleId, amountCents, highlight },
        { id: row.requestId, first: pressed.firstPressId },
        now
      )
      if (others === 'open') return { status: 'wait', why: 'other-tip' }
      if (others === 'over') {
        // No wait: while its gift is there it holds back every other tip.
        await endSavedTip(ctx, row, 'other', now)
        return { status: 'ended', reason: 'other' }
      }
    }
    const prepared = await prepareTabTip(ctx, {
      userId: row.userId,
      sessionId: row.sessionId,
      requestId: row.requestId,
      articleId: row.articleId,
      keyId: HELD_KEY_ID,
      amountCents: row.amountCents,
      ...(row.highlight ? { highlight: row.highlight } : {}),
      saved: {
        tipId: row._id,
        clientRef: row.clientRef,
        priceUsd: row.priceUsd,
        source: row.priceSource,
        fetchedAt: row.priceFetchedAt,
        firstPressId: pressed?.firstPressId,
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
      status: 'sent',
      tipRowId: prepared.prepareId,
      receiptId: accepted.receiptId,
      sentAt: now,
      // The receipt has it now, as every accepted tip's.
      signature: undefined,
      runningUntil: undefined,
      updatedAt: now,
    })
    if (!accepted.alreadyAccepted) await requestSettlement(ctx, now)
    await ctx.scheduler.runAfter(0, internal.savedTips.startNext, {})
    return { status: 'sent', sentAt: now }
  },
})

/**
 * A run that could not finish (internal): the tip waits longer after each
 * one, never past its end. The next pass starts the next tip.
 */
export const waitMore = internalMutation({
  args: { tipId: v.id('savedTips'), why: v.string() },
  handler: async (ctx, args): Promise<void> => {
    const now = Date.now()
    const row = await ctx.db.get(args.tipId)
    if (row?.status !== 'saved') return
    const tries = row.tries + 1
    await ctx.db.patch(row._id, {
      tries,
      nextTryAt: Math.min(row.expiresAt, now + retryDelayMs(tries)),
      lastWait: args.why.slice(0, 100),
      runningUntil: undefined,
      updatedAt: now,
    })
  },
})

/** Ends a waiting tip for a refusal of its gift or its acceptance. */
export const endOne = internalMutation({
  args: { tipId: v.id('savedTips'), reason: v.string() },
  handler: async (ctx, args): Promise<void> => {
    const row = await ctx.db.get(args.tipId)
    const reason = END_REASONS[args.reason]
    if (row?.status === 'saved' && reason)
      await endSavedTip(ctx, row, reason, Date.now())
  },
})

/**
 * The refusals after which a saved tip can never be sent, and what the reader
 * is told. Any other refusal, and any error, leaves the tip waiting: its
 * seven days bound that.
 */
const END_REASONS: Partial<Record<string, SavedEndReason>> = {
  TAB_KEY_REVOKED: 'stopped',
  TAB_KEY_EXPIRED: 'account',
  TAB_OVER_GIFT: 'price',
  TAB_GIFT_TOPPING_UP: 'price',
  TAB_OVER_KEY_LIMIT: 'price',
  TAB_OVER_BALANCE: 'price',
  TAB_BELOW_MINIMUM: 'price',
  TAB_ABOVE_TIP_MAX: 'price',
  TAB_ARTICLE_UNKNOWN: 'article-gone',
  TAB_ARTICLE_HAS_SPLITS: 'payout-changed',
  TAB_WRITER_UNVERIFIED: 'payout-changed',
  TAB_RECEIPT_MISMATCH: 'text-changed',
  TAB_STALE_PREPARE: 'account',
  PRACTICE_ALREADY_STARTED: 'account',
  PRACTICE_NOT_PASSKEY: 'account',
  PRACTICE_ACCOUNT_IN_USE: 'account',
  PRACTICE_GIFT_TOO_SMALL: 'price',
}

export const endsSavedTip = (code: string | null): boolean =>
  code !== null && END_REASONS[code] !== undefined

/** How many saved tips there are in each state, for an operator (internal). */
export const counts = internalQuery({
  args: {},
  handler: async (ctx) => {
    const now = Date.now()
    const rows = await waitingTips(ctx, now)
    return {
      waiting: rows.length,
      withGift: rows.filter((r) => r.grantId).length,
      oldestMs: rows.reduce((n, r) => Math.max(n, now - r.signedAt!), 0),
      waits: rows.reduce<Record<string, number>>((n, r) => {
        const why = r.lastWait ?? 'none'
        n[why] = (n[why] ?? 0) + 1
        return n
      }, {}),
    }
  },
})

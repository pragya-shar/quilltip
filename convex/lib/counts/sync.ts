/**
 * Tip counts per article and per passage, kept as running figures.
 *
 * `syncTipCounts(ctx, source, rowId)` is the only writer of the count tables
 * (`convex/schema/counts.ts`). The money layer calls it in the same mutation
 * as every status change of a tip row (or `syncTipCountsForReceipt` for a
 * balance tip's receipt), so a status change and its counts commit together.
 *
 * Idempotent by its own key: each tip row has one entry, keyed by
 * (source, rowId), recording what the row adds now. A sync derives what the
 * row should add from its current state and applies only the difference; a
 * retry, a replayed chain event or a repeated status change finds nothing to
 * change and writes nothing. A failed or reversed tip therefore takes its
 * count back exactly once, however often it is synced.
 *
 * What counts:
 * - a balance tip (`channel: 'tab'`) in full while its receipt is `ACCEPTED`
 *   or `SETTLED`; in any other state (`SHORTFALL`, `UNPAID`, `REJECTED`,
 *   `VOID_RESET`) only the part the pair has paid on chain, at the tip's own
 *   cents, and not at all when nothing of it was paid. So a paid part stays
 *   counted when the rest of the tip is not paid;
 * - a wallet or v1 tip while `countsAsPaid` holds (the earnings rule), with
 *   an operator's `credit_decoded` resolution counted at the decoded amount.
 *
 * Readers: a tip whose tipper is a signed-in user adds a membership, and so
 * does a wallet tip paid with no account, keyed by its paying wallet (one
 * wallet is one reader); one whose tipper is not known adds to
 * `unidentifiedTipCount` and never to the reader figure. Only counts read
 * the reader key: no credit or earnings depends on it. Every read and write
 * here is a single indexed document.
 */
import type { Doc, Id } from '../../_generated/dataModel'
import type { MutationCtx } from '../../_generated/server'
import { countsAsPaid, decodedCents, type TipRow } from '../tipReads'
import {
  canonicalText,
  legacyPassageOf,
  normalizePassageText,
  passageText,
} from '../../../lib/passages/sentences'
import { readingForm } from '../readingForm'

export type TipSource = 'tips' | 'highlightTips'

/** Receipt statuses in which a balance tip counts in full. */
export const FULL_TAB_STATUSES: ReadonlySet<string> = new Set([
  'ACCEPTED',
  'SETTLED',
])

/**
 * The cents of a receipt that its pair's paid amount covers. The receipt
 * spans `cumulativeAfter - amount` to `cumulativeAfter` of the pair's
 * cumulative amount; the covered base units scale the tip's cents, rounded
 * to the nearest cent.
 */
export function paidPartCents(
  receipt: Pick<Doc<'tabReceipts'>, 'amount' | 'cumulativeAfter'>,
  paidOnChain: bigint,
  amountCents: number
): { gross: bigint; cents: number } {
  const amount = BigInt(receipt.amount)
  const after = BigInt(receipt.cumulativeAfter)
  const before = after - amount
  if (amount <= BigInt(0) || paidOnChain <= before)
    return { gross: BigInt(0), cents: 0 }
  const gross = paidOnChain >= after ? amount : paidOnChain - before
  if (gross >= amount) return { gross, cents: amountCents }
  // Rounded half up in integers: no float error on large amounts.
  const scaled = BigInt(Math.round(amountCents)) * gross * BigInt(2) + amount
  return { gross, cents: Number(scaled / (amount * BigInt(2))) }
}

/** Longest passage text kept for finding the passage again. */
export const PASSAGE_QUOTE_MAX = 2_000

type CountedState = { counted: boolean; cents: number; state: string }

type Identity = {
  articleId: Id<'articles'>
  /** The writer the tip paid; null only for a row that no longer exists. */
  authorId: Id<'users'> | null
  passageId: string | null
  readerKey: string | null
  quote: string | null
  /** The sharer and shared line the tip came from (`sourceShareId`). */
  sharerId: Id<'users'> | null
  sharedPassageId: string | null
}

/**
 * The sharer and line of the tip's source link, re-checked as at capture
 * (`convex/lib/counts/shareSource.ts`): another person's personal link to
 * this article, with its line still known. Otherwise none. No tip carries a
 * code now (see there), so this finds nothing new.
 */
async function sourceOf(
  ctx: MutationCtx,
  row: TipRow
): Promise<{ sharerId: Id<'users'> | null; sharedPassageId: string | null }> {
  const none = { sharerId: null, sharedPassageId: null }
  const shareId = (row as { sourceShareId?: Id<'shares'> }).sourceShareId
  if (!shareId) return none
  const share = await ctx.db.get(shareId)
  if (
    !share ||
    share.kind !== 'personal' ||
    !share.createdBy ||
    share.createdBy === row.tipperId ||
    share.articleId !== row.articleId ||
    share.passageId === null
  )
    return none
  return { sharerId: share.createdBy, sharedPassageId: share.passageId }
}

export type SyncResult = {
  changed: boolean
  live: boolean
  cents: number
}

/** Whether a row counts now, for how many cents, and from which state. */
async function countedStateOf(
  ctx: MutationCtx,
  row: TipRow
): Promise<CountedState> {
  if (row.channel === 'tab') {
    const receiptId = row.tabReceiptId
      ? ctx.db.normalizeId('tabReceipts', row.tabReceiptId)
      : null
    const receipt = receiptId
      ? await ctx.db.get(receiptId)
      : row.clientRef
        ? await ctx.db
            .query('tabReceipts')
            .withIndex('by_client_ref', (q) =>
              q.eq('clientRef', row.clientRef!)
            )
            .first()
        : null
    if (!receipt) {
      return { counted: false, cents: 0, state: `tab:${row.status}` }
    }
    const cents = receipt.amountCents ?? row.amountCents
    if (FULL_TAB_STATUSES.has(receipt.status)) {
      return { counted: true, cents, state: `tab:${receipt.status}` }
    }
    const pair = await ctx.db
      .query('tabVouchers')
      .withIndex('by_pair', (q) =>
        q
          .eq('tabAccountId', receipt.tabAccountId)
          .eq('keyId', receipt.keyId)
          .eq('writerAddress', receipt.writerAddress)
      )
      .first()
    const paid = paidPartCents(receipt, BigInt(pair?.paidOnChain ?? '0'), cents)
    return {
      counted: paid.gross > BigInt(0),
      cents: paid.cents,
      state: `tab:${receipt.status}:paid=${paid.gross}`,
    }
  }
  return {
    counted: countsAsPaid(row),
    cents: decodedCents(row),
    state: `${row.contractVersion ?? 'v1'}:${row.status}${
      row.reviewResolution ? `:${row.reviewResolution}` : ''
    }${row.needsReview ? ':review' : ''}`,
  }
}

/**
 * The reader key of a wallet tip paid with no account: `w:` and the SHA-256
 * of the paying address, so one wallet is one reader, the same as one
 * account. The key holds no address. Null for any other row.
 */
async function walletReaderKey(
  ctx: MutationCtx,
  row: TipRow
): Promise<string | null> {
  if (row.tipperId || !row.submissionId) return null
  const submission = await ctx.db.get(row.submissionId)
  if (submission?.payerKind !== 'wallet' || !submission.payerAddress)
    return null
  return `w:${await sha256Hex(submission.payerAddress)}`
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(text)
  )
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, '0')
  ).join('')
}

/** The row's article, passage and reader, computed once. */
async function identityOf(
  ctx: MutationCtx,
  source: TipSource,
  row: TipRow
): Promise<Identity> {
  // A signed-in tipper is a reader by account; a wallet tip with no account
  // is a reader by its paying wallet; any other row is not a known reader.
  const tipper = row.tipperId ? await ctx.db.get(row.tipperId) : null
  const base = {
    articleId: row.articleId,
    authorId: row.authorId,
    readerKey: tipper ? `u:${row.tipperId}` : await walletReaderKey(ctx, row),
    ...(await sourceOf(ctx, row)),
  }
  if (source !== 'highlightTips' || !('highlightId' in row)) {
    return { ...base, passageId: null, quote: null }
  }
  const article = await ctx.db.get(row.articleId)
  // The reading form: the text the page cut the reader's line from.
  const form = article ? readingForm(article.content) : null
  const { passageId, range } = await legacyPassageOf(
    {
      highlightId: row.highlightId,
      text: row.highlightText,
      startOffset: row.startOffset,
      endOffset: row.endOffset,
    },
    { _id: String(row.articleId), content: form }
  )
  const text =
    range && form
      ? passageText(canonicalText(form), range.startOffset, range.endOffset)
      : row.highlightText
  const quote = normalizePassageText(text)
  return {
    ...base,
    passageId,
    quote: quote.length > 0 && quote.length <= PASSAGE_QUOTE_MAX ? quote : null,
  }
}

function clampAdd(value: number, delta: number, label: string): number {
  const next = value + delta
  if (next < 0) {
    console.error(`counts: ${label} would go below zero; kept at 0`)
    return 0
  }
  return next
}

/** +1 or -1 on a reader's membership; returns the change of distinct readers. */
async function moveMembership(
  ctx: MutationCtx,
  scope: 'article' | 'passage',
  articleId: Id<'articles'>,
  passageId: string | null,
  readerKey: string,
  sign: 1 | -1
): Promise<number> {
  const row = await ctx.db
    .query('tipperMemberships')
    .withIndex('by_scope_key', (q) =>
      q
        .eq('scope', scope)
        .eq('articleId', articleId)
        .eq('passageId', passageId)
        .eq('readerKey', readerKey)
    )
    .unique()
  const before = row?.liveTips ?? 0
  const after = clampAdd(before, sign, `${scope} membership`)
  if (row) {
    if (after !== before) await ctx.db.patch(row._id, { liveTips: after })
  } else if (after > 0) {
    await ctx.db.insert('tipperMemberships', {
      scope,
      articleId,
      passageId,
      readerKey,
      liveTips: after,
    })
  }
  if (before === 0 && after > 0) return 1
  if (before > 0 && after === 0) return -1
  return 0
}

type Figures = Pick<
  Doc<'articleTipStats'>,
  'tipCount' | 'tipCents' | 'distinctTippers' | 'unidentifiedTipCount'
>

const ZERO: Figures = {
  tipCount: 0,
  tipCents: 0,
  distinctTippers: 0,
  unidentifiedTipCount: 0,
}

function moved(
  current: Figures,
  c: { cents: number; readerKey: string | null },
  sign: 1 | -1,
  readerDelta: number,
  label: string
): Figures {
  return {
    tipCount: clampAdd(current.tipCount, sign, `${label} tipCount`),
    tipCents: clampAdd(current.tipCents, sign * c.cents, `${label} tipCents`),
    distinctTippers: clampAdd(
      current.distinctTippers,
      readerDelta,
      `${label} distinctTippers`
    ),
    unidentifiedTipCount: clampAdd(
      current.unidentifiedTipCount,
      c.readerKey === null ? sign : 0,
      `${label} unidentifiedTipCount`
    ),
  }
}

/**
 * +1 or -1 on a known reader's tips through a sharer's link to a line, and
 * on that line's distinct readers when the reader's count goes from 0 to 1
 * or back. A tip whose tipper is not known moves nothing here.
 */
async function moveShareLine(
  ctx: MutationCtx,
  sharerId: Id<'users'>,
  articleId: Id<'articles'>,
  passageId: string,
  readerKey: string | null,
  sign: 1 | -1,
  now: number
): Promise<void> {
  if (readerKey === null) return
  const member = await ctx.db
    .query('shareReaderMemberships')
    .withIndex('by_key', (q) =>
      q
        .eq('sharerId', sharerId)
        .eq('articleId', articleId)
        .eq('passageId', passageId)
        .eq('readerKey', readerKey)
    )
    .unique()
  const before = member?.liveTips ?? 0
  const after = clampAdd(before, sign, 'share reader membership')
  if (member) {
    if (after !== before) await ctx.db.patch(member._id, { liveTips: after })
  } else if (after > 0) {
    await ctx.db.insert('shareReaderMemberships', {
      sharerId,
      articleId,
      passageId,
      readerKey,
      liveTips: after,
    })
  }
  const delta =
    before === 0 && after > 0 ? 1 : before > 0 && after === 0 ? -1 : 0
  if (delta === 0) return
  const row = await ctx.db
    .query('shareLineStats')
    .withIndex('by_sharer_line', (q) =>
      q
        .eq('sharerId', sharerId)
        .eq('articleId', articleId)
        .eq('passageId', passageId)
    )
    .unique()
  const readers = clampAdd(row?.readers ?? 0, delta, 'share line readers')
  if (row) await ctx.db.patch(row._id, { readers, updatedAt: now })
  else
    await ctx.db.insert('shareLineStats', {
      sharerId,
      articleId,
      passageId,
      readers,
      updatedAt: now,
    })
}

async function applyContribution(
  ctx: MutationCtx,
  c: Identity & { cents: number },
  sign: 1 | -1,
  now: number
): Promise<void> {
  // Article.
  const articleReaders = c.readerKey
    ? await moveMembership(ctx, 'article', c.articleId, null, c.readerKey, sign)
    : 0
  const article = await ctx.db
    .query('articleTipStats')
    .withIndex('by_article', (q) => q.eq('articleId', c.articleId))
    .unique()
  const nextArticle = moved(article ?? ZERO, c, sign, articleReaders, 'article')
  if (article)
    await ctx.db.patch(article._id, { ...nextArticle, updatedAt: now })
  else
    await ctx.db.insert('articleTipStats', {
      articleId: c.articleId,
      ...nextArticle,
      updatedAt: now,
    })

  // The sharer's line, when the tip came from their link.
  if (c.sharerId !== null && c.sharedPassageId !== null)
    await moveShareLine(
      ctx,
      c.sharerId,
      c.articleId,
      c.sharedPassageId,
      c.readerKey,
      sign,
      now
    )

  // Passage.
  if (c.passageId === null) return
  const passageId = c.passageId
  const passageReaders = c.readerKey
    ? await moveMembership(
        ctx,
        'passage',
        c.articleId,
        passageId,
        c.readerKey,
        sign
      )
    : 0
  const passage = await ctx.db
    .query('passageStats')
    .withIndex('by_article_passage', (q) =>
      q.eq('articleId', c.articleId).eq('passageId', passageId)
    )
    .unique()
  const nextPassage = moved(passage ?? ZERO, c, sign, passageReaders, 'passage')
  if (passage) {
    await ctx.db.patch(passage._id, { ...nextPassage, updatedAt: now })
    return
  }
  const authorId =
    c.authorId ?? (await ctx.db.get(c.articleId))?.authorId ?? null
  if (authorId === null) {
    console.error('counts: no writer for a new passage row; not counted')
    return
  }
  await ctx.db.insert('passageStats', {
    articleId: c.articleId,
    passageId,
    authorId,
    ...nextPassage,
    quote: c.quote,
    updatedAt: now,
  })
}

/**
 * Brings the counts in step with one tip row's current state. Call it in the
 * same mutation as every status change of the row (and of its receipt, for a
 * balance tip). Safe to call any number of times.
 */
export async function syncTipCounts(
  ctx: MutationCtx,
  source: TipSource,
  rowId: Id<'tips'> | Id<'highlightTips'>,
  now = Date.now()
): Promise<SyncResult> {
  const row = (await ctx.db.get(rowId)) as TipRow | null
  const entry = await ctx.db
    .query('tipCountEntries')
    .withIndex('by_source_row', (q) =>
      q.eq('source', source).eq('rowId', String(rowId))
    )
    .unique()
  const want = row
    ? await countedStateOf(ctx, row)
    : { counted: false, cents: 0, state: 'missing' }
  const haveLive = entry?.live === true
  const unchanged =
    (!want.counted && !haveLive) ||
    (want.counted && haveLive && entry.cents === want.cents)
  if (unchanged) {
    return { changed: false, live: haveLive, cents: entry?.cents ?? 0 }
  }

  const identity: Identity = entry
    ? {
        articleId: entry.articleId,
        authorId: row?.authorId ?? null,
        passageId: entry.passageId,
        readerKey: entry.readerKey,
        quote: null,
        sharerId: entry.sharerId ?? null,
        sharedPassageId: entry.sharedPassageId ?? null,
      }
    : await identityOf(ctx, source, row!)
  if (haveLive) {
    await applyContribution(ctx, { ...identity, cents: entry.cents }, -1, now)
  }
  if (want.counted) {
    await applyContribution(ctx, { ...identity, cents: want.cents }, 1, now)
  }
  const fields = {
    live: want.counted,
    cents: want.counted ? want.cents : 0,
    syncedState: want.state,
    updatedAt: now,
  }
  if (entry) {
    await ctx.db.patch(entry._id, fields)
  } else {
    await ctx.db.insert('tipCountEntries', {
      source,
      rowId: String(rowId),
      articleId: identity.articleId,
      passageId: identity.passageId,
      readerKey: identity.readerKey,
      ...(identity.sharerId !== null && identity.sharedPassageId !== null
        ? {
            sharerId: identity.sharerId,
            sharedPassageId: identity.sharedPassageId,
          }
        : {}),
      ...fields,
    })
  }
  return { changed: true, live: fields.live, cents: fields.cents }
}

/** `syncTipCounts` for the tip row of a balance tip's receipt. */
export async function syncTipCountsForReceipt(
  ctx: MutationCtx,
  receiptId: Id<'tabReceipts'>,
  now = Date.now()
): Promise<SyncResult | null> {
  const receipt = await ctx.db.get(receiptId)
  if (!receipt) return null
  const source: TipSource = ctx.db.normalizeId(
    'highlightTips',
    receipt.tipRowId
  )
    ? 'highlightTips'
    : 'tips'
  return syncTipCounts(ctx, source, receipt.tipRowId, now)
}

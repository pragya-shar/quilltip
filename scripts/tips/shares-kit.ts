/// <reference types="vite/client" />
// A shared article as the indexer knows it. Core's own events register it,
// change its shares and move it to another author, each at its place in the
// chain, and every one goes through `ingestEvents`. No test writes shares into
// a table: what a tip paid follows from the order of the events alone.
import { xdr } from '@stellar/stellar-sdk'
import { expect } from 'vitest'
import { api, internal } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import { articleIdHex, articleRefHex } from '../../convex/lib/chain/ids'
import { ingestEvents } from '../../convex/lib/chain/indexerStore'
import type { RawRpcEvent } from '../../convex/lib/chain/rpc'
import {
  applyTransactionVerification,
  expectedTipFromRow,
  prepareTipSubmission,
  storeVerification,
  type PrepareTipItem,
} from '../../convex/lib/chain/submissionStore'
import { verifyTippedTransaction } from '../../convex/lib/chain/verify'
import {
  AUTHOR,
  CORE,
  TOKEN,
  successResponse,
  tippedEventXdr,
} from '../chain/fixtures'
import {
  coreEventJson,
  coreRpcEvent,
  rpcEventId,
  setData,
  setTopic,
} from '../chain/coreEvents'
import {
  BASE_LEDGER,
  COAUTHOR,
  EPOCH,
  GUEST,
  HASH,
  HL_END,
  HL_START,
  HL_TEXT,
  T0,
  as,
  eventFor,
  prepare,
  sendAndVerify,
  type Seeded,
  type T,
} from './wallet-tip-kit'

/** 0.1000001 XLM: the fee is 25,000 and the net 975,001 base units. */
export const GROSS = BigInt(1_000_001)
const HIGHLIGHT_KEY = 'e3'.repeat(32)

/** The article is registered in the ledger after this one. */
export const L = BASE_LEDGER

export type Shares = Array<{ recipient: string; bps: number }>
/** Two writers: the co-author's part, and the rest for the first. */
export const shared = (coauthor: number, first = AUTHOR): Shares => [
  { recipient: first, bps: 10_000 - coauthor },
  { recipient: COAUTHOR, bps: coauthor },
]

/** A place in the chain. */
export type At = { ledger: number; tx?: number; index?: number }

const closeTime = (ledger: number) =>
  Math.floor(T0 / 1000) + (ledger - BASE_LEDGER) * 5

/** The hash of the transaction at a place: one for each transaction. */
export const hashOf = ({ ledger, tx = 1 }: At) =>
  (ledger * 4096 + tx).toString(16).padStart(16, '0').repeat(4)

const placed = (event: ReturnType<typeof coreEventJson>, at: At) =>
  coreRpcEvent(event, {
    ...at,
    contractId: CORE,
    txHash: hashOf(at),
    closeTime: closeTime(at.ledger),
  })

const sharesValue = (shares: Shares) => ({
  vec: shares.map(({ recipient, bps }) => ({
    map: [
      { key: { symbol: 'bps' }, val: { u32: bps } },
      { key: { symbol: 'recipient' }, val: { address: recipient } },
    ],
  })),
})

/** The author sets the shares of the article anew. */
export function changed(key: string, shares: Shares, at: At): RawRpcEvent {
  const event = coreEventJson('splits_set')
  setTopic(event, 1, { bytes: key })
  setData(event, 'splits', sharesValue(shares))
  return placed(event, at)
}

/** Another author takes the article over, and the first share with it. */
export function moved(
  key: string,
  from: string,
  to: string,
  at: At
): RawRpcEvent {
  const event = coreEventJson('author_changed')
  setTopic(event, 1, { bytes: key })
  setData(event, 'previous', { address: from })
  setData(event, 'new', { address: to })
  return placed(event, at)
}

/** A `Tipped` event in the form that `getEvents` answers with. */
export function rawEvent(
  eventXdr: string,
  at: At,
  txHash = hashOf(at)
): RawRpcEvent {
  const event = xdr.ContractEvent.fromXdr(eventXdr, 'base64')
  if (event.body.type !== 'v0') throw new Error('unexpected event body')
  const { topics, data } = event.body.v0
  const { ledger, tx = 1, index = 0 } = at
  return {
    type: 'contract',
    ledger,
    ledgerClosedAt: new Date(closeTime(ledger) * 1000).toISOString(),
    contractId: CORE,
    id: rpcEventId(ledger, tx, 0, index),
    operationIndex: 0,
    transactionIndex: tx,
    txHash,
    topic: topics.map((topic) => topic.toXdr('base64')),
    value: data.toXdr('base64'),
    inSuccessfulContractCall: true,
  }
}

/** The indexer reads `events`, in the order given. */
export async function readIn(
  t: T,
  chainEpoch: string,
  events: RawRpcEvent[]
): Promise<void> {
  const result = await t.run((ctx) =>
    ingestEvents(ctx, {
      events,
      roles: { core: CORE },
      network: 'TESTNET',
      chainEpoch,
      now: Date.now(),
    })
  )
  // An event that was refused or known already would leave a case empty.
  expect(result.stored).toBe(events.length)
  expect(result.byResult.error).toBeUndefined()
}
export const read = (t: T, ...events: RawRpcEvent[]) =>
  readIn(t, EPOCH, events)

/** The indexer has read every ledger up to `lastLedger`, or says that it
 * lost some. */
export async function indexerAt(
  t: T,
  lastLedger: number,
  status: 'OK' | 'BEHIND_RETENTION' | 'RESET_DETECTED' = 'OK'
): Promise<void> {
  await t.run(async ({ db }) => {
    const row = {
      network: 'TESTNET' as const,
      chainEpoch: EPOCH,
      lastLedger,
      lastLedgerCloseTime: closeTime(lastLedger),
      latestLedger: lastLedger,
      oldestLedger: BASE_LEDGER - 1_000,
      lagLedgers: 0,
      status,
      updatedAt: Date.now(),
    }
    const known = await db.query('chainCursor').first()
    if (known) await db.patch(known._id, row)
    else await db.insert('chainCursor', row)
  })
}

/** Registers the seeded article `split-two` on Core with `shares`. */
export async function registered(
  t: T,
  s: Seeded,
  shares: Shares
): Promise<string> {
  // Core derives the key from the author and the reference, and the handler
  // refuses another one.
  const ref = await articleRefHex(s.splitId)
  const key = await articleIdHex(AUTHOR, ref)
  await t.run(async ({ db }) => {
    const row = await db
      .query('chainArticles')
      .withIndex('by_article', (q) => q.eq('articleId', s.splitId))
      .unique()
    await db.patch(row!._id, {
      articleKey: key,
      splits: [],
      status: 'SUBMITTED',
    })
  })
  const event = coreEventJson('article_registered')
  setTopic(event, 1, { bytes: key })
  setTopic(event, 2, { address: AUTHOR })
  setData(event, 'article_ref', { bytes: ref })
  setData(event, 'splits', sharesValue(shares))
  await read(t, placed(event, { ledger: L + 1 }))
  return key
}

export type SignedInTip = {
  submissionId: Id<'chainSubmissions'>
  id: Id<'tips'>
  clientRef: string
  key: string
  gross: bigint
  passage: boolean
}

let seq = 0

/** A signed-in reader's tip of 40 cents, prepared and not paid yet. */
export async function signedIn(
  t: T,
  s: Seeded,
  key: string,
  options: {
    passage?: boolean
    gross?: bigint
    articleId?: Id<'articles'>
  } = {}
): Promise<SignedInTip> {
  const passage = options.passage ?? false
  const gross = options.gross ?? GROSS
  const fields = {
    articleId: options.articleId ?? s.splitId,
    tipperId: s.readerId,
    authorId: s.authorId,
    articleTitle: 'split-two',
    articleSlug: 'split-two',
    amountUsd: 0.4,
    amountCents: 40,
  }
  const terms = {
    articleKey: key,
    authorAddress: AUTHOR,
    grossBaseUnits: gross.toString(),
  }
  const item: PrepareTipItem = passage
    ? {
        table: 'highlightTips',
        fields: {
          ...fields,
          highlightId: 'passage-1',
          highlightText: HL_TEXT,
          startOffset: HL_START,
          endOffset: HL_END,
        },
        highlightKey: HIGHLIGHT_KEY,
        ...terms,
      }
    : { table: 'tips', fields, ...terms }
  const prepared = await t.run((ctx) =>
    prepareTipSubmission(ctx, {
      userId: s.readerId,
      requestId: `shares-${++seq}`,
      tipperAddress: GUEST,
      items: [item],
      now: Date.now(),
    })
  )
  return {
    submissionId: prepared.submissionId,
    // A passage's row is of the other table; `db.get` reads either.
    id: prepared.related[0]!.id as Id<'tips'>,
    clientRef: prepared.clientRefs[0]!,
    key,
    gross,
    passage,
  }
}

type Paid = {
  /** How many writers Core paid: `split_count`, 0 for the author alone. */
  writers: number
  /** The author at the moment of the payment. */
  author?: string
  /** Who paid, when it was not the reader. */
  tipper?: string
}

const tippedXdr = (tip: SignedInTip, paid: Paid) =>
  tippedEventXdr({
    articleId: tip.key,
    author: paid.author ?? AUTHOR,
    tipper: paid.tipper ?? GUEST,
    token: TOKEN,
    gross: tip.gross,
    highlightId: tip.passage ? HIGHLIGHT_KEY : null,
    clientRef: tip.clientRef,
    splitCount: paid.writers,
  })

/** Core pays the tip at this place: its event. */
export const tipped = (tip: SignedInTip, paid: Paid, at: At) =>
  rawEvent(tippedXdr(tip, paid), at)

/** The check by hash finds the tip paid, whatever the indexer has read. */
export async function checkByHash(
  t: T,
  tip: SignedInTip,
  paid: Paid,
  at: At
): Promise<void> {
  const txHash = hashOf(at)
  const { ledger } = at
  const result = await t.run(async (ctx) => {
    await ctx.db.patch(tip.submissionId, { status: 'SUBMITTED', txHash })
    const row = (await ctx.db.get(tip.id))!
    return applyTransactionVerification(ctx, {
      submissionId: tip.submissionId,
      txHash,
      ledger,
      outcomes: verifyTippedTransaction({
        expected: [expectedTipFromRow(row)!],
        coreContractId: CORE,
        contractEventsXdr: [[tippedXdr(tip, paid)]],
        ledger,
      }).map(storeVerification),
      now: Date.now(),
    })
  })
  expect(result).toBe('applied')
}

export const sync = (t: T) =>
  t.mutation(internal.tipEarnings.syncV2TipEarnings, {})

export const rowOf = (t: T, id: string) =>
  t.run((ctx) => ctx.db.get(id as Id<'tips'>))

/** What one writer has of direct tips: their list, and every total. */
export async function books(t: T, userId: Id<'users'>) {
  const { page } = await as(t, userId).query(api.activity.mineDirect, {
    paginationOpts: { cursor: null, numItems: 20 },
  })
  const earnings = await t.run((ctx) =>
    ctx.db
      .query('authorEarnings')
      .withIndex('by_user', (q) => q.eq('userId', userId))
      .first()
  )
  return {
    list: page.map((row) => row.baseUnits.net),
    listCents: page.map((row) => row.netCents),
    earned: earnings?.earnedBaseUnits?.[TOKEN] ?? null,
    wallet: earnings?.walletEarnedBaseUnits?.[TOKEN] ?? null,
    tips: earnings?.v2TipCount ?? 0,
    cents: earnings?.v2EarnedCents ?? 0,
  }
}
export type Books = Awaited<ReturnType<typeof books>>

/** The books of a writer who got one share, the same figure at each place. */
export const oneShare = (units: string, cents: number): Books => ({
  list: [units],
  listCents: [cents],
  earned: units,
  wallet: units,
  tips: 1,
  cents,
})
export const NOTHING: Books = {
  list: [],
  listCents: [],
  earned: null,
  wallet: null,
  tips: 0,
  cents: 0,
}

export const both = async (t: T, s: Seeded) => ({
  author: await books(t, s.authorId),
  coauthor: await books(t, s.coauthorId),
})

/**
 * A wallet's tip on the article shared half and half: paid, found by its hash,
 * read by the indexer and credited.
 */
export async function sharedWalletTip(
  t: T,
  s: Seeded,
  options: { requestId?: string; beforeSend?: () => void } = {}
) {
  await registered(t, s, shared(5_000))
  const { requestId } = options
  const p = await prepare(t, s.splitId, requestId ? { requestId } : {})
  options.beforeSend?.()
  const at = { ledger: L + 2 }
  const paid = eventFor(p, { splitCount: 2 })
  await sendAndVerify(t, p, () => successResponse(HASH, [[paid]], at.ledger))
  await read(t, rawEvent(paid, at, HASH))
  await sync(t)
  return p
}

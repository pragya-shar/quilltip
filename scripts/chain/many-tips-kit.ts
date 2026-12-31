/**
 * Many waiting tips for the suites on Convex's limits of one transaction
 * (`settlement-in-parts.test.ts`, `waiting-tips.test.ts`): `pairs` readers
 * with `tips` accepted tips each, all to one writer. The tips of the first
 * reader go through `prepareTip` and `submitTip`; the other readers get a
 * copy of all their rows, which takes a fraction of the time. A pair can get
 * more than `MAX_WAITING_TIPS` here, as pairs from before that limit have.
 * With `largest` the tips are of passages, and their rows and the writer's
 * are as large as the app can store them (`LARGEST_TIP`).
 */
import { convexTest } from 'convex-test'
import { Keypair } from '@stellar/stellar-sdk'
import { TOP_ARTICLE_LIMIT } from '../../convex/lib/authorEarnings'
import {
  MAX_WAITING_TIPS,
  MOST_PREPARES,
} from '../../convex/lib/chain/tabLedger'
import { MAX_HIGHLIGHT_TEXT } from '../../convex/lib/chain/tipPrepare'
import { TITLE_MAX_LENGTH } from '../../convex/lib/write/document'
import schema from '../../convex/schema'
import { MAX_PENDING_KEYS } from '../../convex/tabs'
import {
  PROFILE_AVATAR_MAX_LENGTH,
  PROFILE_NAME_MAX_LENGTH,
} from '../../lib/profile/profileRules'
import {
  HIGHLIGHT,
  READER,
  modules,
  seed,
  tip,
  type Seeded,
  type T,
} from './tab-kit'

/**
 * With Convex's own limits: a transaction past one of them fails. `part`
 * lowers the 16 MiB that one can read.
 */
export const limited = (part = 1): T =>
  convexTest({
    schema,
    modules,
    transactionLimits: { bytesRead: part * 16 * 1024 * 1024 },
  })
export const unlimited = (): T =>
  convexTest({ schema, modules, transactionLimits: false })

type Row = Record<string, unknown> & { _id: string }

const TABLES = Object.keys(
  (schema as unknown as { tables: Record<string, unknown> }).tables
)
/** An address of its own for each copied reader. */
const readerAt = (i: number) =>
  Keypair.fromRawEd25519Seed(
    new Uint8Array(32)
      .fill(77)
      .with(0, i >> 8)
      .with(1, i & 255)
  ).publicKey()

/** Rows that a reader's rows name but do not own. */
const SHARED = ['articles', 'chainArticles', 'chainConfig', 'chainEvents']

/** The most bytes that `length` letters take. */
const longest = (length: number) => '\u0915'.repeat(length)

/**
 * What makes the rows large that a settlement reads for each waiting tip.
 * The tip's row, read five times: the passage, the article's title and
 * address, both names, both pictures. The writer's earnings row, read seven
 * times: the titles of the best articles, one entry for each month, the last
 * error of a rebuild. Every other text in them is short (`SHORT` in
 * `waiting-tips.test.ts`), and so are the other rows it reads: the pair's
 * leaf hashes (64 bytes a tip), the receipts, the reader's account with the
 * keys it announced. It reads no article and no user.
 */
export const LARGEST_TIP = {
  highlightText: longest(MAX_HIGHLIGHT_TEXT),
  articleTitle: longest(TITLE_MAX_LENGTH),
  articleSlug: 'x'.repeat(TITLE_MAX_LENGTH),
  tipperName: longest(PROFILE_NAME_MAX_LENGTH),
  authorName: longest(PROFILE_NAME_MAX_LENGTH),
  tipperAvatar: 'x'.repeat(PROFILE_AVATAR_MAX_LENGTH),
  authorAvatar: 'x'.repeat(PROFILE_AVATAR_MAX_LENGTH),
}
export const largestEarnings = (articleId: Seeded['articleId']) => ({
  topArticles: Array.from({ length: TOP_ARTICLE_LIMIT }, () => ({
    articleId,
    title: longest(TITLE_MAX_LENGTH),
    earnings: 1e6,
    tipCount: 1,
  })),
  // Five years of months.
  monthlyEarnings: Object.fromEntries(
    Array.from({ length: 60 }, (_, i) => [
      `${2020 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`,
      123.456789012345,
    ])
  ),
  lifetimeRebuildError: 'x'.repeat(500),
})

async function makeLargest(t: T, s: Seeded) {
  await t.run(async ({ db }) => {
    for (const row of await db.query('highlightTips').collect())
      await db.patch(row._id, LARGEST_TIP)
    const earnings = (await db.query('authorEarnings').collect()).find(
      (row) => row.userId === s.authorId
    )!
    await db.patch(earnings._id, largestEarnings(s.articleId))
    const account = (await db.query('tabAccounts').collect()).find(
      (row) => row.readerAddress === READER
    )!
    const pendingKeys = Array.from({ length: MAX_PENDING_KEYS }, (_, i) => ({
      publicKey: String(i).repeat(64),
      extractable: false,
      declaredAt: 0,
    }))
    await db.patch(account._id, { pendingKeys })
    // One read of an article for each tip would now pass the limit.
    const text = 'y'.repeat(300_000)
    const content = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
    }
    await db.patch(s.articleId, { content })
  })
}

/** Hides one waiting tip from the limit on them, and shows it again. */
const readAsPaid = (t: T, seq: number, hide: boolean) =>
  t.run(async (ctx) => {
    const receipts = await ctx.db.query('tabReceipts').collect()
    const row = receipts.find((r) => r.seq === seq)!
    const cumulativeAfter = `${hide ? '-' : ''}${row.cumulativeAfter.replace('-', '')}`
    await ctx.db.patch(row._id, { cumulativeAfter })
  })

/** No reader makes more than `MOST_PREPARES` tips within a few minutes: the
 * tips so far were made an hour earlier each time. */
const HOUR_MS = 3_600_000
const madeEarlier = (t: T) =>
  t.run(async ({ db }) => {
    for (const table of ['tips', 'highlightTips'] as const)
      for (const row of await db.query(table).collect())
        await db.patch(row._id, { createdAt: row.createdAt - HOUR_MS })
  })

export async function manyTips(
  t: T,
  pairs: number,
  tips: number,
  { largest = false } = {}
) {
  const s = await seed(t)
  let last: Awaited<ReturnType<typeof tip>> | undefined
  for (let i = 1; i <= tips; i++) {
    const past = i - MAX_WAITING_TIPS
    if (past > 0) await readAsPaid(t, past, true)
    last = await tip(t, s, {
      cents: 1,
      ...(largest ? { highlight: HIGHLIGHT } : {}),
    })
    if (past > 0) await readAsPaid(t, past, false)
    if (i % (MOST_PREPARES / 2) === 0 || i === tips) await madeEarlier(t)
  }
  const total = BigInt(last!.receipt.cumulativeAfter)
  if (largest) await makeLargest(t, s)

  const all = (await t.run(async (ctx) => {
    const rows: [string, Row][] = []
    for (const table of TABLES)
      for (const row of await ctx.db.query(table as 'users').collect())
        rows.push([table, row as unknown as Row])
    return rows
  })) as [string, Row][]
  const mine = new Set<string>([s.readerId])
  for (let more = true; more; ) {
    more = false
    for (const [table, row] of all) {
      if (mine.has(row._id) || SHARED.includes(table)) continue
      if (row._id === s.authorId) continue
      const { _id, ...rest } = row
      const text = JSON.stringify(rest)
      if (text.includes(READER) || [...mine].some((id) => text.includes(id))) {
        mine.add(_id)
        more = true
      }
    }
  }
  const rows = all.filter(([, row]) => mine.has(row._id))

  const readers = [READER]
  for (let i = 1; i < pairs; i++) {
    const address = readerAt(i)
    await t.run(async (ctx) => {
      const ids = new Map<string, string>()
      const copyOf = ({ _id, _creationTime, ...rest }: Row) => {
        let text = JSON.stringify(rest).replaceAll(READER, address)
        for (const [from, to] of ids) text = text.replaceAll(from, to)
        const row = JSON.parse(text) as Record<string, string>
        const mark = i.toString(16).padStart(4, '0')
        if (row.requestId) row.requestId = `${row.requestId}-${i}`
        if (row.clientRef) row.clientRef = mark + row.clientRef.slice(4)
        if (row.username) row.username = `reader-${i}`
        if (row.email) row.email = `reader-${i}@example.test`
        return row as never
      }
      for (const [table, row] of rows)
        ids.set(row._id, await ctx.db.insert(table as 'users', copyOf(row)))
      // Once more, now that every row of this reader has its own id.
      for (const [, row] of rows)
        await ctx.db.replace(ids.get(row._id) as never, copyOf(row))
    })
    readers.push(address)
  }
  return { s, total, readers }
}

/**
 * Many waiting tips for the suites on Convex's limits of one transaction
 * (`settlement-in-parts.test.ts`, `waiting-tips.test.ts`): `pairs` readers
 * with `tips` accepted tips each, all to one writer. The tips of the first
 * reader go through `prepareTip` and `submitTip`; the other readers get a
 * copy of all their rows, which takes a fraction of the time. A pair can get
 * more than `MAX_WAITING_TIPS` here, as pairs from before that limit have.
 */
import { convexTest } from 'convex-test'
import { Keypair } from '@stellar/stellar-sdk'
import { MAX_WAITING_TIPS } from '../../convex/lib/chain/tabLedger'
import schema from '../../convex/schema'
import { READER, modules, seed, tip, type T } from './tab-kit'

/** With Convex's own limits: a transaction past one of them fails. */
export const limited = (): T =>
  convexTest({ schema, modules, transactionLimits: true })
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

/** Hides one waiting tip from the limit on them, and shows it again. */
const readAsPaid = (t: T, seq: number, hide: boolean) =>
  t.run(async (ctx) => {
    const receipts = await ctx.db.query('tabReceipts').collect()
    const row = receipts.find((r) => r.seq === seq)!
    const cumulativeAfter = `${hide ? '-' : ''}${row.cumulativeAfter.replace('-', '')}`
    await ctx.db.patch(row._id, { cumulativeAfter })
  })

export async function manyTips(t: T, pairs: number, tips: number) {
  const s = await seed(t)
  let last: Awaited<ReturnType<typeof tip>> | undefined
  for (let i = 1; i <= tips; i++) {
    const past = i - MAX_WAITING_TIPS
    if (past > 0) await readAsPaid(t, past, true)
    last = await tip(t, s, { cents: 1 })
    if (past > 0) await readAsPaid(t, past, false)
  }
  const total = BigInt(last!.receipt.cumulativeAfter)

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

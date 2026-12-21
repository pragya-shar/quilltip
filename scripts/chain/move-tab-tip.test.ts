import { convexTest } from 'convex-test'
import { it, expect } from 'vitest'
import { api } from '../../convex/_generated/api'
import schema from '../../convex/schema'
import { seedAddress } from './fixtures'
import {
  as,
  earnings,
  ev,
  HIGHLIGHT,
  ingest,
  modules,
  prepare,
  receiptStatuses,
  seed,
  submit,
  TOKEN,
  voucherRow,
  withTabEnv,
  WRITER,
} from './tab-kit'

withTabEnv()

it.each(['article', 'line'])(
  'an accepted %s voucher still pays its original wallet after an article move',
  async (kind) => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    const p = await prepare(t, s, {
      cents: 10,
      highlight: kind === 'line' ? HIGHLIGHT : undefined,
    })
    const a = await submit(t, s, p)
    expect(p.writer).toBe(WRITER)
    const next = seedAddress(127)
    // The move is already confirmed by the time this accepted receipt settles.
    await t.run(async ({ db }) => {
      await db.patch(s.authorId, { stellarAddress: next })
      await db.patch(s.chainArticleId, { authorAddress: next })
    })
    expect((await voucherRow(t)).writerAddress).toBe(WRITER)
    const gross = BigInt(1000000)
    const settlement = ev.tabSettled({
      writer: WRITER,
      cumulative: gross,
      paidAfter: gross,
      gross,
      fee: BigInt(25000),
    })
    await ingest(t, settlement)
    await ingest(t, settlement)
    expect(await receiptStatuses(t)).toEqual(['SETTLED'])
    expect((await t.run((ctx) => ctx.db.get(a.receiptId)))?.writerAddress).toBe(
      WRITER
    )
    expect(await earnings(t, s.authorId)).toMatchObject({
      tabTipCount: 1,
      tabSettledBaseUnits: { [TOKEN]: '975000' },
    })
    const paginationOpts = { cursor: null, numItems: 10 }
    for (const role of ['reader', 'writer'] as const) {
      const me = as(t, role === 'reader' ? s.readerId : s.authorId)
      const response = await me.query(api.activity.mine, {
        role,
        paginationOpts,
      })
      expect(response.page).toMatchObject([
        {
          role,
          state: 'on-chain',
          baseUnits: { gross: '1000000', net: '975000' },
        },
      ])
    }
  }
)

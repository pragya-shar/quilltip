/// <reference types="vite/client" />
/**
 * One tip the reader sent, by its receipt's id (`activity.sent`): the row
 * `activity.mine` gives for it, to its reader only. Every other question has
 * the same answer: null.
 */
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { api } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import { TIPPER } from '../chain/fixtures'
import { TAB } from '../chain/tab-kit'
import {
  EPOCH,
  as,
  loopWorld,
  setStatus,
  tip,
  type LoopWorld,
} from './loop-kit'

beforeEach(() => {
  vi.stubEnv('CHAIN_EPOCH', EPOCH)
  vi.stubEnv('TAB_CONTRACT_ID', TAB)
  return () => vi.unstubAllEnvs()
})

/** Two readers, the first with a list the server gives. */
async function world() {
  const w = await loopWorld(2)
  await w.t.run(async (ctx) => {
    await ctx.db.patch(w.readers[0]!, {
      stellarAddress: TIPPER,
      stellarAddressVerifiedAt: 1,
      stellarAddressVerifiedNetwork: 'Test SDF Network ; September 2015',
    })
    await ctx.db.patch(w.accounts[0]!, {
      readerAddress: TIPPER,
      tabContractId: TAB,
    })
  })
  return w
}
const sent = (w: LoopWorld, who: Id<'users'>, receiptId: string) =>
  as(w.t, who).query(api.activity.sent, { receiptId })
const listed = async (w: LoopWorld) =>
  (
    await as(w.t, w.readers[0]!).query(api.activity.mine, {
      role: 'reader',
      paginationOpts: { numItems: 20, cursor: null },
    })
  ).page

describe('one tip the reader sent', () => {
  test('is the row their list gives for it, whatever its place or state', async () => {
    const w = await world()
    const line = await tip(w, { reader: 0, sentence: 0 })
    const whole = await tip(w, { reader: 0, articleId: w.articles[1]! })
    const refused = await tip(w, { reader: 0 })
    await setStatus(w, refused.receiptId, 'REJECTED')
    // One whose article has no public link now.
    await w.t.run((ctx) => ctx.db.patch(w.articles[1]!, { published: false }))
    const rows = await listed(w)
    expect(rows).toHaveLength(3)
    for (const { receiptId } of [line, whole, refused]) {
      const row = rows.find((entry) => entry.id === receiptId)
      expect(row).toBeDefined()
      expect(await sent(w, w.readers[0]!, receiptId)).toEqual(row)
    }
  })

  test('is for its reader only: another reader, its writer and a visitor get null', async () => {
    const w = await world()
    const { receiptId } = await tip(w, { reader: 0 })
    for (const who of [w.readers[1]!, w.writer, w.otherWriter])
      expect(await sent(w, who, receiptId)).toBeNull()
    expect(await w.t.query(api.activity.sent, { receiptId })).toBeNull()
  })

  test('of an earlier epoch, gone, or by an id that is no receipt’s is null', async () => {
    const w = await world()
    const earlier = await tip(w, { reader: 0, epoch: 'earlier' })
    const gone = await tip(w, { reader: 0 })
    await w.t.run((ctx) => ctx.db.delete(gone.receiptId))
    for (const id of [
      earlier.receiptId,
      gone.receiptId,
      w.articles[0]!,
      w.readers[0]!,
      'nonsense',
      '',
    ])
      expect(await sent(w, w.readers[0]!, id)).toBeNull()
  })
})

/// <reference types="vite/client" />
/**
 * `earnings:registrationRequestsCount`, the operator's proof after a deploy
 * that every registered article is found through its owner's 'register'
 * request (`walletsOf`): numbers only, a fixed read budget, a capped flag.
 */
import { convexTest } from 'convex-test'
import { describe, expect, it } from 'vitest'
import schema from '../../convex/schema'
import { internal } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import {
  PROOF_MAX_READS,
  PROOF_ROW_LIMIT,
  WALLET_WALK_CAP,
} from '../../convex/earnings'
import { EPOCH, WRITER, modules, seed, withTabEnv, type T } from './tab-kit'

withTabEnv()

const count = (t: T) => t.query(internal.earnings.registrationRequestsCount, {})

async function request(
  t: T,
  userId: Id<'users'>,
  chainArticleId: Id<'chainArticles'>
) {
  await t.run((ctx) =>
    ctx.db.insert('chainSubmissions', {
      network: 'TESTNET',
      chainEpoch: EPOCH,
      kind: 'register',
      userId,
      contractId: 'CCORE',
      requestId: crypto.randomUUID(),
      clientRefs: [],
      maxTime: 0,
      status: 'CONFIRMED',
      attempts: 1,
      related: [{ table: 'chainArticles', id: chainArticleId }],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    })
  )
}

const rows = (t: T) => t.run((ctx) => ctx.db.query('chainArticles').collect())

describe('earnings:registrationRequestsCount', () => {
  it('finds every registered article through its owner’s request', async () => {
    const t = convexTest(schema, modules)
    await seed(t, { open: false, requests: true })
    expect(await count(t)).toEqual({
      read: 2,
      registered: 2,
      missing: 0,
      unchecked: 0,
      ownerless: 0,
      capped: false,
    })
  })

  it('counts a registered article no request of its owner names', async () => {
    const t = convexTest(schema, modules)
    await seed(t, { open: false })
    expect(await count(t)).toMatchObject({ registered: 2, missing: 2 })
  })

  it('counts an article that is gone apart, as it has no owner to ask', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t, { open: false })
    await t.run((ctx) => ctx.db.delete(s.articleId))
    expect(await count(t)).toMatchObject({ ownerless: 1, missing: 1 })
  })

  it('counts an owner with more requests than the walk reads as unchecked', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t, { open: false, requests: true })
    const own = (await rows(t)).find((row) => row.authorAddress === WRITER)!
    for (let i = 0; i < WALLET_WALK_CAP; i++)
      await request(t, s.authorId, own._id)
    expect(await count(t)).toMatchObject({ unchecked: 1, missing: 0 })
  })

  it(`reads at most ${PROOF_ROW_LIMIT} rows and says when there are more`, async () => {
    const t = convexTest(schema, modules)
    await seed(t, { open: false, requests: true })
    const [first] = await rows(t)
    await t.run(async (ctx) => {
      for (let i = 0; i < PROOF_ROW_LIMIT; i++)
        await ctx.db.insert('chainArticles', {
          ...first!,
          _id: undefined,
          _creationTime: undefined,
          articleKey: `more-${i}`,
        } as never)
    })
    expect(await count(t)).toMatchObject({
      read: PROOF_ROW_LIMIT,
      capped: true,
    })
  })

  it('stays under a function’s document-read limit and answers numbers only', async () => {
    expect(PROOF_MAX_READS).toBeLessThan(16_384)
    const t = convexTest(schema, modules)
    await seed(t, { open: false, requests: true })
    const answer = await count(t)
    expect(Object.keys(answer).sort()).toEqual([
      'capped',
      'missing',
      'ownerless',
      'read',
      'registered',
      'unchecked',
    ])
    for (const value of Object.values(answer))
      expect(['number', 'boolean']).toContain(typeof value)
  })
})

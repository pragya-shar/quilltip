/// <reference types="vite/client" />
/**
 * `earnings:registrationRequestsCount`, the operator's proof after a deploy
 * that every registered article is found through its owner's 'register'
 * request (`walletsOf`): counts only, a fixed read budget per call, one
 * page at a time with an opaque cursor.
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

const count = (t: T, cursor?: string) =>
  t.query(
    internal.earnings.registrationRequestsCount,
    cursor === undefined ? {} : { cursor }
  )

/** Every page from the first, as the operator runs them. */
async function pages(t: T) {
  const answers = [await count(t)]
  while (answers.at(-1)!.cursor !== null)
    answers.push(await count(t, answers.at(-1)!.cursor!))
  return answers
}

/** `n` more registered rows like the seed's first, each named by a request
 * of its owner when `named`. */
async function moreRows(t: T, n: number, named: boolean) {
  const [first] = await rows(t)
  const owner = (await t.run((ctx) => ctx.db.get(first!.articleId)))!.authorId
  for (let i = 0; i < n; i++) {
    const id = await t.run((ctx) =>
      ctx.db.insert('chainArticles', {
        ...first!,
        _id: undefined,
        _creationTime: undefined,
        articleKey: `more-${i}`,
        lastSubmissionId: undefined,
      } as never)
    )
    if (named) await request(t, owner, id as Id<'chainArticles'>)
  }
}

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
      cursor: null,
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

  it(`reads at most ${PROOF_ROW_LIMIT} rows a call, and hands on a cursor while more follow`, async () => {
    const t = convexTest(schema, modules)
    await seed(t, { open: false, requests: true })
    await moreRows(t, PROOF_ROW_LIMIT, true)
    const first = await count(t)
    expect(first).toMatchObject({ read: PROOF_ROW_LIMIT, capped: true })
    expect(typeof first.cursor).toBe('string')
  })

  it('counts a table above one page in full across its pages, each row once', async () => {
    const t = convexTest(schema, modules)
    await seed(t, { open: false, requests: true })
    // Two pages and a part: 2 seeded rows (named), 100 named, 21 not.
    await moreRows(t, 100, true)
    const before = (await rows(t)).length
    await t.run(async (ctx) => {
      const [first] = await ctx.db.query('chainArticles').collect()
      for (let i = 0; i < 21; i++)
        await ctx.db.insert('chainArticles', {
          ...first!,
          _id: undefined,
          _creationTime: undefined,
          articleKey: `unnamed-${i}`,
          lastSubmissionId: undefined,
        } as never)
    })
    const answers = await pages(t)
    expect(answers.length).toBeGreaterThanOrEqual(3)
    for (const answer of answers)
      expect(answer.read).toBeLessThanOrEqual(PROOF_ROW_LIMIT)
    expect(answers.at(-1)).toMatchObject({ capped: false, cursor: null })
    const sum = (key: 'read' | 'registered' | 'missing') =>
      answers.reduce((total, answer) => total + answer[key], 0)
    expect(sum('read')).toBe(before + 21)
    expect(sum('registered')).toBe(before + 21)
    expect(sum('missing')).toBe(21)
  })

  it('leaves rows of another chain epoch out of the count, on any page', async () => {
    const t = convexTest(schema, modules)
    await seed(t, { open: false, requests: true })
    await t.run(async (ctx) => {
      const [first] = await ctx.db.query('chainArticles').collect()
      for (let i = 0; i < 3; i++)
        await ctx.db.insert('chainArticles', {
          ...first!,
          _id: undefined,
          _creationTime: undefined,
          articleKey: `old-epoch-${i}`,
          chainEpoch: `${EPOCH}-before`,
          lastSubmissionId: undefined,
        } as never)
    })
    expect(await count(t)).toMatchObject({
      read: 5,
      registered: 2,
      missing: 0,
    })
  })

  it('stays under a function’s document-read limit and answers counts and a cursor only', async () => {
    expect(PROOF_MAX_READS).toBeLessThan(16_384)
    const t = convexTest(schema, modules)
    await seed(t, { open: false, requests: true })
    const { cursor, ...answer } = await count(t)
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
    expect(cursor).toBeNull()
  })
})

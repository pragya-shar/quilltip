/// <reference types="vite/client" />
/**
 * `earnings.mine` says which wallets the writer's own articles pay
 * (`wallets`): a wallet the writer changed from that some articles still
 * pay, whether any article pays the verified wallet, and whether every
 * article was read. Only for the signed-in writer's own articles.
 */
import { convexTest } from 'convex-test'
import { describe, expect, it } from 'vitest'
import schema from '../../convex/schema'
import { api } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import { WALLET_WALK_CAP } from '../../convex/earnings'
import {
  EPOCH,
  OTHER_WRITER,
  PASSPHRASE,
  WRITER,
  as,
  modules,
  seed,
  withTabEnv,
  type T,
} from './tab-kit'

withTabEnv()

/** A second verified wallet the writer changes to. */
const NEW_WALLET = OTHER_WRITER.slice(0, 1) + 'N' + OTHER_WRITER.slice(2)

async function verify(t: T, userId: Id<'users'>, address: string) {
  await t.run((ctx) =>
    ctx.db.patch(userId, {
      stellarAddress: address,
      stellarAddressVerifiedAt: Date.now(),
      stellarAddressVerifiedNetwork: PASSPHRASE,
    })
  )
}

/** The registration request the account writes with every article's
 * chain row (`convex/chain/articles.ts`, `prepareRegister`). */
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

async function register(
  t: T,
  userId: Id<'users'>,
  articleId: Id<'articles'>,
  authorAddress: string,
  key: string
) {
  const id = await t.run((ctx) =>
    ctx.db.insert('chainArticles', {
      network: 'TESTNET',
      chainEpoch: EPOCH,
      articleId,
      articleKey: key,
      authorAddress,
      contentHash: '00'.repeat(32),
      contentVersion: 1,
      splits: [],
      totals: {},
      status: 'REGISTERED',
      updatedAt: Date.now(),
    })
  )
  await request(t, userId, id)
}

const wallets = async (t: T, userId: Id<'users'>) =>
  (await as(t, userId).query(api.earnings.mine, {}))?.wallets

describe('earnings.mine wallets', () => {
  it('a writer whose articles pay the verified wallet has no earlier one', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t, { open: false, requests: true })
    expect(await wallets(t, s.authorId)).toEqual({
      earlier: null,
      current: true,
      complete: true,
    })
  })

  it('after a change, the articles still registered to the old wallet name it, and none pays the new one', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t, { open: false, requests: true })
    await verify(t, s.authorId, NEW_WALLET)
    expect(await wallets(t, s.authorId)).toEqual({
      earlier: WRITER,
      current: false,
      complete: true,
    })
  })

  it('an article turned on for the new wallet makes it current, and the earlier one stays named', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t, { open: false, requests: true })
    await verify(t, s.authorId, NEW_WALLET)
    await register(t, s.authorId, s.unregisteredId, NEW_WALLET, 'ef'.repeat(32))
    expect(await wallets(t, s.authorId)).toEqual({
      earlier: WRITER,
      current: true,
      complete: true,
    })
  })

  it(`past ${WALLET_WALK_CAP} registration requests the answer says it is not complete`, async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t, { open: false, requests: true })
    const rows = await t.run((ctx) => ctx.db.query('chainArticles').collect())
    const own = rows.find((row) => row.authorAddress === WRITER)!
    // Retried requests for the seed's article, newest first: past the cap.
    for (let i = 0; i < WALLET_WALK_CAP; i++)
      await request(t, s.authorId, own._id)
    expect(await wallets(t, s.authorId)).toEqual({
      earlier: null,
      current: true,
      complete: false,
    })
  })

  it('reads no article: the chain row a request names is the whole answer', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t, { open: false, requests: true })
    await verify(t, s.authorId, NEW_WALLET)
    // An article's text is never read: removing the registered article
    // (the seed's other article keeps the writer a writer) changes nothing.
    await t.run(async (ctx) => {
      for (const row of await ctx.db.query('chainArticles').collect())
        if (row.articleId !== s.unregisteredId)
          await ctx.db.delete(row.articleId)
    })
    expect(await wallets(t, s.authorId)).toMatchObject({ earlier: WRITER })
  })

  it('reads only the caller’s own articles, and nothing signed out', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t, { open: false, requests: true })
    // Another writer's registered article never names a wallet for this one.
    expect((await wallets(t, s.otherAuthorId))?.earlier).toBeNull()
    expect(await t.query(api.earnings.mine, {})).toBeNull()
  })
})

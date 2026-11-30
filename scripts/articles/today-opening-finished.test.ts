/// <reference types="vite/client" />
// Runs under vitest (`bun run test:reader`, scripts/articles/convex.config.mts):
// convex-test loads the functions through `import.meta.glob`, which plain
// `bun test` does not provide.
import { convexTest } from 'convex-test'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { Doc, Id } from '../../convex/_generated/dataModel'
import type { MutationCtx } from '../../convex/_generated/server'
import schema from '../../convex/schema'
import { api } from '../../convex/_generated/api'
import shared from '../../contracts/shared/test-vectors.json'
import { seedAddress } from '../chain/fixtures'

const modules = import.meta.glob('../../convex/**/*.ts')

/** A sentence of nine words. */
const SENTENCE = 'The ledger sat in the drawer under the bread.'
const paragraph = (text: string) => ({
  type: 'paragraph',
  content: [{ type: 'text', text }],
})
/** A body of `count` paragraphs, each of `sentences` ten-word sentences. */
const body = (count: number, sentences = 3, tag = '') => ({
  type: 'doc',
  content: Array.from({ length: count }, (_, i) =>
    paragraph(
      `${tag}Part ${i + 1}: ${Array.from({ length: sentences }, () => SENTENCE).join(' ')}`
    )
  ),
})

/** Day 1000 since the epoch, at 07:00 UTC: the start of the 07:00 window. */
const NOW = 1000 * 24 * 60 * 60 * 1000 + 7 * 60 * 60 * 1000
const HOUR = 60 * 60 * 1000

// Tips run on the balance contract of the shared test vectors.
const EPOCH = 'testnet-today'
beforeEach(() => {
  vi.stubEnv('STELLAR_NETWORK', 'TESTNET')
  vi.stubEnv('NETWORK_PASSPHRASE', shared.network.passphrase)
  vi.stubEnv('CHAIN_EPOCH', EPOCH)
  vi.stubEnv('TAB_CONTRACT_ID', shared.tab_contract)
})

/** A writer's verified receiving address, one per handle. */
const addressOf = (username: string) =>
  seedAddress(
    50 + ([...username].reduce((h, c) => h * 31 + c.charCodeAt(0), 7) % 200)
  )

async function writer(ctx: MutationCtx, username: string, name?: string) {
  return ctx.db.insert('users', {
    email: `${username}@example.test`,
    username,
    name,
    stellarAddress: addressOf(username),
    stellarAddressVerifiedAt: 1,
    stellarAddressVerifiedNetwork: shared.network.passphrase,
    createdAt: 1,
    updatedAt: 1,
  })
}

/** Turns tips on for an article: registered to its writer's address. */
async function register(
  ctx: MutationCtx,
  articleId: Id<'articles'>,
  authorAddress: string,
  splits: { recipient: string; bps: number }[] = []
) {
  return ctx.db.insert('chainArticles', {
    network: 'TESTNET',
    chainEpoch: EPOCH,
    articleId,
    articleKey: articleId.padEnd(64, '0').slice(0, 64),
    authorAddress,
    contentHash: 'ab'.repeat(32),
    contentVersion: 1,
    splits,
    totals: {},
    status: 'REGISTERED',
    updatedAt: 1,
  })
}

/** A published article; tips are on unless `tips` is false. */
async function article(
  ctx: MutationCtx,
  authorId: Id<'users'>,
  username: string,
  slug: string,
  publishedAt: number,
  overrides: Partial<Doc<'articles'>> = {},
  tips = true
) {
  const id = await ctx.db.insert('articles', {
    slug,
    title: `Title ${slug}`,
    // 12 paragraphs of 30 words: longer than the opening.
    content: body(12, 3, `${slug} `),
    published: true,
    publishedAt,
    authorId,
    authorUsername: username,
    writerNotes: 'private planning notes',
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  })
  if (tips) await register(ctx, id, addressOf(username))
  return id
}

describe('a writer whose newest article the reader finished offers an older one', () => {
  test('one writer: the older, unfinished article opens', async () => {
    const t = convexTest(schema, modules)
    const [newest, older] = await t.run(async (ctx) => {
      const w = await writer(ctx, 'solo', 'Solo')
      return [
        await article(ctx, w, 'solo', 'newest', NOW - 24 * HOUR),
        await article(ctx, w, 'solo', 'older', NOW - 48 * HOUR),
      ]
    })
    // With nothing finished, the newest opens.
    const plain = await t.query(api.today.opening, { at: NOW })
    expect(plain.opening!.articleId).toBe(newest)
    const result = await t.query(api.today.opening, {
      at: NOW,
      exclude: [newest!],
    })
    expect(result.opening!.articleId).toBe(older)
  })

  test('after a one-paragraph article is held as the fallback, the older article still opens', async () => {
    // Newest first: solo's finished newest, then a one-paragraph article
    // (the fallback), then solo's older one. The older one is read past the
    // fallback because it outranks the finished one it replaces.
    const t = convexTest(schema, modules)
    const [newest, short, older] = await t.run(async (ctx) => {
      const w = await writer(ctx, 'solo', 'Solo')
      const other = await writer(ctx, 'brief', 'Brief')
      return [
        await article(ctx, w, 'solo', 'newest', NOW - 24 * HOUR),
        await article(ctx, other, 'brief', 'short', NOW - 36 * HOUR, {
          content: body(1, 3, 'short '),
        }),
        await article(ctx, w, 'solo', 'older', NOW - 48 * HOUR),
      ]
    })
    const plain = await t.query(api.today.opening, { at: NOW })
    expect(plain.opening!.articleId).toBe(newest)
    const result = await t.query(api.today.opening, {
      at: NOW,
      exclude: [newest!],
    })
    expect(result.opening!.articleId).toBe(older)
    expect(result.opening!.articleId).not.toBe(short)
  })

  test('two writers: the unfinished tippable article opens before one with tips off', async () => {
    const t = convexTest(schema, modules)
    const ids = await t.run(async (ctx) => {
      const w1 = await writer(ctx, 'one', 'One')
      const w2 = await writer(ctx, 'two', 'Two')
      return {
        w1New: await article(ctx, w1, 'one', 'w1new', NOW - 24 * HOUR),
        w1Old: await article(ctx, w1, 'one', 'w1old', NOW - 72 * HOUR),
        w2: await article(ctx, w2, 'two', 'w2', NOW - 48 * HOUR, {}, false),
      }
    })
    const result = await t.query(api.today.opening, {
      at: NOW,
      exclude: [ids.w1New],
    })
    const name = Object.entries(ids).find(
      ([, id]) => id === result.opening?.articleId
    )?.[0]
    expect(name).toBe('w1Old')
  })

  test('an unfinished article from this hour takes the place of a finished one from before it', async () => {
    const t = convexTest(schema, modules)
    const ids = await t.run(async (ctx) => {
      const w = await writer(ctx, 'hour', 'Hour')
      return {
        before: await article(ctx, w, 'hour', 'before', NOW - 24 * HOUR),
        // Inside this hour's window: read in the second pass.
        now: await article(ctx, w, 'hour', 'now', NOW + 10 * 60 * 1000),
      }
    })
    const result = await t.query(api.today.opening, {
      at: NOW + 20 * 60 * 1000,
      exclude: [ids.before],
    })
    expect(result.opening!.articleId).toBe(ids.now)
  })
})

describe('a writer whose newest unfinished article cannot open Today', () => {
  test('their older unfinished article with tips on opens instead', async () => {
    const t = convexTest(schema, modules)
    const ids = await t.run(async (ctx) => {
      const w = await writer(ctx, 'wa', 'Wa')
      const x = await writer(ctx, 'xa', 'Xa')
      return {
        newOff: await article(
          ctx,
          w,
          'wa',
          'newoff',
          NOW - 24 * HOUR,
          {},
          false
        ),
        oldOn: await article(ctx, w, 'wa', 'oldon', NOW - 48 * HOUR),
        otherOff: await article(
          ctx,
          x,
          'xa',
          'xoff',
          NOW - 36 * HOUR,
          {},
          false
        ),
      }
    })
    const result = await t.query(api.today.opening, { at: NOW })
    expect(result.opening!.articleId).toBe(ids.oldOn)
  })
})

describe('Read more on the shorter openings', () => {
  const paragraphOf = (text: string) => ({
    type: 'paragraph',
    content: [{ type: 'text', text }],
  })

  test('a one-paragraph article sends its own link at every level', async () => {
    const t = convexTest(schema, modules)
    await t.run(async (ctx) => {
      const w = await writer(ctx, 'wh', 'Wh')
      const words = Array.from({ length: 300 }, (_, i) => `w${i}`).join(' ')
      await article(ctx, w, 'wh', 'one', NOW - 24 * HOUR, {
        content: { type: 'doc', content: [paragraphOf(`${words}.`)] },
      })
    })
    const { opening } = await t.query(api.today.opening, { at: NOW })
    expect(opening!.href).toBe('/wh/one')
    expect(opening!.shorter.map((level) => level.readMoreHref)).toEqual([
      '/wh/one',
      '/wh/one',
      '/wh/one',
    ])
  })

  test('a level that shows the whole article links to its top', async () => {
    const t = convexTest(schema, modules)
    await t.run(async (ctx) => {
      const w = await writer(ctx, 'ws', 'Ws')
      await article(ctx, w, 'ws', 'short', NOW - 24 * HOUR, {
        content: {
          type: 'doc',
          content: [
            paragraphOf('The kettle sang twice and then went quiet.'),
            paragraphOf('Nobody came down to see why it had stopped.'),
          ],
        },
      })
    })
    const { opening } = await t.query(api.today.opening, { at: NOW })
    const whole = opening!.shorter.filter((level) => level.words >= 17)
    expect(whole.length).toBeGreaterThan(0)
    for (const level of whole) expect(level.readMoreHref).toBe('/ws/short')
  })
})

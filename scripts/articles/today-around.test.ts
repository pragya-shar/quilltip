/// <reference types="vite/client" />
// Today does not load the test accounts' articles that their small rows
// (`readingRoomArticles`) place. What it opens and lists must not depend on
// those rows: without any, it loads and passes over every such article. Only
// `notOffered` comes from them.
import { convexTest } from 'convex-test'
import { beforeEach, expect, test, vi } from 'vitest'
import type { Doc, Id } from '../../convex/_generated/dataModel'
import type { MutationCtx } from '../../convex/_generated/server'
import schema from '../../convex/schema'
import { api } from '../../convex/_generated/api'
import { syncReadingRoomArticle } from '../../convex/lib/readingRoomIndex'
import { CANDIDATE_PAGE } from '../../convex/lib/todayOpening'
import shared from '../../contracts/shared/test-vectors.json'
import { seedAddress } from '../chain/fixtures'

const modules = import.meta.glob('../../convex/**/*.ts')
const newTest = () => convexTest(schema, modules)
type Backend = ReturnType<typeof newTest>

const HOUR = 60 * 60 * 1000
/** Half past seven: articles of this hour come after those before it. */
const STARTS = 1000 * 24 * HOUR + 7 * HOUR
const NOW = STARTS + HOUR / 2

// Tips run on the balance contract of the shared test vectors, so some
// articles may open Today and the read can end before its last page.
beforeEach(() => {
  vi.stubEnv('STELLAR_NETWORK', 'TESTNET')
  vi.stubEnv('NETWORK_PASSPHRASE', shared.network.passphrase)
  vi.stubEnv('CHAIN_EPOCH', 'testnet-today')
  vi.stubEnv('TAB_CONTRACT_ID', shared.tab_contract)
})

/** The same numbers for the same seed, from 0 up to `n`. */
function dice(seed: number) {
  let state = seed
  return (n: number) => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0
    return Math.floor((state / 2 ** 32) * n)
  }
}

const body = (slug: string, paragraphs: number) => ({
  type: 'doc',
  content: Array.from({ length: paragraphs }, (_, i) => ({
    type: 'paragraph',
    content: [
      {
        type: 'text',
        text: `The lamp in ${slug} part ${i + 1} burned all night. The ledger sat in the drawer under the bread. Nobody came to read it by morning, and nobody asked.`,
      },
    ],
  })),
})

const writer = (ctx: MutationCtx, username: string, isTestAccount: boolean) =>
  ctx.db.insert('users', {
    username,
    isTestAccount,
    stellarAddress: seedAddress(50 + username.length),
    stellarAddressVerifiedAt: 1,
    stellarAddressVerifiedNetwork: shared.network.passphrase,
    createdAt: 1,
    updatedAt: 1,
  })

async function publish(
  ctx: MutationCtx,
  authorId: Id<'users'>,
  slug: string,
  over: Partial<Doc<'articles'>>
) {
  const id = await ctx.db.insert('articles', {
    slug,
    title: `Title ${slug}`,
    content: body(slug, 12),
    published: true,
    authorId,
    authorUsername: 'copy',
    createdAt: 1,
    updatedAt: 1,
    ...over,
  })
  await syncReadingRoomArticle(ctx, id, await ctx.db.get(id))
  return id
}

/** One call's answer, `notOffered` apart, and what it loaded. */
const today = (t: Backend, exclude: string[], at = NOW) =>
  t.query(async (ctx) => {
    const { notOffered, ...answer } = await ctx.runQuery(api.today.opening, {
      at,
      exclude,
    })
    const { documentsRead, bytesRead } = await ctx.meta.getTransactionMetrics()
    return {
      answer,
      notOffered,
      documents: documentsRead.used,
      bytes: bytesRead.used,
    }
  })

test.each(
  [
    // [articles, of how many different times]: pages of 50 begin and end
    // among equal times, up to a page that is one time only.
    [30, 6],
    [120, 9],
    [230, 40],
    [230, 3],
  ].flatMap(([size, times]) =>
    [1, 2, 3, 4, 5, 6].map((seed) => [size!, times!, seed] as const)
  )
)(
  'Today opens the same without the small rows of the test accounts: %i articles at %i times, catalogue %i',
  async (size, times, seed) => {
    let fewer = 0
    const roll = dice(seed * 7919 + size + times)
    const t = newTest()
    const ids = await t.run(async (ctx) => {
      const writers: Id<'users'>[] = []
      for (let i = 0; i < 16; i++)
        writers.push(await writer(ctx, `writer${i}`, roll(10) < 2 + seed))
      const at = Array.from({ length: times }, () =>
        // Most before the hour, some in it, one at its first moment.
        roll(5) ? STARTS - roll(5 * HOUR) : STARTS + roll(HOUR)
      )
      at[0] = STARTS
      const made: Id<'articles'>[] = []
      for (let i = 0; i < size; i++)
        made.push(
          await publish(ctx, writers[roll(16)]!, `a${i}`, {
            publishedAt: at[roll(times)]!,
            ...(roll(4) ? {} : { content: body(`a${i}`, 1 + roll(3)) }),
            ...(roll(20) ? {} : { slug: ' ' }),
            ...(roll(20) ? {} : { title: 'Untitled' }),
          })
        )
      return made
    })
    const lists = [0, 1, 20].map((count) =>
      Array.from({ length: count }, () => ids[roll(ids.length)]! as string)
    )
    const placed = []
    for (const list of lists) placed.push(await today(t, list))
    await t.run(async (ctx) => {
      for (const { _id } of await ctx.db.query('readingRoomArticles').collect())
        await ctx.db.delete(_id)
    })
    for (const [i, list] of lists.entries()) {
      const all = await today(t, list)
      expect(placed[i]!.answer, `catalogue ${seed}`).toEqual(all.answer)
      expect(all.answer.opening).not.toBeNull()
      fewer += all.bytes - placed[i]!.bytes
    }
    // The same answers, for less.
    expect(fewer).toBeGreaterThan(0)
  }
)

test("Today loads no test account's article, also for a reader with a skip list", async () => {
  const t = newTest()
  const own = await t.run(async (ctx) => {
    for (let i = 0; i < 14; i++) {
      const tester = await writer(ctx, `t${i}`, true)
      for (let k = 0; k < 3; k++)
        await publish(ctx, tester, `t${i}-${k}`, {
          publishedAt: STARTS - i * 60_000 - k,
        })
    }
    const ids = []
    for (const [i, name] of ['noor', 'mira'].entries())
      ids.push(
        await publish(ctx, await writer(ctx, name, false), name, {
          publishedAt: STARTS - 5 * HOUR - i,
        })
      )
    return ids
  })
  for (const list of [[], [own[0]!]]) {
    const { answer, documents } = await today(t, list)
    expect(answer.opening?.title).toMatch(/^Title (noor|mira)$/)
    // 14 accounts and their 42 small rows; then the 2 articles, and a writer
    // for each of them that is asked for.
    expect(documents - 14 - 42).toBeGreaterThanOrEqual(3)
    expect(documents - 14 - 42).toBeLessThanOrEqual(4)
  }
})

test('a page that ends among equal publish times loses none of them, also beside a test account', async () => {
  const t = newTest()
  await t.run(async (ctx) => {
    const many = await writer(ctx, 'many', false)
    for (let i = 0; i < CANDIDATE_PAGE - 1; i++)
      await publish(ctx, many, `many-${i}`, { publishedAt: STARTS - 1 - i })
    // One of these four ends the first page. The tester's stands among them.
    for (const name of ['noor', 'mira', 'tester', 'ines', 'owen'])
      await publish(ctx, await writer(ctx, name, name === 'tester'), name, {
        publishedAt: STARTS - HOUR,
      })
  })
  const { answer } = await today(t, [])
  expect(
    [answer.opening!, ...answer.more]
      .map(({ author }) => author.username)
      .sort()
  ).toEqual(['ines', 'many', 'mira', 'noor', 'owen'])
})

test('Today is the same for the last moment of the hour as for now', async () => {
  let inHour = 0
  for (let seed = 1; seed <= 20; seed++) {
    const roll = dice(seed * 104729)
    const t = newTest()
    const ids = await t.run(async (ctx) => {
      const writers: Id<'users'>[] = []
      for (let i = 0; i < 6; i++)
        writers.push(await writer(ctx, `writer${i}`, !roll(4)))
      const made: string[] = []
      // Few before the hour, so those of the hour, up to now, count too.
      for (let i = 0; i < 8; i++)
        made.push(
          await publish(ctx, writers[roll(6)]!, `a${i}`, {
            publishedAt: roll(2)
              ? STARTS - 1 - roll(HOUR)
              : NOW - roll(HOUR / 2),
          })
        )
      made.push(
        await publish(ctx, writers[0]!, 'just-now', { publishedAt: NOW })
      )
      return made
    })
    for (const list of [[], [ids[roll(9)]!]]) {
      const now = await today(t, list)
      expect((await today(t, list, STARTS + HOUR - 1)).answer).toEqual(
        now.answer
      )
      if ((now.answer.opening?.publishedAt ?? 0) >= STARTS) inHour++
    }
  }
  expect(inHour).toBeGreaterThan(0)
})

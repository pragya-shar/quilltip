/// <reference types="vite/client" />
// The image host count (#946): its pages stay under Convex's read limit with
// rows of the maximum size, and a page Convex did not read in full stops the
// count, as the user text counts do. In memory (convex-test), under Convex's
// own transaction limits; nothing reaches a deployment.
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { internal } from '../../convex/_generated/api'
import { IMAGE_HOST_PAGE_SIZE } from '../../convex/articleImageHosts'
import { INCOMPLETE_PAGE_ERROR } from '../../convex/lib/completePage'

// Which page reports a split: articles, users, or none.
const split = vi.hoisted(() => ({
  on: null as 'articles' | 'users' | null,
}))
vi.mock('../../convex/lib/completePage', async (load) => {
  const real = await load<typeof import('../../convex/lib/completePage')>()
  return {
    ...real,
    requireCompletePage: <T extends { page: object[] }>(result: T) => {
      const table = result.page.some((row) => 'email' in row)
        ? 'users'
        : result.page.some((row) => 'content' in row)
          ? 'articles'
          : null
      return real.requireCompletePage({
        ...result,
        pageStatus:
          split.on !== null && split.on === table ? 'SplitRequired' : null,
      })
    },
  }
})

const modules = import.meta.glob('../../convex/**/*.ts')
const OWN = 'https://own-deployment-123.convex.cloud'

beforeEach(() => vi.stubEnv('CONVEX_CLOUD_URL', OWN))
afterEach(() => {
  vi.unstubAllEnvs()
  split.on = null
})

const big = 'b'.repeat(1_000_000)
const ROWS = 20

/** No schema: each row holds only the fields the count reads. */
async function rows(t: ReturnType<typeof convexTest>, size: 'large' | 'small') {
  const pad = size === 'large' ? big : 'b'
  for (let n = 0; n < ROWS; n++) {
    await t.run((ctx) =>
      ctx.db.insert('users', {
        email: `host-${n}@example.test`,
        avatar: `${OWN}/api/storage/photo-${n}`,
        bio: pad,
      } as never)
    )
    await t.run((ctx) =>
      ctx.db.insert('articles', {
        published: true,
        content: {
          type: 'doc',
          content: [
            { type: 'paragraph', content: [{ type: 'text', text: pad }] },
          ],
        },
      } as never)
    )
  }
}

describe('countImageHosts pages (#946)', () => {
  test('a page of the largest rows takes at most half the read limit', () => {
    const MiB = 1024 * 1024
    // Convex: a document is at most 1 MiB; a query reads at most 16 MiB.
    expect(IMAGE_HOST_PAGE_SIZE * MiB).toBeLessThanOrEqual((16 * MiB) / 2)
  })

  test('a page stays under the read limit with rows of almost 1 MiB', async () => {
    const t = convexTest({ modules, transactionLimits: true })
    await rows(t, 'large')
    const result = await t.action(
      internal.articleImageHosts.countImageHosts,
      {}
    )
    expect(result.articles).toEqual({ published: ROWS, draft: 0 })
    expect(result.avatars).toEqual([
      { host: 'own-deployment-123.convex.cloud', allowed: ROWS, refused: 0 },
    ])
  }, 120_000)

  test.each(['articles', 'users'] as const)(
    'a %s page not read in full stops the count with no result',
    async (on) => {
      const t = convexTest({ modules })
      await rows(t, 'small')
      split.on = on
      let result: unknown = null
      const outcome = await t
        .action(internal.articleImageHosts.countImageHosts, {})
        .then(
          (value) => {
            result = value
            return 'returned'
          },
          (error: unknown) => String(error)
        )
      expect(result).toBeNull()
      expect(outcome).toContain(INCOMPLETE_PAGE_ERROR)
    }
  )

  test('with every page read in full, the same count returns', async () => {
    const t = convexTest({ modules })
    await rows(t, 'small')
    const result = await t.action(
      internal.articleImageHosts.countImageHosts,
      {}
    )
    expect(result.articles.published).toBe(ROWS)
  })
})

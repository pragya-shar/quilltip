/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { describe, expect, test, vi } from 'vitest'
import schema from '../../convex/schema'
import { api } from '../../convex/_generated/api'
import { CORE } from './fixtures'
import { as, modules, seed, withTabEnv, type Seeded, type T } from './tab-kit'

withTabEnv()

const highlight = {
  text: 'Lighthouse',
  startOffset: 0,
  endOffset: 10,
  startContainerPath: 'text.1',
  endContainerPath: 'text.11',
}
const atLimit = 'x'.repeat(48) + '🪶'
const overLimit = 'x'.repeat(49) + '🪶'
const imageOrigin = 'https://images.example.test/'

function tipArgs(s: Seeded) {
  return {
    requestId: 'fixture-copy-tip',
    articleId: s.articleId,
    amountCents: 10,
  }
}

const writers = [
  {
    label: 'direct article',
    tables: ['tips'] as const,
    prepare: (t: T, s: Seeded) =>
      as(t, s.readerId).mutation(api.tipsV2.prepareDirectTip, tipArgs(s)),
  },
  {
    label: 'direct passage',
    tables: ['highlightTips'] as const,
    prepare: (t: T, s: Seeded) =>
      as(t, s.readerId).mutation(api.tipsV2.prepareHighlightTip, {
        ...tipArgs(s),
        highlight,
      }),
  },
  {
    label: 'batch article and passage',
    tables: ['tips', 'highlightTips'] as const,
    prepare: (t: T, s: Seeded) =>
      as(t, s.readerId).mutation(api.tipsV2.prepareBatch, {
        requestId: 'fixture-copy-batch',
        items: [
          { articleId: s.articleId, amountCents: 10 },
          { articleId: s.articleId, amountCents: 10, highlight },
        ],
      }),
  },
  {
    label: 'balance article',
    tables: ['tips'] as const,
    prepare: (t: T, s: Seeded) =>
      as(t, s.readerId).mutation(api.tabs.prepareTip, {
        ...tipArgs(s),
        keyId: 0,
      }),
  },
  {
    label: 'balance passage',
    tables: ['highlightTips'] as const,
    prepare: (t: T, s: Seeded) =>
      as(t, s.readerId).mutation(api.tabs.prepareTip, {
        ...tipArgs(s),
        keyId: 0,
        highlight,
      }),
  },
]

describe.each(writers)('$label snapshots', ({ prepare, tables }) => {
  test.each([
    {
      label: 'at the limits',
      name: atLimit,
      avatar: imageOrigin.padEnd(512, 'x'),
      expectedName: atLimit,
      over: false,
    },
    {
      label: 'over the limits at a supplementary character',
      name: overLimit,
      avatar: imageOrigin.padEnd(513, 'x'),
      expectedName: 'x'.repeat(49),
      over: true,
    },
  ])(
    'bounds presentation fields $label',
    async ({ name, avatar, expectedName, over }) => {
      const t = convexTest(schema, modules)
      const s = await seed(t)
      vi.stubEnv('CORE_CONTRACT_ID', CORE)
      await t.run(async (ctx) => {
        await ctx.db.patch(s.authorId, { name, avatar })
        await ctx.db.patch(s.readerId, {
          name: undefined,
          username: name,
          avatar,
        })
        await ctx.db.patch(s.articleId, {
          content: {
            type: 'doc',
            content: [
              {
                type: 'paragraph',
                content: [{ type: 'text', text: 'Lighthouse notes.' }],
              },
            ],
          },
        })
        const config = (await ctx.db.query('chainConfig').first())!
        await ctx.db.patch(config._id, { coreContractId: CORE })
      })
      await prepare(t, s)
      for (const table of tables) {
        const row = await t.run((ctx) => ctx.db.query(table).unique())
        expect(row).toMatchObject({
          amountCents: 10,
          grossBaseUnits: '1000000',
          authorName: expectedName,
          tipperName: expectedName,
        })
        expect(row?.authorAvatar).toBe(over ? undefined : avatar)
        expect(row?.tipperAvatar).toBe(over ? undefined : avatar)
      }
      expect(await t.run((ctx) => ctx.db.get(s.authorId))).toMatchObject({
        name,
        avatar,
      })
      expect(await t.run((ctx) => ctx.db.get(s.readerId))).toMatchObject({
        username: name,
        avatar,
      })
    }
  )
})

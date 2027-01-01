/// <reference types="vite/client" />
import { testReader } from '../chain/fixtures/liveCaller'
import { convexTest } from 'convex-test'
import { expect, test } from 'vitest'
import schema from '../../convex/schema'
import { getSchema, getText, getTextSerializersFromSchema } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { estimateReadingMinutes } from '../../lib/reading-time'
import { api } from '../../convex/_generated/api'
import { publishDraft } from './publishDraft'

const modules = import.meta.glob('../../convex/**/*.ts')
const body = (words: number) => ({
  type: 'doc',
  content: [
    {
      type: 'paragraph',
      content: [{ type: 'text', text: Array(words).fill('word').join(' ') }],
    },
  ],
})

const minutesOf = async (
  t: ReturnType<typeof convexTest<typeof schema.tables>>,
  username: string
) =>
  (await t.query(api.writerPage.page, { username }))?.articles.map(
    ({ readMinutes }) => readMinutes
  )

test('a published article without a stored estimate is counted from its text', async () => {
  const t = convexTest(schema, modules)
  await t.run(async (ctx) => {
    const authorId = await ctx.db.insert('users', {
      email: 'legacy@example.test',
      username: 'legacy-writer',
      createdAt: 1,
      updatedAt: 1,
    })
    await ctx.db.insert('articles', {
      title: 'Legacy minutes',
      slug: 'legacy-minutes',
      content: body(1298),
      published: true,
      publishedAt: 1,
      authorId,
      authorUsername: 'legacy-writer',
      createdAt: 1,
      updatedAt: 1,
    })
  })
  expect(await minutesOf(t, 'legacy-writer')).toEqual([7])
})

test('saved draft edits set the reading estimate on the writer page, and published articles stay fixed', async () => {
  const t = convexTest(schema, modules)
  const authorId = await t.run((ctx) =>
    ctx.db.insert('users', {
      email: 'reading-time@example.test',
      username: 'reading-time-writer',
      name: 'Reading Time Writer',
      stellarAddress: 'G' + 'A'.repeat(55),
      // The writer proved control of this address on testnet.
      stellarAddressVerifiedAt: 1,
      stellarAddressVerifiedNetwork: 'Test SDF Network ; September 2015',
      createdAt: 1,
      updatedAt: 1,
    })
  )
  const author = testReader(t, authorId)
  const title = 'Counting the minutes'
  const id = await author.mutation(api.articles.saveDraft, {
    title,
    content: body(1),
  })
  await author.mutation(api.articles.saveDraft, {
    id,
    title,
    content: body(201),
  })
  const minutes = () => minutesOf(t, 'reading-time-writer')
  expect(await minutes()).toEqual([])
  await publishDraft(author, id)
  expect(await minutes()).toEqual([2])
  await expect(
    author.mutation(api.articles.saveDraft, {
      id,
      title,
      content: body(401),
    })
  ).rejects.toThrow()
  expect(
    (await author.query(api.articles.getArticleById, { id }))?.readTime
  ).toBe(2)
  expect(await minutes()).toEqual([2])
})

test('formatted fragments, rich blocks and hard breaks match editor word boundaries', async () => {
  const { estimateArticleReadingMinutes } =
    await import('../../lib/reading-time')
  const content = {
    type: 'doc',
    content: [
      {
        type: 'heading',
        content: [{ type: 'text', text: 'word '.repeat(198).trim() }],
      },
      {
        type: 'blockquote',
        content: [
          {
            type: 'paragraph',
            content: [
              { type: 'text', text: 'sun' },
              { type: 'text', text: 'light', marks: [{ type: 'bold' }] },
              { type: 'hardBreak' },
              {
                type: 'text',
                text: 'moon',
                marks: [
                  { type: 'link', attrs: { href: 'https://example.test' } },
                ],
              },
            ],
          },
        ],
      },
    ],
  }
  const editorSchema = getSchema([StarterKit])
  const editorMinutes = () =>
    estimateReadingMinutes(
      getText(editorSchema.nodeFromJSON(content), {
        textSerializers: getTextSerializersFromSchema(editorSchema),
      })
    )
  expect(editorMinutes()).toBe(1)
  expect(estimateArticleReadingMinutes(content)).toBe(1)
  content.content.push({
    type: 'paragraph',
    content: [{ type: 'text', text: 'star' }],
  })
  expect(editorMinutes()).toBe(2)
  expect(estimateArticleReadingMinutes(content)).toBe(2)
})

test.each([
  null,
  {},
  { type: 'doc', content: [] },
  {
    type: 'doc',
    content: [{ type: 'image', attrs: { alt: 'Not body words' } }],
  },
])(
  'empty or non-text content retains a one-minute minimum: %j',
  async (content) => {
    const { estimateArticleReadingMinutes } =
      await import('../../lib/reading-time')
    expect(estimateArticleReadingMinutes(content)).toBe(1)
  }
)

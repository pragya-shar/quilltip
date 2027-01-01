/// <reference types="vite/client" />
import { testReader } from '../chain/fixtures/liveCaller'
import { convexTest } from 'convex-test'
import { expect, test } from 'vitest'
import schema from '../../convex/schema'
import { getSchema, getText, getTextSerializersFromSchema } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { toReadArticle } from '../../components/read/readModel'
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

/** `words` words in paragraphs of fifty. */
const story = (words: number) => ({
  type: 'doc',
  content: Array.from({ length: Math.ceil(words / 50) }, (_, at) => ({
    type: 'paragraph',
    content: [
      {
        type: 'text',
        text: Array(Math.min(50, words - at * 50))
          .fill('lantern')
          .join(' '),
      },
    ],
  })),
})

test.each([
  ['is too low', 1298, 1, 7],
  ['is missing', 1298, undefined, 7],
  ['is too high', 150, 99, 1],
  ['is right', 450, 3, 3],
])(
  'an article whose stored number of minutes %s tells the minutes of its text on every page',
  async (_, words, readTime, minutes) => {
    const t = convexTest(schema, modules)
    const username = 'keeper'
    const slug = 'the-lantern'
    const id = await t.run(async (ctx) => {
      const authorId = await ctx.db.insert('users', {
        email: 'keeper@example.test',
        username,
        createdAt: 1,
        updatedAt: 1,
      })
      return ctx.db.insert('articles', {
        title: 'The lantern',
        slug,
        content: story(words),
        searchContent: 'The lantern',
        published: true,
        publishedAt: 1,
        authorId,
        authorUsername: username,
        readTime,
        createdAt: 1,
        updatedAt: 1,
      })
    })
    const day = 24 * 60 * 60 * 1000
    const today = await t.query(api.today.opening, { at: 2 * day })
    const found = await t.query(api.search.find, { q: 'lantern' })
    const article = await t.query(api.articles.getArticleBySlug, {
      username,
      slug,
    })
    expect({
      today: today.opening?.readMinutes,
      search: found.articles.map((row) => row.readMinutes),
      writer: await minutesOf(t, username),
      article: toReadArticle(article!).readTime,
    }).toEqual({
      today: minutes,
      search: [minutes],
      writer: [minutes],
      article: `${minutes} min read`,
    })
    // The stored number stays as it is, for a page that is already open.
    expect((await t.run((ctx) => ctx.db.get(id)))?.readTime).toBe(readTime)
  }
)

test('an article read without its text tells no minutes', () => {
  const read = {
    _id: 'a1',
    slug: 'the-lantern',
    title: 'The lantern',
    readTime: 6,
    author: { username: 'keeper' },
  }
  expect(toReadArticle(read).readTime).toBeNull()
  expect(toReadArticle({ ...read, content: story(450) }).readTime).toBe(
    '3 min read'
  )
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

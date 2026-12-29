/// <reference types="vite/client" />
// Runs under vitest (`bun run test:reader`): convex-test loads the
// functions through `import.meta.glob`.
import { convexTest } from 'convex-test'
import { expect, test, vi } from 'vitest'
import type { Id } from '../../convex/_generated/dataModel'
import type { MutationCtx } from '../../convex/_generated/server'
import { textVersion, wordsAnchor } from '../../lib/passages/textVersion'
import { sentenceSearch } from '../../convex/lib/searchSentence'
import schema from '../../convex/schema'
import { api, internal } from '../../convex/_generated/api'
import { syncReadingRoomWriter } from '../../convex/lib/readingRoomIndex'
import {
  SEARCH_LIMIT,
  SEARCH_QUERY_MAX,
  SEARCH_TERMS_MAX,
  WRITER_LIMIT,
  searchQueryOf,
} from '../../convex/search'

const modules = import.meta.glob('../../convex/**/*.ts')

const body = (word: string) => ({
  type: 'doc',
  content: [
    {
      type: 'paragraph',
      content: [{ type: 'text', text: `The ${word} came on every evening.` }],
    },
    {
      type: 'paragraph',
      content: [{ type: 'text', text: 'A second paragraph.' }],
    },
  ],
})

async function article(
  ctx: MutationCtx,
  authorId: Id<'users'>,
  slug: string,
  word: string,
  over: { published?: boolean; title?: string } = {}
) {
  const title = over.title ?? `About the ${word}`
  return ctx.db.insert('articles', {
    slug,
    title,
    content: body(word),
    excerpt: `An article about the ${word}.`,
    published: over.published ?? true,
    publishedAt: 1,
    authorId,
    authorUsername: 'noor',
    searchContent: `${title} ${word} evening`,
    createdAt: 1,
    updatedAt: 1,
  })
}

test('published articles that match, with their writer and first sentence; never drafts or placeholders', async () => {
  const t = convexTest(schema, modules)
  const id = await t.run(async (ctx) => {
    const noor = await ctx.db.insert('users', {
      email: 'noor@example.test',
      username: 'noor',
      name: 'Noor Haddad',
      createdAt: 1,
      updatedAt: 1,
    })
    await article(ctx, noor, 'draft', 'lighthouse', { published: false })
    await article(ctx, noor, 'untitled', 'lighthouse', { title: 'Untitled' })
    await article(ctx, noor, 'bread', 'bread')
    return article(ctx, noor, 'light', 'lighthouse')
  })
  expect(await t.query(api.search.find, { q: 'lighthouse' })).toEqual({
    writers: [],
    articles: [
      {
        articleId: id,
        title: 'About the lighthouse',
        href: '/noor/light',
        first: 'The lighthouse came on every evening.',
        writer: { name: 'Noor Haddad', username: 'noor' },
        readMinutes: expect.any(Number),
      },
    ],
    library: null,
    // No reading index here: the answer says so.
    incomplete: true,
  })
  expect(await t.query(api.search.find, { q: 'zebra' })).toEqual({
    writers: [],
    articles: [],
    library: null,
    incomplete: true,
  })
  // An empty query reads nothing, not even the index's state.
  expect(await t.query(api.search.find, { q: '   ' })).toEqual({
    writers: [],
    articles: [],
    library: null,
    incomplete: false,
  })
})

test(`at most ${SEARCH_LIMIT} results, and a long query is cut, not refused`, async () => {
  const t = convexTest(schema, modules)
  await t.run(async (ctx) => {
    const noor = await ctx.db.insert('users', {
      email: 'noor@example.test',
      username: 'noor',
      createdAt: 1,
      updatedAt: 1,
    })
    for (let i = 0; i < SEARCH_LIMIT + 5; i++)
      await article(ctx, noor, `lamp-${i}`, 'lamp')
  })
  expect((await t.query(api.search.find, { q: 'lamp' })).articles).toHaveLength(
    SEARCH_LIMIT
  )
  const long = `lamp ${'x'.repeat(500)}`
  await expect(t.query(api.search.find, { q: long })).resolves.toMatchObject({
    writers: expect.any(Array),
    articles: expect.any(Array),
  })
})

async function writer(
  ctx: MutationCtx,
  username: string,
  name?: string,
  publishes: boolean | 'placeholder' | 'unindexed' = true
) {
  const id = await ctx.db.insert('users', {
    email: `${username}@example.test`,
    username,
    usernameLower: username.toLowerCase(),
    name,
    createdAt: 1,
    updatedAt: 1,
  })
  if (publishes) {
    await ctx.db.insert('articles', {
      slug: `${username}-first`,
      title: publishes === 'placeholder' ? 'Untitled' : 'First light',
      content: body('kettle'),
      published: true,
      publishedAt: 1,
      authorId: id,
      authorUsername: username,
      searchContent: 'First light kettle',
      createdAt: 1,
      updatedAt: 1,
    })
    if (publishes === true)
      await syncReadingRoomWriter(ctx, (await ctx.db.get(id))!, true)
  }
  return id
}

const complete = (ctx: MutationCtx) =>
  ctx.db.insert('readingRoomIndexState', {
    version: 1,
    cursor: null,
    complete: true,
  })

test('writers by the start of their handle; never one with nothing published', async () => {
  const t = convexTest(schema, modules)
  await t.run(async (ctx) => {
    await writer(ctx, 'noor', 'Noor Haddad')
    await writer(ctx, 'noorbook', 'Draft Only', false)
    await writer(ctx, 'sam', 'Sam Noor')
  })
  // With the reading index incomplete, only handles are read.
  expect(await t.query(api.search.find, { q: 'NOO' })).toMatchObject({
    writers: [{ name: 'Noor Haddad', username: 'noor', href: '/noor' }],
  })
})

test('once the reading index is complete, a word inside a name finds its writer', async () => {
  const t = convexTest(schema, modules)
  await t.run(async (ctx) => {
    await writer(ctx, 'noor', 'Noor Haddad')
    await writer(ctx, 'sam', 'Sam Noor')
    await ctx.db.insert('readingRoomIndexState', {
      version: 1,
      cursor: null,
      complete: true,
    })
  })
  const found = await t.query(api.search.find, { q: 'noor' })
  // The handle that is the whole query ranks first.
  expect(found.writers.map((w) => w.username)).toEqual(['noor', 'sam'])
  expect(
    (await t.query(api.search.find, { q: 'haddad' })).writers
  ).toMatchObject([{ username: 'noor' }])
  // Every word must be there.
  expect((await t.query(api.search.find, { q: 'noor x' })).writers).toEqual([])
})

test(`at most ${WRITER_LIMIT} writers`, async () => {
  const t = convexTest(schema, modules)
  await t.run(async (ctx) => {
    for (const name of ['ana', 'anabel', 'anaya', 'anatole', 'anais'])
      await writer(ctx, name)
  })
  const { writers } = await t.query(api.search.find, { q: 'ana' })
  expect(writers).toHaveLength(WRITER_LIMIT)
  expect(writers[0]!.username).toBe('ana')
})

test('a writer with only a placeholder article is never found', async () => {
  for (const indexed of [false, true]) {
    const t = convexTest(schema, modules)
    await t.run(async (ctx) => {
      await writer(ctx, 'noor', 'Noor Haddad')
      await writer(ctx, 'noorish', 'Noor Draft', 'placeholder')
      if (indexed) await complete(ctx)
    })
    const { writers, incomplete } = await t.query(api.search.find, {
      q: 'noor',
    })
    expect(writers.map((w) => w.username)).toEqual(['noor'])
    expect(incomplete).toBe(!indexed)
  }
})

test('a leading "@" on a handle is ignored, in either form', async () => {
  const t = convexTest(schema, modules)
  await t.run(async (ctx) => {
    await writer(ctx, 'noor', 'Noor Haddad')
    await complete(ctx)
  })
  for (const q of ['@noor', '＠noor', '@@NOOR'])
    expect((await t.query(api.search.find, { q })).writers, q).toMatchObject([
      { username: 'noor' },
    ])
})

test('accents and case do not count in a name', async () => {
  const t = convexTest(schema, modules)
  await t.run(async (ctx) => {
    await writer(ctx, 'rc', 'Renée Côté')
    await complete(ctx)
  })
  // The writer index holds the name with and without accents.
  for (const q of ['renee', 'RENÉE', 'cote', 'CÔTÉ', 'renee cote'])
    expect((await t.query(api.search.find, { q })).writers, q).toMatchObject([
      { username: 'rc' },
    ])
})

test('a name is found among many writers who share a piece of it', async () => {
  const t = convexTest(schema, modules)
  await t.run(async (ctx) => {
    // Twenty writers, written first, share "ann" with the one wanted. The
    // production index ranks rows by how many of the word's pieces they
    // hold; the test backend returns rows in the order written, so the
    // case stays within one read (WRITER_SCAN rows).
    for (let i = 0; i < 20; i++) await writer(ctx, `ann${i}`, `Ann ${i}`)
    await writer(ctx, 'jo', 'Joanna Price')
    await complete(ctx)
  })
  expect(
    (await t.query(api.search.find, { q: 'joanna' })).writers
  ).toMatchObject([{ username: 'jo' }])
})

test('an article link escapes its parts', async () => {
  const t = convexTest(schema, modules)
  await t.run(async (ctx) => {
    const noor = await writer(ctx, 'noor', 'Noor Haddad', false)
    await article(ctx, noor, 'café-notes', 'saffron')
  })
  expect(
    (await t.query(api.search.find, { q: 'saffron' })).articles[0]!.href
  ).toBe('/noor/caf%C3%A9-notes')
})

test('the query keeps 100 characters and 16 words, and looks at no more', () => {
  expect(searchQueryOf('  lamp \n\t post  ')).toBe('lamp post')
  const long = `${'a'.repeat(SEARCH_QUERY_MAX - 1)} hidden`
  expect(searchQueryOf(long)).toBe('a'.repeat(SEARCH_QUERY_MAX - 1))
  const many = Array.from({ length: 50 }, (_, i) => `w${i}`).join(' ')
  expect(searchQueryOf(many).split(' ')).toHaveLength(SEARCH_TERMS_MAX)
  // Past 400 characters nothing is read, so a huge query costs nothing.
  expect(searchQueryOf(`${' '.repeat(400)}lamp`)).toBe('')
})

test('fifty one-letter words still answer', async () => {
  const t = convexTest(schema, modules)
  await t.run(async (ctx) => {
    const noor = await writer(ctx, 'noor', 'Noor Haddad', false)
    await article(ctx, noor, 'lamp', 'lamp')
  })
  const q = Array.from({ length: 50 }, () => 'a').join(' ')
  await expect(t.query(api.search.find, { q })).resolves.toMatchObject({
    writers: [],
  })
})

test('restarting the index rebuilds it, and a name is then found without its accents', async () => {
  vi.useFakeTimers()
  try {
    const t = convexTest(schema, modules)
    await t.run(async (ctx) => {
      // Published, but not yet in the index, which says it is complete.
      await writer(ctx, 'rc', 'Renée Côté', 'unindexed')
      await complete(ctx)
    })
    expect((await t.query(api.search.find, { q: 'cote' })).writers).toEqual([])
    await t.mutation(internal.readingRoomIndex.restartBackfill, {})
    expect((await t.query(api.search.find, { q: 'cote' })).incomplete).toBe(
      true
    )
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    const found = await t.query(api.search.find, { q: 'cote' })
    expect(found.incomplete).toBe(false)
    expect(found.writers).toMatchObject([{ username: 'rc' }])
  } finally {
    vi.useRealTimers()
  }
})

test('a name is found even when every piece of it is shared, and ranks first', async () => {
  const t = convexTest(schema, modules)
  await t.run(async (ctx) => {
    // Thirteen "Hannah"s, written first, contain every piece of "anna".
    for (let i = 0; i < 13; i++) await writer(ctx, `h${i}`, `Hannah ${i}`)
    await writer(ctx, 'alind', 'Anna Lind')
    await complete(ctx)
  })
  const { writers } = await t.query(api.search.find, { q: 'anna' })
  // A name that starts with the word ranks before one that only holds it.
  expect(writers[0]).toMatchObject({ username: 'alind' })
})

test('a writer whose name is too long for the index is found by handle', async () => {
  const t = convexTest(schema, modules)
  await t.run(async (ctx) => {
    await writer(ctx, 'bigname', 'B'.repeat(1100))
    await complete(ctx)
  })
  expect(
    (await t.query(api.search.find, { q: 'bigname' })).writers
  ).toMatchObject([{ username: 'bigname' }])
})

test('an exact short handle is found by handle, with or without "@"', async () => {
  const t = convexTest(schema, modules)
  await t.run(async (ctx) => {
    await writer(ctx, 'jo', 'Josephine March')
    await complete(ctx)
  })
  for (const q of ['jo', '@jo'])
    expect((await t.query(api.search.find, { q })).writers, q).toMatchObject([
      { username: 'jo' },
    ])
})

test('a word typed with an accent finds the name written without one', async () => {
  const t = convexTest(schema, modules)
  await t.run(async (ctx) => {
    await writer(ctx, 'rc2', 'Renee Cote')
    await complete(ctx)
  })
  expect(
    (await t.query(api.search.find, { q: 'Rénée' })).writers
  ).toMatchObject([{ username: 'rc2' }])
})

test('writers of equal rank come in handle order', async () => {
  const t = convexTest(schema, modules)
  await t.run(async (ctx) => {
    await writer(ctx, 'zed', 'Marta Zed')
    await writer(ctx, 'amy', 'Marta Amy')
    await complete(ctx)
  })
  expect(
    (await t.query(api.search.find, { q: 'marta' })).writers.map(
      (w) => w.username
    )
  ).toEqual(['amy', 'zed'])
})

test('restarting the index mid-run starts it again from the first article', async () => {
  const t = convexTest(schema, modules)
  await t.run(async (ctx) => {
    await ctx.db.insert('readingRoomIndexState', {
      version: 1,
      cursor: 'somewhere-in-the-middle',
      complete: false,
    })
  })
  vi.useFakeTimers()
  try {
    await t.mutation(internal.readingRoomIndex.restartBackfill, {})
    const state = await t.run((ctx) =>
      ctx.db.query('readingRoomIndexState').first()
    )
    expect(state).toMatchObject({ cursor: null, complete: false })
  } finally {
    vi.useRealTimers()
  }
})

test('the query counts characters as the page does, never cutting one in half', () => {
  const emoji = '👩‍👩‍👧'.repeat(40)
  const q = searchQueryOf(emoji)
  expect(Array.from(q).length).toBeLessThanOrEqual(SEARCH_QUERY_MAX)
  // No lone surrogate at the cut.
  expect(/[\uD800-\uDBFF]$/.test(q)).toBe(false)
  expect(searchQueryOf('é'.repeat(150))).toBe('é'.repeat(SEARCH_QUERY_MAX))
})

test('a two-word name is found when its first word is common', async () => {
  const t = convexTest(schema, modules)
  await t.run(async (ctx) => {
    // Thirty writers named "Anna …", written first.
    for (let i = 0; i < 30; i++) await writer(ctx, `a${i}`, `Anna ${i}`)
    await writer(ctx, 'al', 'Anna Lind')
    await complete(ctx)
  })
  expect(
    (await t.query(api.search.find, { q: 'anna lind' })).writers.map(
      (w) => w.username
    )
  ).toEqual(['al'])
})

test('an exact phrase finds the later sentence without leaking the search into its link', async () => {
  const t = convexTest(schema, modules)
  await t.run(async (ctx) => {
    const authorId = await ctx.db.insert('users', {
      email: 'noor@example.test',
      username: 'noor',
      createdAt: 1,
      updatedAt: 1,
    })
    const id = await article(ctx, authorId, 'hello', 'morning')
    await ctx.db.patch(id, {
      title: 'Hello',
      content: {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [
              { type: 'text', text: 'What is this? Is it good or bad?' },
            ],
          },
          {
            type: 'paragraph',
            content: [
              { type: 'text', text: 'I think ' },
              { type: 'text', text: 'it’s good.', marks: [{ type: 'bold' }] },
            ],
          },
        ],
      },
      searchContent:
        'Hello What is this? Is it good or bad? I think it’s good.',
    })
  })
  const found = await t.query(api.search.find, { q: 'I think it’s good' })
  expect(found.articles).toHaveLength(1)
  expect(found.articles[0]!.first).toBe('I think it’s good.')
  const before = 'What is this? Is it good or bad?'
  const text = before + 'I think it’s good.'
  expect(found.articles[0]!.href).toBe(
    '/noor/hello#' +
      wordsAnchor({
        version: textVersion(text),
        startOffset: before.length,
        endOffset: text.length,
      })
  )
  for (const q of ['good', 'hello']) {
    const list = await t.query(api.search.find, { q })
    expect(list.articles[0]!.href).toBe('/noor/hello')
  }
})

test('search uses visible words, tolerates hard breaks and skips ambiguous and oversized articles', () => {
  const text = (text: string) => ({ type: 'text', text })
  const p = (...content: unknown[]) => ({ type: 'paragraph', content })
  const doc = (...content: unknown[]) => ({
    title: 'Winter',
    content: { type: 'doc', content },
  })
  const match = sentenceSearch("Café's open")
  const line = p(
    text('A reason. Café’s'),
    { type: 'hardBreak' },
    text('open late.')
  )
  expect(match(doc(line, line))).toBeNull()
  expect(match(doc(p(text('x'.repeat(20_000)), line)))).toBeNull()
  expect(match(doc(p(text('Café’s open ' + 'x'.repeat(250)))))).toBeNull()
  expect(match(doc(line))?.first).toBe('Café’s open late.')
  expect(match(doc(p(text("Cafe\u0301's open."))))?.fragment).toMatch(/^#w-/)
})

test('a writer match opens at the start even with a matching bio at the end', async () => {
  const t = convexTest(schema, modules)
  await t.run(async (ctx) => {
    const authorId = await writer(ctx, 'tomr', 'Tomás Reyes', false)
    const id = await article(ctx, authorId, 'steps', 'Lisbon')
    const lines = [
      'The steps were wet.',
      'Tomás Reyes is a writer in Lisbon.',
      'Follow tomr here.',
    ]
    await ctx.db.patch(id, {
      title: 'The steps',
      content: {
        type: 'doc',
        content: lines.map((text) => ({
          type: 'paragraph',
          content: [{ type: 'text', text }],
        })),
      },
      searchContent: lines.join(' '),
    })
  })
  for (const q of ['Reyes', 'tomr', 'Tomás Reyes']) {
    const list = await t.query(api.search.find, { q })
    expect(list.articles[0]).toMatchObject({
      href: '/tomr/steps',
      first: 'The steps were wet.',
    })
  }
  const place = await t.query(api.search.find, { q: 'Lisbon' })
  expect(place.articles[0]?.href).toMatch(/^\/tomr\/steps#w-/)
})

test('only a word start points to a sentence, including after a false match', () => {
  const match = (text: string, q = 'nora') =>
    sentenceSearch(q)({
      title: 'Winter',
      content: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
      },
    })
  expect(match('The sailor was ignorant of the tide.')).toBeNull()
  expect(match('7nora or 𐐀nora or éNora.')).toBeNull()
  expect(match('The sailor was ignorant of Nora.')?.first).toBe(
    'The sailor was ignorant of Nora.'
  )
  expect(match('Where is my ticket?', 'tick')?.first).toBe(
    'Where is my ticket?'
  )
})

test.each([
  ['Lenora Reed', 'A day on the water', true, 'Nora'],
  ['Mira Reed', 'The ignorant sailor', true, 'Nora'],
  ['Anne-Nora Reed', 'A day on the water', false, 'Nora'],
  ['Mira Reed', 'Where Nora sailed', false, 'Nora'],
  ['Nora Reed', 'A day on the water', true, 'Nora sailed'],
] as const)(
  'a name or title containing part of a word should not hide a unique sentence: %s, %s',
  async (name, title, atLine, q) => {
    const t = convexTest(schema, modules)
    await t.run(async (ctx) => {
      const authorId = await writer(ctx, 'mira', name, false)
      const id = await article(ctx, authorId, 'tide', 'harbour')
      const lines = ['The sea was calm.', 'Nora sailed at dawn.']
      await ctx.db.patch(id, {
        title,
        content: {
          type: 'doc',
          content: lines.map((text) => ({
            type: 'paragraph',
            content: [{ type: 'text', text }],
          })),
        },
        searchContent: lines.join(' '),
      })
    })
    const list = await t.query(api.search.find, { q })
    expect(list.articles[0]?.first).toBe(
      atLine ? 'Nora sailed at dawn.' : 'The sea was calm.'
    )
    expect(list.articles[0]?.href.includes('#w-')).toBe(atLine)
  }
)

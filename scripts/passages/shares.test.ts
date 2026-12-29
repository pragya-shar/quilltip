/// <reference types="vite/client" />
/**
 * Passage share links (`convex/shares.ts`): a removed or changed line is never
 * shown again through a shared link, which lands on its article instead; a
 * link whose article is unpublished or deleted, or whose row is gone, is
 * indistinguishable from an unknown code; and a stale quote is not kept.
 */
import { testReader } from '../chain/fixtures/liveCaller'
import { convexTest } from 'convex-test'
import { ConvexError } from 'convex/values'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import schema from '../../convex/schema'
import { api, internal } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import {
  CANONICAL_GENERATIONS,
  CLEARED_SHARE_RETENTION_MS,
  MAX_SHAREABLE_BREAKS,
  MAX_SHAREABLE_CHARACTERS,
  MAX_SHAREABLE_SENTENCES,
  MAX_SHARE_QUOTE,
  MAX_SHOWN_TEXT,
  RECONCILE_BATCH,
  SHARES_PER_USER_PER_HOUR,
  SHARE_CODE_ALPHABET,
  SHARE_CODE_LENGTH,
  SHARE_CODE_SECRET_ENV,
  SIGNED_IN_SHARES_PER_ARTICLE_PER_HOUR,
  SIGNED_OUT_SHARES_PER_ARTICLE_PER_DAY,
  SHARE_CODE_SECRET_PLACEHOLDERS,
  SIGNED_OUT_SHARES_PER_DAY,
  SWEEP_ARTICLES_PER_STEP,
  SWEEP_ROWS_PER_DAY,
  SWEEP_RUNS_PER_DAY,
  canonicalCode,
  shareCodeSecret,
  shareCodeOf,
} from '../../convex/shares'
import crons from '../../convex/crons'
import { publishDraft } from '../articles/publishDraft'
import {
  canonicalText,
  identifyPassage,
  sentencesOf,
} from '../../lib/passages/sentences'

const modules = import.meta.glob('../../convex/**/*.ts')
const SECRET = 'test-share-secret-0123456789abcdef'

const doc = (...paragraphs: string[]) => ({
  type: 'doc',
  content: paragraphs.map((text) => ({
    type: 'paragraph',
    content: [{ type: 'text', text }],
  })),
})

const ORIGINAL = doc(
  'The ferry leaves at seven. The tide decides the rest of the morning.',
  'People read on the crossing. A man folds his newspaper into eighths.'
)
const SHARED = 'The tide decides the rest of the morning.'
const TIDE_START = canonicalText(ORIGINAL).text.indexOf(SHARED)
const PEOPLE_START = canonicalText(ORIGINAL).text.indexOf('People')

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubEnv(SHARE_CODE_SECRET_ENV, SECRET)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

type Test = Awaited<ReturnType<typeof setup>>['t']

async function setup(content: unknown = ORIGINAL) {
  const t = convexTest(schema, modules)
  const ids = await t.run(async (ctx) => {
    const author = await ctx.db.insert('users', {
      email: 'writer@example.test',
      username: 'tomas',
      name: 'Tomas Reyes',
      stellarAddress: 'G' + 'A'.repeat(55),
      stellarAddressVerifiedAt: 1,
      stellarAddressVerifiedNetwork: 'Test SDF Network ; September 2015',
      createdAt: 1,
      updatedAt: 1,
    })
    const reader = await ctx.db.insert('users', {
      email: 'reader@example.test',
      username: 'june',
      createdAt: 1,
      updatedAt: 1,
    })
    const article = await ctx.db.insert('articles', {
      title: 'The Ferry Timetable',
      slug: 'the-ferry-timetable',
      excerpt: 'A morning crossing and the people who read on it.',
      content,
      tags: ['Essays'],
      authorId: author,
      authorUsername: 'tomas',
      authorName: 'Tomas Reyes',
      published: true,
      publishedAt: 1,
      contentVersion: 1,
      createdAt: 1,
      updatedAt: 1,
    })
    return { author, reader, article }
  })
  return {
    t,
    ids,
    author: testReader(t, ids.author),
    reader: testReader(t, ids.reader),
  }
}

async function shareRow(t: Test, code: string) {
  return t.run((ctx) =>
    ctx.db
      .query('shares')
      .withIndex('by_code', (q) => q.eq('code', code))
      .unique()
  )
}

/** Publishes new content as a later version (an edit of the published text). */
async function edit(t: Test, article: Id<'articles'>, content: unknown) {
  await t.run(async (ctx) => {
    const row = (await ctx.db.get(article))!
    await ctx.db.patch(article, {
      content,
      contentVersion: (row.contentVersion ?? 0) + 1,
      updatedAt: Date.now(),
    })
  })
}

async function errorData(promise: Promise<unknown>) {
  const error = await promise.then(
    () => null,
    (e: unknown) => e
  )
  expect(error).toBeInstanceOf(ConvexError)
  return (error as ConvexError<Record<string, string | number>>).data
}
const errorCode = async (p: Promise<unknown>) => (await errorData(p)).code

/** A link as a signed-in share made it before every line had one link. */
async function oldPersonalLink(
  t: Test,
  article: Id<'articles'>,
  owner: Id<'users'>,
  content: unknown = ORIGINAL,
  sentence = 1
) {
  const code = 'abcd2345'
  const canonical = canonicalText(content)
  const sentences = sentencesOf(canonical)
  const { start, key } = sentences[sentence]!
  const id = await identifyPassage(
    article,
    canonical,
    sentences,
    start,
    start + 1
  )
  await t.run((ctx) =>
    ctx.db.insert('shares', {
      code,
      kind: 'personal',
      createdBy: owner,
      articleId: article,
      passageId: id!.passageId,
      sentenceStart: sentence,
      sentenceEnd: sentence,
      quote: key,
      contentVersion: 1,
      createdAt: 1,
      checkedAt: 1,
    })
  )
  return code
}

type Client = { mutation: Test['mutation'] }

function shareAt(
  client: Client,
  article: Id<'articles'>,
  start: number,
  end = start
) {
  return client.mutation(api.shares.create, {
    articleId: article,
    passage: { startOffset: start, endOffset: end },
  })
}
const shareTide = (client: Client, article: Id<'articles'>) =>
  shareAt(client, article, TIDE_START + 4, TIDE_START + 10)

async function snapshot(t: Test) {
  return t.run(async (ctx) => ({
    shares: await ctx.db.query('shares').collect(),
    rateLimits: await ctx.db.query('rateLimits').collect(),
    sweeps: await ctx.db.query('shareSweeps').collect(),
    articles: await ctx.db.query('articles').collect(),
    scheduled: await ctx.db.system.query('_scheduled_functions').collect(),
  }))
}

async function fillBucket(t: Test, key: string, count: number) {
  await t.run((ctx) =>
    ctx.db.insert('rateLimits', { key, windowStart: Date.now(), count })
  )
}

describe('create', () => {
  test('snaps to the sentence and stores the quote and range', async () => {
    const { t, ids, reader } = await setup()
    const { code } = await shareTide(reader, ids.article)
    expect(code).toHaveLength(SHARE_CODE_LENGTH)
    expect([...code].every((ch) => SHARE_CODE_ALPHABET.includes(ch))).toBe(true)
    const canonical = canonicalText(ORIGINAL)
    const expected = await identifyPassage(
      ids.article,
      canonical,
      sentencesOf(canonical),
      TIDE_START,
      TIDE_START + 1
    )
    const row = (await shareRow(t, code))!
    expect(row).toMatchObject({
      kind: 'canonical',
      articleId: ids.article,
      passageId: expected!.passageId,
      sentenceStart: 1,
      sentenceEnd: 1,
      quote: SHARED,
      contentVersion: 1,
    })
    expect(row).not.toHaveProperty('createdBy')
  })

  test('two people and a signed-out browser get one code for one line, and the row names nobody', async () => {
    const orders = [
      ['reader', 'author', 'nobody'],
      ['nobody', 'reader', 'author'],
      ['author', 'nobody', 'reader'],
    ] as const
    for (const order of orders) {
      const world = await setup()
      const { t, ids } = world
      const clients = { reader: world.reader, author: world.author, nobody: t }
      const codes: string[] = []
      for (const who of order)
        codes.push((await shareTide(clients[who], ids.article)).code)
      expect(new Set(codes).size, order.join(' ')).toBe(1)
      const { shares } = await snapshot(t)
      expect(shares).toHaveLength(1)
      expect(shares[0]!.kind).toBe('canonical')
      const json = JSON.stringify(shares)
      for (const word of ['createdBy', ids.reader, ids.author, 'june'])
        expect(json).not.toContain(word)
    }
  })

  test('people sharing one line at the same moment make one row', async () => {
    const { t, ids, reader, author } = await setup()
    const codes = await Promise.all([
      shareTide(reader, ids.article),
      shareTide(author, ids.article),
      shareTide(t, ids.article),
    ])
    expect(new Set(codes.map((c) => c.code)).size).toBe(1)
    expect((await snapshot(t)).shares).toHaveLength(1)
  })

  test('an old personal link opens its line as before, its row is untouched, and its owner gets the common link now', async () => {
    const { t, ids, reader } = await setup()
    const old = await oldPersonalLink(t, ids.article, ids.reader)
    const before = await shareRow(t, old)
    const now = await shareTide(reader, ids.article)
    expect(now.code).not.toBe(old)
    expect(await shareTide(t, ids.article)).toEqual(now)
    expect(await shareRow(t, old)).toEqual(before)
    const [fromOld, fromNow] = await Promise.all(
      [old, now.code].map((code) => t.query(api.shares.resolve, { code }))
    )
    expect(fromOld).toMatchObject({
      status: 'exact',
      passage: { text: SHARED },
    })
    expect(fromOld).toEqual(fromNow)
    const json = JSON.stringify(fromOld)
    for (const word of ['createdBy', 'kind', 'personal', ids.reader, 'june'])
      expect(json).not.toContain(word)
  })

  test('an old personal row that no longer names its owner never becomes the common link', async () => {
    const { t, ids, reader } = await setup()
    const old = await oldPersonalLink(t, ids.article, ids.reader)
    const row = (await shareRow(t, old))!
    await t.run((ctx) => ctx.db.patch(row._id, { createdBy: undefined }))
    const { code } = await shareTide(reader, ids.article)
    expect(code).not.toBe(old)
    expect(await shareTide(t, ids.article)).toEqual({ code })
  })

  test('one person sharing a line twice, by any selection, gets one code', async () => {
    const { reader, ids } = await setup()
    const a = await shareTide(reader, ids.article)
    const b = await shareAt(
      reader,
      ids.article,
      TIDE_START + 20,
      TIDE_START + 21
    )
    expect(b.code).toBe(a.code)
  })

  test('signed out: one canonical row per line, keyed with the secret, no write when it exists', async () => {
    const { t, ids } = await setup()
    const a = await shareTide(t, ids.article)
    const row = (await shareRow(t, a.code))!
    expect(row.kind).toBe('canonical')
    expect(row.createdBy).toBeUndefined()
    expect(a.code).toBe(
      await canonicalCode(SECRET, ids.article, row.passageId!, 0)
    )
    expect(a.code).not.toBe(
      await canonicalCode(`${SECRET}-other`, ids.article, row.passageId!, 0)
    )
    const before = await snapshot(t)
    expect(await shareAt(t, ids.article, TIDE_START)).toEqual(a)
    expect(await snapshot(t)).toEqual(before)
  })

  test('signed out: a passage of more than one sentence is SINGLE_SENTENCE_ONLY', async () => {
    const { t, ids, reader } = await setup()
    expect(await errorCode(shareAt(t, ids.article, 2, TIDE_START + 4))).toBe(
      'SINGLE_SENTENCE_ONLY'
    )
    // Signed in, the same range is shared, by a link that names nobody.
    const { code } = await shareAt(reader, ids.article, 2, TIDE_START + 4)
    const row = (await shareRow(t, code))!
    expect(row).toMatchObject({
      kind: 'canonical',
      sentenceStart: 0,
      sentenceEnd: 1,
    })
    expect(row).not.toHaveProperty('createdBy')
    // It is not the link of either sentence alone, and signed out the range
    // stays refused though its link exists.
    expect((await shareTide(t, ids.article)).code).not.toBe(code)
    expect(await errorCode(shareAt(t, ids.article, 2, TIDE_START + 4))).toBe(
      'SINGLE_SENTENCE_ONLY'
    )
  })

  test('without a usable secret a new line is SHARING_NOT_CONFIGURED for everybody; an existing link is still found', async () => {
    const { t, ids, reader } = await setup()
    for (const secret of ['', 'too-short']) {
      vi.stubEnv(SHARE_CODE_SECRET_ENV, secret)
      for (const client of [t, reader])
        expect(await errorCode(shareTide(client, ids.article))).toBe(
          'SHARING_NOT_CONFIGURED'
        )
    }
    // Nothing was made and no limit was spent.
    const after = await snapshot(t)
    expect(after.shares).toEqual([])
    expect(after.rateLimits).toEqual([])
    vi.stubEnv(SHARE_CODE_SECRET_ENV, SECRET)
    const made = await shareTide(reader, ids.article)
    vi.stubEnv(SHARE_CODE_SECRET_ENV, '')
    expect(await shareTide(t, ids.article)).toEqual(made)
    expect(await shareTide(reader, ids.article)).toEqual(made)
  })

  test('an unpublished or missing article is NOT_FOUND, the same either way', async () => {
    const { t, ids, reader } = await setup()
    await t.run((ctx) => ctx.db.patch(ids.article, { published: false }))
    expect(await errorCode(shareTide(reader, ids.article))).toBe('NOT_FOUND')
    await t.run((ctx) => ctx.db.delete(ids.article))
    expect(await errorCode(shareTide(reader, ids.article))).toBe('NOT_FOUND')
  })

  test('whitespace or outside the text is INVALID_PASSAGE', async () => {
    const { ids, reader } = await setup()
    for (const [start, end] of [
      [TIDE_START - 1, TIDE_START],
      [10_000, 10_010],
      [5, 1],
    ] as const) {
      expect(await errorCode(shareAt(reader, ids.article, start, end))).toBe(
        'INVALID_PASSAGE'
      )
    }
  })

  test('a passage over 500 characters is PASSAGE_TOO_LONG, never shortened', async () => {
    const long = `${'word '.repeat(120).trim()}.`
    const { ids, reader } = await setup(doc(long))
    expect(await errorData(shareAt(reader, ids.article, 0, 3))).toEqual({
      code: 'PASSAGE_TOO_LONG',
      max: MAX_SHARE_QUOTE,
    })
  })

  test('an article beyond the sentence limit is ARTICLE_TOO_LONG', async () => {
    // In paragraphs of 1,000 sentences: one text node holds at most 50,000
    // characters on the page (READING_LIMITS.textLength).
    const lines = Array.from(
      { length: MAX_SHAREABLE_SENTENCES + 1 },
      (_, i) => `Line ${i}.`
    )
    const many = {
      type: 'doc',
      content: Array.from(
        { length: Math.ceil(lines.length / 1000) },
        (_, p) => ({
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: lines.slice(p * 1000, (p + 1) * 1000).join(' '),
            },
          ],
        })
      ),
    }
    const { ids, reader } = await setup(many)
    expect(await errorData(shareAt(reader, ids.article, 0))).toEqual({
      code: 'ARTICLE_TOO_LONG',
      reason: 'share-limits',
      maxSentences: MAX_SHAREABLE_SENTENCES,
      maxCharacters: MAX_SHAREABLE_CHARACTERS,
      maxBreaks: MAX_SHAREABLE_BREAKS,
    })
  })

  test('an article past the character or hard break limit is ARTICLE_TOO_LONG', async () => {
    const wide = doc('A line. ' + 'x'.repeat(MAX_SHAREABLE_CHARACTERS))
    const broken = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: Array.from({ length: MAX_SHAREABLE_BREAKS + 2 }, () => [
            { type: 'text', text: 'Word' },
            { type: 'hardBreak' },
          ]).flat(),
        },
      ],
    }
    for (const content of [wide, broken]) {
      const { ids, reader } = await setup(content)
      expect(await errorCode(shareAt(reader, ids.article, 0))).toBe(
        'ARTICLE_TOO_LONG'
      )
    }
  })

  test('the documented placeholders are never used as the key', () => {
    for (const placeholder of SHARE_CODE_SECRET_PLACEHOLDERS) {
      vi.stubEnv(SHARE_CODE_SECRET_ENV, placeholder)
      expect(shareCodeSecret()).toBeNull()
    }
    vi.stubEnv(SHARE_CODE_SECRET_ENV, 'x'.repeat(31))
    expect(shareCodeSecret()).toBeNull()
    vi.stubEnv(SHARE_CODE_SECRET_ENV, SECRET)
    expect(shareCodeSecret()).toBe(SECRET)
  })

  test('signed in: new codes are limited per person; returning a code is not counted', async () => {
    const lines = Array.from(
      { length: SHARES_PER_USER_PER_HOUR + 1 },
      (_, i) => `Line number ${i} is here.`
    ).join(' ')
    const { ids, reader, author } = await setup(doc(lines))
    const offsets = sentencesOf(canonicalText(doc(lines)))
    for (let i = 0; i < SHARES_PER_USER_PER_HOUR; i++) {
      await shareAt(reader, ids.article, offsets[i]!.start)
    }
    // Their own link again, with the budget spent.
    await shareAt(reader, ids.article, offsets[0]!.start)
    const last = offsets[SHARES_PER_USER_PER_HOUR]!.start
    expect(await errorCode(shareAt(reader, ids.article, last))).toBe(
      'RATE_LIMITED'
    )
    // The limit is per person, and a link somebody else made costs nothing.
    const { code } = await shareAt(author, ids.article, last)
    expect(await shareAt(reader, ids.article, last)).toEqual({ code })
  })

  test('signed in: an existing link is returned with no write at all', async () => {
    const { t, ids, reader } = await setup()
    const { code } = await shareTide(t, ids.article)
    const before = await snapshot(t)
    vi.advanceTimersByTime(1000)
    expect(await shareTide(reader, ids.article)).toEqual({ code })
    expect(await snapshot(t)).toEqual(before)
    // Nor after an edit elsewhere: a line that occurs once is found by its
    // words, whatever the version.
    await edit(t, ids.article, doc(`A new first line. ${SHARED}`))
    const edited = await snapshot(t)
    vi.advanceTimersByTime(1000)
    const start = 'A new first line. '.length
    expect(await shareAt(reader, ids.article, start)).toEqual({ code })
    expect(await snapshot(t)).toEqual(edited)
  })

  test('signed-out and signed-in sharing never spend each other’s budget', async () => {
    const { t, ids, reader } = await setup()
    await fillBucket(
      t,
      `shares:signed-out:article:${ids.article}`,
      SIGNED_OUT_SHARES_PER_ARTICLE_PER_DAY
    )
    expect(await errorCode(shareTide(t, ids.article))).toBe('RATE_LIMITED')
    expect((await shareTide(reader, ids.article)).code).toHaveLength(
      SHARE_CODE_LENGTH
    )

    const other = await setup()
    await fillBucket(
      other.t,
      `shares:signed-in:article:${other.ids.article}`,
      SIGNED_IN_SHARES_PER_ARTICLE_PER_HOUR
    )
    expect(await errorCode(shareTide(other.reader, other.ids.article))).toBe(
      'RATE_LIMITED'
    )
    expect((await shareTide(other.t, other.ids.article)).code).toHaveLength(
      SHARE_CODE_LENGTH
    )
  })

  test('signed out, with every canonical generation taken: a random code, found again next time', async () => {
    const { t, ids } = await setup()
    const canonical = canonicalText(ORIGINAL)
    const id = await identifyPassage(
      ids.article,
      canonical,
      sentencesOf(canonical),
      TIDE_START,
      TIDE_START
    )
    await t.run(async (ctx) => {
      for (let n = 0; n < CANONICAL_GENERATIONS; n++) {
        await ctx.db.insert('shares', {
          code: await canonicalCode(SECRET, ids.article, id!.passageId, n),
          kind: 'canonical',
          articleId: ids.article,
          passageId: null,
          sentenceStart: null,
          sentenceEnd: null,
          quote: null,
          contentVersion: 1,
          createdAt: 1,
          checkedAt: 1,
          clearedAt: 1,
        })
      }
    })
    const { code } = await shareTide(t, ids.article)
    expect(await shareRow(t, code)).toMatchObject({
      kind: 'canonical',
      quote: SHARED,
    })
    expect(await t.query(api.shares.resolve, { code })).toMatchObject({
      status: 'exact',
    })
    expect(await shareTide(t, ids.article)).toEqual({ code })
  })
})

describe('create from a page open since before an edit', () => {
  /** What such a page sends: the place, words and version it shows, and
   * whether the words stand there more than once. */
  const shown = (content: unknown, sentence: number, contentVersion = 1) => {
    const sentences = sentencesOf(canonicalText(content))
    const { start, end, text, key } = sentences[sentence]!
    return {
      passage: { startOffset: start, endOffset: end },
      text,
      contentVersion,
      repeated: sentences.filter((s) => s.key === key).length > 1,
    }
  }
  const share = (
    client: Client,
    articleId: Id<'articles'>,
    sent: Partial<ReturnType<typeof shown>> & {
      passage: ReturnType<typeof shown>['passage']
    }
  ) => client.mutation(api.shares.create, { articleId, ...sent })
  /** The link of what stands at this place now, which a page that sends the
   * place alone gets. */
  const linkAt = async (
    { reader, ids }: Awaited<ReturnType<typeof setup>>,
    { passage }: ReturnType<typeof shown>
  ) => (await share(reader, ids.article, { passage })).code

  const MORNING = 'The gulls are up. '
  /** The third sentence is about the letter in one, about the train in the
   * other, at the same offsets and with the same words. */
  const LETTER = doc('Wait. The train is late.', 'Wait. The letter is here.')
  const TRAIN = doc(
    'Morning came. It rains. Wait. The train is late.',
    'Wait. The letter is here.'
  )

  for (const [name, before, after, sentence] of [
    [
      'its line moved down and another sentence stands there',
      ORIGINAL,
      doc(
        `${MORNING}The ferry leaves at seven. The tide decides the rest of the morning.`,
        'People read on the crossing. A man folds his newspaper into eighths.'
      ),
      1,
    ],
    [
      'its line changed by one letter',
      ORIGINAL,
      doc(
        'The ferry leaves at seven. The tide decided the rest of the morning.',
        'People read on the crossing. A man folds his newspaper into eighths.'
      ),
      1,
    ],
    ['its line occurs twice and the other copy stands there', LETTER, TRAIN, 2],
  ] as const)
    for (const linked of [false, true])
      test(`${name}${linked ? ', with a link of its own' : ''}: LINE_CHANGED, nothing written`, async () => {
        const world = await setup(before)
        const { t, ids, reader } = world
        const sent = shown(before, sentence)
        await edit(t, ids.article, after)
        const other = linked ? await linkAt(world, sent) : null
        const was = await snapshot(t)
        for (const client of [t, reader])
          expect(await errorCode(share(client, ids.article, sent))).toBe(
            'LINE_CHANGED'
          )
        expect(await snapshot(t)).toEqual(was)
        // The same page loaded again shares what it shows then.
        const now = shown(after, sentence, 2)
        if (now.passage.startOffset === sent.passage.startOffset) {
          const { code } = await share(reader, ids.article, now)
          if (other) expect(code).toBe(other)
          expect(await t.query(api.shares.resolve, { code })).toMatchObject({
            status: 'exact',
            passage: { text: now.text },
          })
        }
      })

  test('no sentence stands at its place now: LINE_CHANGED too', async () => {
    const { t, ids, reader } = await setup()
    const sent = shown(ORIGINAL, 3)
    await edit(t, ids.article, doc('The ferry leaves at seven.'))
    expect(await errorCode(share(reader, ids.article, sent))).toBe(
      'LINE_CHANGED'
    )
    expect(
      await errorCode(share(reader, ids.article, { passage: sent.passage }))
    ).toBe('INVALID_PASSAGE')
  })

  test('the limits on a passage keep their own answers for the words the page shows', async () => {
    const long = doc(
      `${'word '.repeat(110)}end.`,
      `${'word '.repeat(700)}end.`,
      'One. Two.'
    )
    const { t, ids, reader } = await setup(long)
    for (const sentence of [0, 1])
      expect(
        await errorCode(share(reader, ids.article, shown(long, sentence)))
      ).toBe('PASSAGE_TOO_LONG')
    const both = {
      passage: {
        startOffset: shown(long, 2).passage.startOffset,
        endOffset: shown(long, 3).passage.endOffset,
      },
      text: 'One. Two.',
      contentVersion: 1,
    }
    expect(await errorCode(share(t, ids.article, both))).toBe(
      'SINGLE_SENTENCE_ONLY'
    )
    await share(reader, ids.article, both)
  })

  test('an edit elsewhere refuses no line that occurs once', async () => {
    const { t, ids, reader } = await setup()
    const { code } = await share(reader, ids.article, shown(ORIGINAL, 1))
    await edit(
      t,
      ids.article,
      doc(
        'The ferry leaves at seven. The tide decides the rest of the morning.',
        'Nobody reads on the crossing.'
      )
    )
    const was = await snapshot(t)
    expect(await share(t, ids.article, shown(ORIGINAL, 1))).toEqual({ code })
    expect(await snapshot(t)).toEqual(was)
  })

  /** One copy of LETTER's line is left at the place of the shared one. */
  for (const [name, sentence, after] of [
    [
      'the first copy was shared, and the second one is gone',
      0,
      doc('Wait. The train is late.', 'The letter is here.'),
    ],
    [
      'the first copy was shared and is gone, and the second one stands there',
      0,
      doc('Wait. The letter is here.'),
    ],
    [
      'the second copy was shared, and the first one stands there',
      2,
      doc('Morning came. It rains. Wait. The train is late.', 'The letter.'),
    ],
  ] as const)
    for (const linked of [false, true])
      test(`${name}${linked ? ', with a link of its own' : ''}: LINE_CHANGED, nothing written`, async () => {
        const world = await setup(LETTER)
        const { t, ids, reader } = world
        const sent = shown(LETTER, sentence)
        expect(sent.repeated).toBe(true)
        await edit(t, ids.article, after)
        const left = linked ? await linkAt(world, sent) : null
        const was = await snapshot(t)
        for (const client of [t, reader])
          expect(await errorCode(share(client, ids.article, sent))).toBe(
            'LINE_CHANGED'
          )
        expect(await snapshot(t)).toEqual(was)
        // The page loaded again shares the copy that is left.
        const now = shown(after, sentence, 2)
        expect(now).toMatchObject({
          passage: sent.passage,
          text: sent.text,
          repeated: false,
        })
        const { code } = await share(reader, ids.article, now)
        if (left) expect(code).toBe(left)
        expect(await t.query(api.shares.resolve, { code })).toMatchObject({
          status: 'exact',
          passage: { text: 'Wait.' },
        })
      })

  test('a line that occurs twice is shared at the version the page shows', async () => {
    const { t, ids, reader } = await setup(LETTER)
    const { code } = await share(reader, ids.article, shown(LETTER, 2))
    expect(await t.query(api.shares.resolve, { code })).toMatchObject({
      status: 'exact',
      passage: { sentenceStart: 2, text: 'Wait.' },
    })
    // An article from before versions counts as 0, as `resolve` answers it.
    await t.run((ctx) =>
      ctx.db.patch(ids.article, { contentVersion: undefined })
    )
    await share(t, ids.article, shown(LETTER, 2, 0))
    expect(await errorCode(share(t, ids.article, shown(LETTER, 2, 1)))).toBe(
      'LINE_CHANGED'
    )
  })

  test('what a page leaves out is not checked: an older page shares as before', async () => {
    for (const [before, after, sentence] of [
      [ORIGINAL, doc(`${MORNING}${SHARED} The end is near now.`), 1],
      [LETTER, TRAIN, 2],
    ] as const) {
      const { t, ids, reader } = await setup(before)
      const { passage, text } = shown(before, sentence)
      await edit(t, ids.article, after)
      const { code } = await share(reader, ids.article, { passage })
      expect(await t.query(api.shares.resolve, { code })).toMatchObject({
        status: 'exact',
      })
      // The words alone cannot tell two copies apart.
      if (before === LETTER)
        expect(await share(t, ids.article, { passage, text })).toEqual({ code })
    }
  })

  test('the same words in another written form are the same words', async () => {
    const accents = doc('Zoë  waited at the café.\nThen she left.')
    const { ids, reader } = await setup(accents)
    const sent = shown(accents, 0)
    for (const text of [
      sent.text,
      sent.text.normalize('NFD'),
      ` ${sent.text.replace(/ +/g, '\n')}\u00a0`,
    ])
      await share(reader, ids.article, { ...sent, text })
    // A run of sentences: with a space between them, as a link answers it,
    // or with none, as a full-width stop is written.
    const wide = doc('船は七時に出る。潮が朝を決める。終わり。')
    const world = await setup(wide)
    const [first, second] = sentencesOf(canonicalText(wide))
    for (const between of ['', ' '])
      await share(world.reader, world.ids.article, {
        passage: { startOffset: first!.start, endOffset: second!.end },
        text: `${first!.text}${between}${second!.text}`,
        contentVersion: 1,
      })
    expect((await snapshot(world.t)).shares).toHaveLength(1)
  })

  test('words longer than any line can be are other words', async () => {
    const { t, ids, reader } = await setup()
    const sent = shown(ORIGINAL, 1)
    const padded = sent.text.padEnd(MAX_SHOWN_TEXT, ' ')
    expect(
      await errorCode(
        share(reader, ids.article, { ...sent, text: `${padded} ` })
      )
    ).toBe('LINE_CHANGED')
    expect((await snapshot(t)).shares).toHaveLength(0)
    await share(reader, ids.article, { ...sent, text: padded })
  })
})

describe('resolve', () => {
  test('exact: the stored range and the current text, nothing else', async () => {
    const { t, ids, reader } = await setup()
    const { code } = await shareTide(reader, ids.article)
    const result = await t.query(api.shares.resolve, { code })
    expect(result).toEqual({
      status: 'exact',
      article: {
        id: ids.article,
        slug: 'the-ferry-timetable',
        title: 'The Ferry Timetable',
        writerName: 'Tomas Reyes',
        href: '/tomas/the-ferry-timetable',
        contentVersion: 1,
      },
      passage: {
        passageId: (await shareRow(t, code))!.passageId,
        sentenceStart: 1,
        sentenceEnd: 1,
        startOffset: TIDE_START,
        endOffset: TIDE_START + SHARED.length,
        text: SHARED,
      },
    })
    expect(JSON.stringify(result)).not.toContain('quote')
  })

  test('exact after a version bump that left the line in place', async () => {
    const { t, ids, reader } = await setup()
    const { code } = await shareTide(reader, ids.article)
    await edit(
      t,
      ids.article,
      doc(
        'The ferry leaves at seven. The tide decides the rest of the morning.',
        'People read on the crossing. A man folds his paper.'
      )
    )
    expect(await t.query(api.shares.resolve, { code })).toMatchObject({
      status: 'exact',
      passage: { sentenceStart: 1, sentenceEnd: 1 },
    })
  })

  test('moved: an unchanged sentence elsewhere, same passage id', async () => {
    const { t, ids, reader } = await setup()
    const { code } = await shareTide(reader, ids.article)
    const passageId = (await shareRow(t, code))!.passageId
    const after = doc(
      'A new opening line. The ferry leaves at seven.',
      'People read on the crossing.',
      `${SHARED} A man folds his newspaper into eighths.`
    )
    await edit(t, ids.article, after)
    const start = canonicalText(after).text.indexOf(SHARED)
    expect(await t.query(api.shares.resolve, { code })).toMatchObject({
      status: 'moved',
      passage: {
        passageId,
        sentenceStart: 3,
        sentenceEnd: 3,
        startOffset: start,
        endOffset: start + SHARED.length,
        text: SHARED,
      },
    })
    expect((await shareRow(t, code))!.quote).toBe(SHARED)
  })

  test('the article link uses the writer’s current handle', async () => {
    const { t, ids, reader } = await setup()
    const { code } = await shareTide(reader, ids.article)
    await t.run((ctx) => ctx.db.patch(ids.author, { username: 'tomas-r' }))
    expect((await t.query(api.shares.resolve, { code }))!.article.href).toBe(
      '/tomas-r/the-ferry-timetable'
    )
  })

  test.each([
    {
      name: 'edited line',
      content: doc(
        'The ferry leaves at seven. The tide decides nothing at all this morning.',
        'People read on the crossing. A man folds his newspaper into eighths.'
      ),
    },
    {
      name: 'deleted line',
      content: doc(
        'The ferry leaves at seven.',
        'People read on the crossing. A man folds his newspaper into eighths.'
      ),
    },
    {
      name: 'near match, one word changed',
      content: doc(
        'The ferry leaves at seven. The tide decides the rest of the evening.',
        'People read on the crossing.'
      ),
    },
    {
      name: 'the line now inside a longer sentence',
      content: doc(
        'The ferry leaves at seven, and the tide decides the rest of the morning.'
      ),
    },
  ])(
    'gone ($name): the article and no line; the clean-up clears the quote',
    async ({ content }) => {
      const { t, ids, reader } = await setup()
      const { code } = await shareTide(reader, ids.article)
      await edit(t, ids.article, content)
      const answer = await t.query(api.shares.resolve, { code })
      expect(answer).toEqual({
        status: 'changed',
        article: expect.objectContaining({ id: ids.article }),
        passage: null,
      })
      expect(JSON.stringify(answer)).not.toContain(SHARED)
      // The read wrote nothing: the row keeps its quote until the clean-up.
      expect((await shareRow(t, code))!.quote).toBe(SHARED)
      await t.mutation(internal.shares.reconcileArticle, {
        articleId: ids.article,
      })
      await t.finishAllScheduledFunctions(vi.runAllTimers)
      expect(await shareRow(t, code)).toMatchObject({
        quote: null,
        passageId: null,
        sentenceStart: null,
        sentenceEnd: null,
        clearedAt: expect.any(Number),
      })
      // Cleared, inside its retention: still the article, still no line.
      expect(await t.query(api.shares.resolve, { code })).toMatchObject({
        status: 'changed',
        passage: null,
      })
    }
  )

  test('changed: the line exists twice after an edit; no passage, quote kept', async () => {
    const { t, ids, reader } = await setup()
    const { code } = await shareTide(reader, ids.article)
    await edit(
      t,
      ids.article,
      doc(
        `The ferry leaves at seven. ${SHARED}`,
        `People read on the crossing. ${SHARED}`
      )
    )
    expect(await t.query(api.shares.resolve, { code })).toMatchObject({
      status: 'changed',
      passage: null,
    })
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    expect((await shareRow(t, code))!.quote).toBe(SHARED)
  })

  test('an ambiguous line is exact at its own version', async () => {
    const twice = doc(`${SHARED} One more line.`, `${SHARED} The end.`)
    const { t, ids, reader } = await setup(twice)
    const { code } = await shareAt(reader, ids.article, 1, 2)
    expect(await t.query(api.shares.resolve, { code })).toMatchObject({
      status: 'exact',
      passage: { sentenceStart: 0, sentenceEnd: 0 },
    })
  })

  test('a repeated line, shared again after an edit, gets a link of its own; the old link stays at the article', async () => {
    const twice = (end: string) =>
      doc(`${SHARED} One more line.`, `${SHARED} ${end}`)
    const { t, ids, reader, author } = await setup(twice('The end.'))
    const second = sentencesOf(canonicalText(twice('The end.')))[2]!.start
    const { code: old } = await shareAt(reader, ids.article, second)
    const oldRow = await shareRow(t, old)
    // At one version it is one link for everybody.
    expect(await shareAt(author, ids.article, second)).toEqual({ code: old })
    await edit(t, ids.article, twice('The last word.'))
    const onlyArticle = { status: 'changed', passage: null }
    expect(await t.query(api.shares.resolve, { code: old })).toMatchObject(
      onlyArticle
    )

    const { code } = await shareAt(author, ids.article, second)
    expect(code).not.toBe(old)
    expect(await t.query(api.shares.resolve, { code })).toMatchObject({
      status: 'exact',
      passage: { sentenceStart: 2, sentenceEnd: 2, text: SHARED },
    })
    expect(await t.query(api.shares.resolve, { code: old })).toMatchObject(
      onlyArticle
    )
    expect(await shareRow(t, old)).toEqual(oldRow)
    // The code is the line's at this version, not the next one that is free.
    const row = (await shareRow(t, code))!
    expect(row.passageId).toBe(oldRow!.passageId)
    expect(code).toBe(
      await canonicalCode(
        SECRET,
        ids.article,
        `${row.passageId}@${row.contentVersion}`,
        0
      )
    )
    // Everybody gets the new one, signed in or not, with no write.
    const after = await snapshot(t)
    vi.advanceTimersByTime(1000)
    expect(await shareAt(reader, ids.article, second)).toEqual({ code })
    expect(await shareAt(t, ids.article, second)).toEqual({ code })
    expect(await snapshot(t)).toEqual(after)
  })

  test('a link of a repeated line never opens another copy that took its place', async () => {
    const before = doc('Wait. The train is late.', 'Wait. The letter is here.')
    const { t, ids, reader, author } = await setup(before)
    const at = (content: unknown, sentence: number) =>
      sentencesOf(canonicalText(content))[sentence]!.start
    // The copy about the letter, the third sentence.
    const { code: letter } = await shareAt(reader, ids.article, at(before, 2))
    // Two opening sentences: the copy about the train is now the third.
    const after = doc(
      'Morning. It rains. Wait. The train is late.',
      'Wait. The letter is here.'
    )
    await edit(t, ids.article, after)
    const { code: train } = await shareAt(author, ids.article, at(after, 2))
    expect(train).not.toBe(letter)
    expect(await t.query(api.shares.resolve, { code: train })).toMatchObject({
      status: 'exact',
      passage: { sentenceStart: 2, sentenceEnd: 2, text: 'Wait.' },
    })
    expect(await t.query(api.shares.resolve, { code: letter })).toMatchObject({
      status: 'changed',
      passage: null,
    })
    // The same place, so the same passage id: only the version tells them apart.
    const rows = [await shareRow(t, letter), await shareRow(t, train)]
    expect(rows[0]!.passageId).toBe(rows[1]!.passageId)
    expect(rows[0]!.contentVersion).not.toBe(rows[1]!.contentVersion)
  })

  const TWINS = doc('Wait. The train is late.', 'Wait. The letter is here.')
  const NO_TRAIN = doc('The train is late.', 'Wait. The letter is here.')
  const NO_LETTER = doc('Wait. The train is late.', 'The letter is here.')
  for (const [copy, sentence] of [
    ['first', 0],
    ['second', 2],
  ] as const)
    for (const [gone, after] of [
      ['first', NO_TRAIN],
      ['second', NO_LETTER],
    ] as const)
      for (const personal of [false, true])
        test(`the ${copy} of two copies was shared${personal ? ' by an old personal link' : ''}, the ${gone} is gone: the article alone, at every later version`, async () => {
          const { t, ids, reader } = await setup(TWINS)
          const { start } = sentencesOf(canonicalText(TWINS))[sentence]!
          const code = personal
            ? await oldPersonalLink(t, ids.article, ids.reader, TWINS, sentence)
            : (await shareAt(reader, ids.article, start)).code
          const answer = () => t.query(api.shares.resolve, { code })
          expect(await answer()).toMatchObject({
            status: 'exact',
            passage: { sentenceStart: sentence, startOffset: start },
          })
          const row = (await shareRow(t, code))!
          const onlyArticle = { status: 'changed', passage: null }
          for (const content of [after, TWINS, after]) {
            await edit(t, ids.article, content)
            expect(await answer()).toMatchObject(onlyArticle)
            // The words are still in the article: the clean-up keeps them.
            await t.mutation(internal.shares.reconcileArticle, {
              articleId: ids.article,
            })
            expect(await shareRow(t, code)).toEqual({
              ...row,
              checkedAt: expect.any(Number),
            })
          }
          // Once no copy is left they are cleared, as for any line.
          await edit(t, ids.article, doc('The train is late.'))
          await t.mutation(internal.shares.reconcileArticle, {
            articleId: ids.article,
          })
          expect((await shareRow(t, code))!.quote).toBeNull()
          expect(await answer()).toMatchObject(onlyArticle)
        })

  for (const personal of [false, true])
    test(`a line that occurred once when it was shared${personal ? ' by an old personal link' : ''} is found again after a copy came and went`, async () => {
      const { t, ids, reader } = await setup(NO_TRAIN)
      const code = personal
        ? await oldPersonalLink(t, ids.article, ids.reader, NO_TRAIN, 1)
        : (
            await shareAt(
              reader,
              ids.article,
              canonicalText(NO_TRAIN).text.indexOf('Wait.')
            )
          ).code
      for (const [content, answer] of [
        [TWINS, { status: 'changed', passage: null }],
        [NO_TRAIN, { status: 'exact', passage: { sentenceStart: 1 } }],
        [
          doc('It rains. The train is late.', 'Wait. The letter is here.'),
          { status: 'moved', passage: { sentenceStart: 2, text: 'Wait.' } },
        ],
      ] as const) {
        await edit(t, ids.article, content)
        expect(await t.query(api.shares.resolve, { code })).toMatchObject(
          answer
        )
      }
    })

  test('unknown, malformed, unpublished and deleted all answer the same null; a removed line its article', async () => {
    const { t, ids, reader } = await setup()
    const removed = await shareTide(reader, ids.article)
    const hidden = await shareAt(reader, ids.article, PEOPLE_START)
    await edit(
      t,
      ids.article,
      doc(
        'The ferry leaves at seven.',
        'People read on the crossing. A man folds his newspaper into eighths.'
      )
    )
    const answers = [
      await t.query(api.shares.resolve, { code: 'zzzzzzzz' }),
      await t.query(api.shares.resolve, { code: 'not a code!' }),
      await t.query(api.shares.resolve, { code: 'x'.repeat(10_000) }),
    ]
    expect(
      await t.query(api.shares.resolve, { code: removed.code })
    ).toMatchObject({ status: 'changed', passage: null })
    await t.run((ctx) => ctx.db.patch(ids.article, { published: false }))
    answers.push(await t.query(api.shares.resolve, { code: hidden.code }))
    await t.run((ctx) => ctx.db.delete(ids.article))
    answers.push(await t.query(api.shares.resolve, { code: hidden.code }))
    expect(answers).toEqual([null, null, null, null, null])
  })

  test('a cleared row inside its retention: its article, with no text searched', async () => {
    const { t, ids, reader } = await setup()
    const tide = await shareTide(reader, ids.article)
    const live = await shareAt(reader, ids.article, PEOPLE_START)
    await edit(t, ids.article, doc('People read on the crossing.'))
    await t.mutation(internal.shares.reconcileArticle, {
      articleId: ids.article,
    })
    expect((await shareRow(t, tide.code))!.quote).toBeNull()
    const normalize = vi.spyOn(String.prototype, 'normalize')
    try {
      expect(
        await t.query(api.shares.resolve, { code: tide.code })
      ).toMatchObject({ status: 'changed', passage: null })
      expect(await t.query(api.shares.resolve, { code: 'zzzzzzzz' })).toBeNull()
      // Splitting sentences normalizes each one; neither call split any.
      expect(normalize).not.toHaveBeenCalled()
      expect(
        await t.query(api.shares.resolve, { code: live.code })
      ).toMatchObject({ status: 'moved' })
      expect(normalize).toHaveBeenCalled()
    } finally {
      normalize.mockRestore()
    }
    expect(
      await t.run((ctx) =>
        ctx.db.system.query('_scheduled_functions').collect()
      )
    ).toHaveLength(0)
    // Unpublished: a cleared row answers null, like an unknown code.
    await t.run((ctx) => ctx.db.patch(ids.article, { published: false }))
    expect(await t.query(api.shares.resolve, { code: tide.code })).toBeNull()
  })

  test('the returned text is normalized and capped', async () => {
    const spaced = `Wide${' '.repeat(5_000)}spaces here.`
    const { t, ids, reader } = await setup(doc(spaced))
    const { code } = await shareAt(reader, ids.article, 0)
    const result = await t.query(api.shares.resolve, { code })
    expect(result!.passage!.text).toBe('Wide spaces here.')
  })
})

describe('resolve writes nothing', () => {
  test('a line edited a moment ago, before any clean-up: the article, no stored words', async () => {
    const { t, ids, reader } = await setup()
    const { code } = await shareTide(reader, ids.article)
    // The line now occurs twice: changed, with no passage and no quote.
    await edit(
      t,
      ids.article,
      doc(
        `The ferry leaves at seven. ${SHARED}`,
        `People read on the crossing. ${SHARED}`
      )
    )
    let before = await snapshot(t)
    const changed = await t.query(api.shares.resolve, { code })
    expect(changed).toMatchObject({ status: 'changed', passage: null })
    expect(await snapshot(t)).toEqual(before)
    // The line is reworded: the article only, and the stored words appear
    // nowhere.
    await edit(
      t,
      ids.article,
      doc('The ferry leaves at seven. The tide decides the rest of the night.')
    )
    before = await snapshot(t)
    const gone = await t.query(api.shares.resolve, { code })
    expect(gone).toMatchObject({ status: 'changed', passage: null })
    expect(await snapshot(t)).toEqual(before)
    expect((await shareRow(t, code))!.quote).toBe(SHARED)
    expect(JSON.stringify([changed, gone])).not.toContain(SHARED)
  })

  test('exact, moved, gone, unknown, unpublished and deleted: no write anywhere', async () => {
    const { t, ids, reader } = await setup()
    const { code } = await shareTide(reader, ids.article)
    let before = await snapshot(t)
    await t.query(api.shares.resolve, { code })
    await t.query(api.shares.resolve, { code: 'zzzzzzzz' })
    expect(await snapshot(t)).toEqual(before)

    await edit(
      t,
      ids.article,
      doc(
        'A new opening line.',
        ...ORIGINAL.content.map((p) => p.content[0]!.text)
      )
    )
    before = await snapshot(t)
    expect(await t.query(api.shares.resolve, { code })).toMatchObject({
      status: 'moved',
    })
    expect(await snapshot(t)).toEqual(before)

    await t.run((ctx) => ctx.db.patch(ids.article, { published: false }))
    before = await snapshot(t)
    expect(await t.query(api.shares.resolve, { code })).toBeNull()
    expect(await snapshot(t)).toEqual(before)

    await t.run((ctx) => ctx.db.delete(ids.article))
    before = await snapshot(t)
    expect(await t.query(api.shares.resolve, { code })).toBeNull()
    expect(await snapshot(t)).toEqual(before)
  })
})

describe('reconcileArticle and the article paths', () => {
  test('an edit clears quotes whose line is gone and keeps the rest', async () => {
    const { t, ids, reader } = await setup()
    const tide = await shareTide(reader, ids.article)
    const people = await shareAt(reader, ids.article, PEOPLE_START)
    await edit(
      t,
      ids.article,
      doc('The ferry leaves at seven.', 'People read on the crossing.')
    )
    await t.mutation(internal.shares.reconcileArticle, {
      articleId: ids.article,
    })
    expect((await shareRow(t, tide.code))!.quote).toBeNull()
    expect((await shareRow(t, people.code))!.quote).toBe(
      'People read on the crossing.'
    )
  })

  test('unpublish through the article paths clears every quote within one run', async () => {
    const { t, ids, reader } = await setup()
    const { code } = await shareTide(reader, ids.article)
    await t.mutation(internal.articles.setAllArticlesToDraft, {})
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    expect(await shareRow(t, code)).toMatchObject({
      quote: null,
      passageId: null,
    })
    // Every article path and its scheduled clean-up run here, about half a
    // second on an idle machine: a loaded one can pass the 5 s default.
  }, 30_000)

  test('hiding a reviewed article clears its quotes', async () => {
    const { t, ids, reader } = await setup()
    const { code } = await shareTide(reader, ids.article)
    const row = (await t.run((ctx) => ctx.db.get(ids.article)))!
    await t.mutation(internal.articles.hideReviewedArticles, {
      articles: [
        {
          id: ids.article,
          expectedTitle: row.title,
          expectedUpdatedAt: row.updatedAt,
        },
      ],
      dryRun: false,
    })
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    expect((await shareRow(t, code))!.quote).toBeNull()
  })

  test('deleting an article clears the shares that point at it', async () => {
    const { t, ids, author } = await setup()
    const draft = await t.run((ctx) =>
      ctx.db.insert('articles', {
        title: 'A draft',
        slug: 'a-draft',
        content: ORIGINAL,
        authorId: ids.author,
        authorUsername: 'tomas',
        published: false,
        createdAt: 1,
        updatedAt: 1,
      })
    )
    await t.run((ctx) =>
      ctx.db.insert('shares', {
        code: 'abcdefgh',
        kind: 'canonical',
        articleId: draft,
        passageId: 'p',
        sentenceStart: 1,
        sentenceEnd: 1,
        quote: SHARED,
        contentVersion: null,
        createdAt: 1,
        checkedAt: 1,
      })
    )
    await author.mutation(api.articles.deleteArticle, { id: draft })
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    expect(await shareRow(t, 'abcdefgh')).toMatchObject({
      quote: null,
      passageId: null,
    })
  })

  test('a republish with new text clears the shares whose line it lost', async () => {
    const { t, ids, author, reader } = await setup()
    const { code } = await shareTide(reader, ids.article)
    await t.run((ctx) =>
      ctx.db.patch(ids.article, {
        published: false,
        content: doc('The ferry leaves at seven. The tide is gentle today.'),
      })
    )
    await publishDraft(author, ids.article)
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    expect((await shareRow(t, code))!.quote).toBeNull()
  })

  test('a cleared share is not re-linked by a republish; sharing again makes a new code', async () => {
    const { t, ids, reader } = await setup()
    const personal = await oldPersonalLink(t, ids.article, ids.reader)
    const old = await shareTide(reader, ids.article)
    await t.mutation(internal.articles.setAllArticlesToDraft, {})
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    await t.run((ctx) => ctx.db.patch(ids.article, { published: true }))
    // Cleared rows of a public article: the article, never the old line.
    for (const code of [personal, old.code])
      expect(await t.query(api.shares.resolve, { code })).toMatchObject({
        status: 'changed',
        passage: null,
      })
    const again = await shareTide(reader, ids.article)
    expect(await shareTide(t, ids.article)).toEqual(again)
    const passageId = (await shareRow(t, again.code))!.passageId!
    expect(again.code).toBe(
      await canonicalCode(SECRET, ids.article, passageId, 1)
    )
    expect(
      await t.query(api.shares.resolve, { code: again.code })
    ).toMatchObject({ status: 'exact' })
  })

  test('many shares are reconciled in bounded batches', async () => {
    const { t, ids } = await setup()
    const total = RECONCILE_BATCH * 2 + 5
    await t.run(async (ctx) => {
      for (let i = 0; i < total; i++) {
        await ctx.db.insert('shares', {
          code: `c${String(i).padStart(7, '2')}`,
          kind: 'canonical',
          articleId: ids.article,
          passageId: `p${i}`,
          sentenceStart: 1,
          sentenceEnd: 1,
          quote: `A line that is not in the article, number ${i}.`,
          contentVersion: 1,
          createdAt: 1,
          checkedAt: 1,
        })
      }
    })
    expect(
      await t.mutation(internal.shares.reconcileArticle, {
        articleId: ids.article,
      })
    ).toEqual({ cleared: RECONCILE_BATCH, done: false })
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    const rows = await t.run((ctx) => ctx.db.query('shares').collect())
    expect(rows).toHaveLength(total)
    expect(rows.every((s) => s.quote === null)).toBe(true)
  })
})

describe('sweep', () => {
  test('is registered as a cron', () => {
    const jobs = (crons as unknown as { crons: Record<string, unknown> }).crons
    expect(Object.keys(jobs)).toContain('sweep passage share quotes')
  })

  test('with no shares it writes nothing', async () => {
    const { t } = await setup()
    expect(await t.mutation(internal.shares.sweep, {})).toEqual({
      seen: 0,
      rechecked: 0,
      cleared: 0,
      purged: 0,
      skipped: 0,
      failed: 0,
      done: true,
    })
    expect(await t.run((ctx) => ctx.db.query('shareSweeps').collect())).toEqual(
      []
    )
  })

  test('an unchanged article: no share row is written', async () => {
    const { t, ids, reader } = await setup()
    const { code } = await shareTide(reader, ids.article)
    const before = await shareRow(t, code)
    expect(await t.mutation(internal.shares.sweep, {})).toMatchObject({
      seen: 1,
      rechecked: 0,
      cleared: 0,
    })
    expect(await shareRow(t, code)).toEqual(before)
  })

  test('catches an edit and an unpublish that skipped the reconcile call', async () => {
    const { t, ids, reader } = await setup()
    const tide = await shareTide(reader, ids.article)
    const people = await shareAt(reader, ids.article, PEOPLE_START)
    vi.advanceTimersByTime(1000)
    await edit(
      t,
      ids.article,
      doc('The ferry leaves at seven.', 'People read on the crossing.')
    )
    expect(await t.mutation(internal.shares.sweep, {})).toMatchObject({
      rechecked: 2,
      cleared: 1,
    })
    expect((await shareRow(t, tide.code))!.quote).toBeNull()
    const kept = (await shareRow(t, people.code))!
    expect(await t.mutation(internal.shares.sweep, {})).toMatchObject({
      rechecked: 0,
    })
    expect(await shareRow(t, people.code)).toEqual(kept)
    await t.run((ctx) => ctx.db.patch(ids.article, { published: false }))
    await t.mutation(internal.shares.sweep, {})
    expect((await shareRow(t, people.code))!.quote).toBeNull()
  })

  test('a saved position that is no longer a valid cursor starts the pass again', async () => {
    const { t, ids, reader } = await setup()
    const { code } = await shareTide(reader, ids.article)
    await t.run((ctx) =>
      ctx.db.insert('shareSweeps', {
        key: 'shares',
        cursor: 'not-a-cursor',
        lastRunAt: 1,
      })
    )
    await t.run((ctx) => ctx.db.patch(ids.article, { published: false }))
    expect(await t.mutation(internal.shares.sweep, {})).toMatchObject({
      seen: 1,
      cleared: 1,
      done: true,
    })
    expect((await shareRow(t, code))!.quote).toBeNull()
    expect(
      await t.run((ctx) => ctx.db.query('shareSweeps').unique())
    ).toMatchObject({ cursor: null })
  })

  test('walks a large table in bounded steps', async () => {
    const { t, ids } = await setup()
    const total = RECONCILE_BATCH * 2 + 5
    await t.run(async (ctx) => {
      for (let i = 0; i < total; i++) {
        await ctx.db.insert('shares', {
          code: `s${String(i).padStart(7, '2')}`,
          kind: 'canonical',
          articleId: ids.article,
          passageId: `p${i}`,
          sentenceStart: 1,
          sentenceEnd: 1,
          quote: `A line that is not in the article, number ${i}.`,
          contentVersion: 1,
          createdAt: 1,
          checkedAt: 1,
        })
      }
      await ctx.db.patch(ids.article, { updatedAt: 2 })
    })
    expect(await t.mutation(internal.shares.sweep, { steps: 1 })).toMatchObject(
      {
        seen: RECONCILE_BATCH,
        cleared: RECONCILE_BATCH,
        done: false,
      }
    )
    await t.mutation(internal.shares.sweep, {})
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    const rows = await t.run((ctx) => ctx.db.query('shares').collect())
    expect(rows.every((r) => r.quote === null)).toBe(true)
    expect(
      await t.run((ctx) => ctx.db.query('shareSweeps').unique())
    ).toMatchObject({ cursor: null, lastPassAt: expect.any(Number) })
  })
  test('deletes a cleared row only after the retention period', async () => {
    const { t, ids, reader } = await setup()
    const tide = await shareTide(reader, ids.article)
    const people = await shareAt(reader, ids.article, PEOPLE_START)
    await t.run((ctx) => ctx.db.patch(ids.article, { published: false }))
    await t.mutation(internal.shares.sweep, {})
    expect((await shareRow(t, tide.code))!.clearedAt).toEqual(
      expect.any(Number)
    )
    vi.advanceTimersByTime(CLEARED_SHARE_RETENTION_MS - 1000)
    expect(await t.mutation(internal.shares.sweep, {})).toMatchObject({
      purged: 0,
    })
    vi.advanceTimersByTime(2000)
    expect(await t.mutation(internal.shares.sweep, {})).toMatchObject({
      purged: 2,
    })
    expect(await shareRow(t, tide.code)).toBeNull()
    expect(await shareRow(t, people.code)).toBeNull()
  })

  test('reads at most a fixed number of articles per step and resumes there', async () => {
    const { t, ids } = await setup()
    const extra = SWEEP_ARTICLES_PER_STEP + 3
    const articleIds = await t.run(async (ctx) => {
      const out: Id<'articles'>[] = []
      for (let i = 0; i < extra; i++) {
        const source = (await ctx.db.get(ids.article))!
        const { _id, _creationTime, ...rest } = source
        void _id
        void _creationTime
        out.push(
          await ctx.db.insert('articles', {
            ...rest,
            slug: `copy-${i}`,
            updatedAt: 5,
          })
        )
      }
      for (const [i, articleId] of out.entries()) {
        await ctx.db.insert('shares', {
          code: `r${String(i).padStart(7, '2')}`,
          kind: 'canonical',
          articleId,
          passageId: `p${i}`,
          sentenceStart: 1,
          sentenceEnd: 1,
          quote: `A line that is not in the article, number ${i}.`,
          contentVersion: 1,
          createdAt: 1,
          checkedAt: 1,
        })
      }
      return out
    })
    const first = await t.mutation(internal.shares.sweep, { steps: 1 })
    expect(first).toMatchObject({
      seen: SWEEP_ARTICLES_PER_STEP,
      cleared: SWEEP_ARTICLES_PER_STEP,
      done: false,
    })
    const state = await t.run((ctx) => ctx.db.query('shareSweeps').unique())
    expect(state).toMatchObject({
      cursor: null,
      resumeAfter: expect.any(String),
    })
    const second = await t.mutation(internal.shares.sweep, { steps: 1 })
    expect(second).toMatchObject({ seen: 3, cleared: 3, done: true })
    const rows = await t.run((ctx) => ctx.db.query('shares').collect())
    expect(rows.filter((r) => articleIds.includes(r.articleId))).toHaveLength(
      extra
    )
    expect(rows.every((r) => r.quote === null)).toBe(true)
    expect(
      await t.run((ctx) => ctx.db.query('shareSweeps').unique())
    ).toMatchObject({ cursor: null, lastPassAt: expect.any(Number) })
  })

  test('an article past the size limits is skipped and marked checked', async () => {
    const { t, ids, reader } = await setup()
    const tide = await shareTide(reader, ids.article)
    vi.advanceTimersByTime(1000)
    await edit(
      t,
      ids.article,
      doc(SHARED + ' ' + 'x'.repeat(MAX_SHAREABLE_CHARACTERS))
    )
    expect(await t.mutation(internal.shares.sweep, {})).toMatchObject({
      skipped: 1,
      cleared: 0,
    })
    const row = (await shareRow(t, tide.code))!
    expect(row.quote).toBe(SHARED)
    expect(row.checkedAt).toBe(Date.now())
    expect(await t.mutation(internal.shares.sweep, {})).toMatchObject({
      skipped: 0,
      rechecked: 0,
    })
    expect(
      await t.mutation(internal.shares.reconcileArticle, {
        articleId: ids.article,
      })
    ).toEqual({ cleared: 0, done: true })
    expect(await t.query(api.shares.resolve, { code: tide.code })).toBeNull()
    expect((await shareRow(t, tide.code))!.quote).toBe(SHARED)
  })
  test('walks at least 60,000 rows a day, more than signed-out sharing can add', () => {
    expect(SWEEP_ROWS_PER_DAY).toBe(SWEEP_RUNS_PER_DAY * 25 * RECONCILE_BATCH)
    expect(SWEEP_ROWS_PER_DAY).toBeGreaterThanOrEqual(SIGNED_OUT_SHARES_PER_DAY)
    const job = (
      crons as unknown as {
        crons: Record<string, { schedule: { type: string; hours: number } }>
      }
    ).crons['sweep passage share quotes']!
    expect(job.schedule).toEqual({
      type: 'interval',
      hours: 24 / SWEEP_RUNS_PER_DAY,
    })
  })

  test('steps that stop at the article budget do not use up the run', async () => {
    const { t, ids } = await setup()
    const articleIds = await t.run(async (ctx) => {
      const source = (await ctx.db.get(ids.article))!
      const { _id, _creationTime, ...rest } = source
      void _id
      void _creationTime
      const out: Id<'articles'>[] = []
      for (let i = 0; i < 30; i++)
        out.push(
          await ctx.db.insert('articles', {
            ...rest,
            slug: `a${i}`,
            updatedAt: 5,
          })
        )
      for (let i = 0; i < 250; i++)
        await ctx.db.insert('shares', {
          code: `t${String(i).padStart(7, '2')}`,
          kind: 'canonical',
          articleId: out[i % 30]!,
          passageId: `p${i}`,
          sentenceStart: 1,
          sentenceEnd: 1,
          quote: `A line that is not in the article, number ${i}.`,
          contentVersion: 1,
          createdAt: 1,
          checkedAt: 1,
        })
      return out
    })
    // One cron run: three full pages, each needing several article budgets.
    await t.mutation(internal.shares.sweep, {})
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    const rows = await t.run((ctx) => ctx.db.query('shares').collect())
    const mine = rows.filter((r) => articleIds.includes(r.articleId))
    expect(mine).toHaveLength(250)
    expect(mine.every((r) => r.quote === null)).toBe(true)
    expect(
      await t.run((ctx) => ctx.db.query('shareSweeps').unique())
    ).toMatchObject({ cursor: null, lastPassAt: expect.any(Number) })
  })

  test('deleted rows are never a resume point', async () => {
    const { t, ids } = await setup()
    await t.run(async (ctx) => {
      const source = (await ctx.db.get(ids.article))!
      const { _id, _creationTime, ...rest } = source
      void _id
      void _creationTime
      const out: Id<'articles'>[] = []
      for (let i = 0; i < 20; i++)
        out.push(
          await ctx.db.insert('articles', {
            ...rest,
            slug: `b${i}`,
            updatedAt: 5,
          })
        )
      // Alternating: an old cleared row, then a live row of another article.
      for (let i = 0; i < 100; i++)
        await ctx.db.insert('shares', {
          code: `u${String(i).padStart(7, '2')}`,
          kind: 'canonical',
          articleId: out[i % 20]!,
          passageId: i % 2 ? `p${i}` : null,
          sentenceStart: i % 2 ? 1 : null,
          sentenceEnd: i % 2 ? 1 : null,
          // Live rows keep a line that is still there, so a revisit costs a read.
          quote: i % 2 ? SHARED : null,
          contentVersion: 1,
          createdAt: 1,
          checkedAt: 1,
          ...(i % 2 ? {} : { clearedAt: 1 }),
        })
    })
    vi.advanceTimersByTime(CLEARED_SHARE_RETENTION_MS + 1000)
    let steps = 0
    let done = false
    while (!done && steps < 200) {
      done = (await t.mutation(internal.shares.sweep, { steps: 1 })).done
      steps++
    }
    expect(done).toBe(true)
    // 50 live rows over 10 articles, 8 articles a step: 7 steps, each
    // resuming after the last live row it handled.
    expect(steps).toBe(7)
    const rows = await t.run((ctx) => ctx.db.query('shares').collect())
    const kept = rows.filter((r) => r.code.startsWith('u'))
    expect(kept).toHaveLength(50)
    expect(kept.every((r) => r.quote === SHARED)).toBe(true)
    expect(
      await t.run((ctx) => ctx.db.query('retiredShareCodes').collect())
    ).toHaveLength(50)
  })

  test('a deleted share’s code is never issued again', async () => {
    const { t, ids } = await setup()
    const first = await shareTide(t, ids.article)
    await t.run((ctx) => ctx.db.patch(ids.article, { published: false }))
    await t.mutation(internal.shares.sweep, {})
    vi.advanceTimersByTime(CLEARED_SHARE_RETENTION_MS + 1000)
    expect(await t.mutation(internal.shares.sweep, {})).toMatchObject({
      purged: 1,
    })
    expect(await shareRow(t, first.code)).toBeNull()
    expect(await t.query(api.shares.resolve, { code: first.code })).toBeNull()
    await t.run((ctx) => ctx.db.patch(ids.article, { published: true }))
    // The same line again: its first canonical code is retired, so another.
    const again = await shareTide(t, ids.article)
    expect(again.code).not.toBe(first.code)
    expect(again.code).toBe(
      await canonicalCode(
        SECRET,
        String(ids.article),
        (await shareRow(t, again.code))!.passageId!,
        1
      )
    )
  })
})

describe('shareCodeOf', () => {
  test('only a code of the share alphabet and length, before any lookup', () => {
    expect(shareCodeOf(' ABCDEFGH ')).toBe('abcdefgh')
    for (const value of [
      '',
      'abcdefg',
      'abcdefghj',
      'abcdefg1',
      'abcdefgl',
      'a'.repeat(63) + '\u{1F600}',
      'abcdefg\u{1F600}',
      'x'.repeat(10_000),
    ])
      expect(shareCodeOf(value), value.slice(0, 20)).toBeNull()
  })
})

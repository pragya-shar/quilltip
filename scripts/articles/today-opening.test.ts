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
import { canonicalText, sentencesOf } from '../../lib/passages/sentences'
import shared from '../../contracts/shared/test-vectors.json'
import { seedAddress } from '../chain/fixtures'
import {
  EXCLUDE_LIMIT,
  MIN_WORDS_AFTER_OPENING,
  MORE_LIMIT,
  PEEK_WORDS,
  WINDOW_MS,
  cleanExclude,
  compareForWindow,
  firstSentence,
  minutesLeft,
  openingOf,
  readAnchor,
  SHORTER_FLOOR_WORDS,
  fallbackOpeningOf,
  SHORTER_WORDS,
  shorterOpeningsOf,
  windowOf,
} from '../../convex/lib/todayOpening'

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
const MINUTE = 60 * 1000
/** Half past seven, inside the 07:00 window, for articles of that hour. */
const HALF_PAST = NOW + 30 * MINUTE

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

/** n writers with one article each, published a day before NOW. */
async function catalogue(t: ReturnType<typeof convexTest>, n: number) {
  return t.run(async (ctx) => {
    const ids: Id<'articles'>[] = []
    for (let i = 0; i < n; i++) {
      const username = `writer${i}`
      const authorId = await writer(ctx, username, `Writer ${i}`)
      ids.push(
        await article(ctx, authorId, username, `a${i}`, NOW - 24 * HOUR - i)
      )
    }
    return ids
  })
}

describe('today.opening', () => {
  test('an empty catalogue opens on nothing, and says so', async () => {
    const t = convexTest(schema, modules)
    const result = await t.query(api.today.opening, { at: NOW })
    expect(result.opening).toBeNull()
    expect(result.more).toEqual([])
    expect(result.window).toEqual(windowOf(NOW))
  })

  test('never a draft, an unpublished article, a placeholder title or an article with no paragraph', async () => {
    const t = convexTest(schema, modules)
    await t.run(async (ctx) => {
      const day = NOW - 24 * HOUR
      const draftAuthor = await writer(ctx, 'drafter')
      await article(ctx, draftAuthor, 'drafter', 'draft', day, {
        published: false,
        publishedAt: undefined,
      })
      // Published once, then taken back: still carries a publishedAt.
      const privateAuthor = await writer(ctx, 'private')
      await article(ctx, privateAuthor, 'private', 'hidden', day, {
        published: false,
      })
      const emptyAuthor = await writer(ctx, 'empty')
      await article(ctx, emptyAuthor, 'empty', 'empty', day, {
        content: { type: 'doc', content: [] },
      })
      const imageAuthor = await writer(ctx, 'image')
      await article(ctx, imageAuthor, 'image', 'image', day, {
        content: {
          type: 'doc',
          content: [
            { type: 'heading', content: [{ type: 'text', text: SENTENCE }] },
            { type: 'image', attrs: { src: 'x' } },
          ],
        },
      })
      const untitledAuthor = await writer(ctx, 'untitled')
      await article(ctx, untitledAuthor, 'untitled', 'untitled', day, {
        title: 'Untitled',
      })
    })
    const result = await t.query(api.today.opening, { at: NOW })
    expect(result.opening).toBeNull()
    expect(result.more).toEqual([])
  })

  test('a catalogue whose only article has one paragraph opens on it, and Read more goes to its top', async () => {
    const t = convexTest(schema, modules)
    const id = await t.run(async (ctx) => {
      const authorId = await writer(ctx, 'short')
      return article(ctx, authorId, 'short', 'short', NOW - 24 * HOUR, {
        content: body(1, 4),
      })
    })
    const result = await t.query(api.today.opening, { at: NOW })
    expect(result.opening).toMatchObject({
      articleId: id,
      paragraphs: [expect.stringMatching(/^Part 1: /)],
      continues: false,
      readMoreHref: '/short/short',
      minutesLeft: 0,
    })
    expect(result.more).toEqual([])
  })

  test('a long single paragraph opens cut at a sentence, and Read more goes to the top', async () => {
    const t = convexTest(schema, modules)
    await t.run(async (ctx) => {
      const authorId = await writer(ctx, 'long')
      return article(ctx, authorId, 'long', 'long', NOW - 24 * HOUR, {
        content: body(1, 30),
      })
    })
    const result = await t.query(api.today.opening, { at: NOW })
    expect(result.opening!.paragraphs).toHaveLength(1)
    expect(result.opening!.paragraphs[0]).toMatch(/bread\.$/)
    expect(result.opening!.continues).toBe(true)
    expect(result.opening!.readMoreHref).toBe('/long/long')
    expect(result.opening!.minutesLeft).toBeGreaterThan(0)
  })

  test('an article the rule opens comes before any one-paragraph article', async () => {
    const t = convexTest(schema, modules)
    const [eligible] = await catalogue(t, 1)
    await t.run(async (ctx) => {
      const authorId = await writer(ctx, 'short')
      return article(ctx, authorId, 'short', 'short', NOW - HOUR, {
        content: body(1, 4),
      })
    })
    const result = await t.query(api.today.opening, { at: NOW })
    expect(result.opening!.articleId).toBe(eligible)
    // A one-paragraph article opens only when nothing else can; it is not
    // listed.
    expect(result.more).toEqual([])
  })

  test('the opening has a title, a byline, its first paragraphs and a link, and nothing private', async () => {
    const t = convexTest(schema, modules)
    const [id] = await catalogue(t, 1)
    const result = await t.query(api.today.opening, { at: NOW })
    expect(result.opening).toEqual({
      articleId: id,
      title: 'Title a0',
      href: '/writer0/a0',
      author: { name: 'Writer 0', username: 'writer0' },
      publishedAt: NOW - 24 * HOUR,
      readMinutes: expect.any(Number),
      paragraphs: expect.any(Array),
      continues: true,
      // Three paragraphs shown (0 to 2): Read more continues at the fourth.
      readMoreHref: '/writer0/a0#s-3-0',
      minutesLeft: expect.any(Number),
      // The first words of the fourth paragraph, faded under the opening.
      peek: expect.stringMatching(/^a0 Part 4: /),
      // The shorter openings a short phone shows instead.
      shorter: expect.any(Array),
    })
    // Whole paragraphs up to 90 words: three of 30 words (90).
    expect(result.opening!.paragraphs).toHaveLength(3)
    expect(result.opening!.paragraphs[0]).toMatch(/^a0 Part 1: /)
    expect(result.opening!.paragraphs[2]).toMatch(/^a0 Part 3: /)
    // 270 words left at 230 a minute.
    expect(result.opening!.minutesLeft).toBe(2)
    expect(JSON.stringify(result)).not.toContain('private planning notes')
  })

  test('the same window gives the same article; the opening moves with the window', async () => {
    const t = convexTest(schema, modules)
    await catalogue(t, 8)
    const { startsAt, endsAt } = windowOf(NOW)
    const first = await t.query(api.today.opening, { at: startsAt })
    const last = await t.query(api.today.opening, { at: endsAt - 1 })
    const again = await t.query(api.today.opening, { at: NOW })
    expect(last).toEqual(first)
    expect(again).toEqual(first)

    const seen = new Set<string>()
    for (let w = 0; w < 12; w++) {
      const r = await t.query(api.today.opening, { at: NOW + w * WINDOW_MS })
      seen.add(r.opening!.articleId)
    }
    expect(seen.size).toBeGreaterThan(1)
  })

  test('among the candidates, each writer opens Today in turn, tipped or not', async () => {
    const t = convexTest(schema, modules)
    const ids = await catalogue(t, 6)
    // The first writer's article is the most tipped by far.
    await t.run((ctx) =>
      ctx.db.patch(ids[0]!, { tipCount: 900, totalTipsUsd: 900 })
    )
    const counts = new Map<string, number>()
    const windows = 240
    for (let w = 0; w < windows; w++) {
      const r = await t.query(api.today.opening, { at: NOW + w * WINDOW_MS })
      const id = r.opening!.articleId
      counts.set(id, (counts.get(id) ?? 0) + 1)
    }
    expect(counts.size).toBe(6)
    // Each of 6 writers expects 40 of 240; tips change nothing.
    for (const n of counts.values()) {
      expect(n).toBeGreaterThan(15)
      expect(n).toBeLessThan(70)
    }
  })

  test('one article per writer: their newest', async () => {
    const t = convexTest(schema, modules)
    const newest = await t.run(async (ctx) => {
      const authorId = await writer(ctx, 'prolific')
      await article(ctx, authorId, 'prolific', 'old', NOW - 48 * HOUR)
      await article(ctx, authorId, 'prolific', 'older', NOW - 72 * HOUR)
      return article(ctx, authorId, 'prolific', 'new', NOW - 24 * HOUR)
    })
    const result = await t.query(api.today.opening, { at: NOW })
    expect(result.opening!.articleId).toBe(newest)
    expect(result.more).toEqual([])
  })

  test('more to read is a short list that ends, without the opening', async () => {
    const t = convexTest(schema, modules)
    await catalogue(t, 15)
    const result = await t.query(api.today.opening, { at: NOW })
    expect(result.more).toHaveLength(MORE_LIMIT)
    const ids = [
      result.opening!.articleId,
      ...result.more.map((m) => m.articleId),
    ]
    expect(new Set(ids).size).toBe(ids.length)
    for (const item of result.more) {
      expect(item.href).toMatch(/^\/writer\d+\/a\d+$/)
      expect(item.first).toMatch(
        /^a\d+ Part 1: The ledger sat in the drawer under the bread\.$/
      )
    }
  })

  test('an article from the current hour follows the hour’s order, and the opening holds', async () => {
    const t = convexTest(schema, modules)
    const [older] = await catalogue(t, 1)
    const fresh = await t.run(async (ctx) => {
      const authorId = await writer(ctx, 'fresh')
      return article(ctx, authorId, 'fresh', 'fresh', HALF_PAST - 10 * MINUTE)
    })
    const now = await t.query(api.today.opening, { at: HALF_PAST })
    expect(now.opening!.articleId).toBe(older)
    expect(now.more.map((m) => m.articleId)).toEqual([fresh])
    // Later in the same hour: the same opening.
    const later = await t.query(api.today.opening, {
      at: HALF_PAST + 29 * MINUTE,
    })
    expect(later.opening!.articleId).toBe(older)
  })

  test('a catalogue whose every article is from the current hour opens on its newest', async () => {
    const t = convexTest(schema, modules)
    const start = windowOf(HALF_PAST).startsAt
    const [first, second, third] = await t.run(async (ctx) => {
      const ids: Id<'articles'>[] = []
      for (const [i, at] of [
        start,
        start + 10 * MINUTE,
        start + 20 * MINUTE,
      ].entries()) {
        const authorId = await writer(ctx, `hour${i}`)
        ids.push(await article(ctx, authorId, `hour${i}`, `h${i}`, at))
      }
      return ids
    })
    const result = await t.query(api.today.opening, { at: HALF_PAST })
    expect(result.opening!.articleId).toBe(third)
    expect(result.more.map((m) => m.articleId)).toEqual([second, first])
  })

  test('a catalogue from today but an earlier hour opens in the hour’s order', async () => {
    const t = convexTest(schema, modules)
    const start = windowOf(HALF_PAST).startsAt
    const ids = await t.run(async (ctx) => {
      const ids: Id<'articles'>[] = []
      for (let i = 0; i < 4; i++) {
        const authorId = await writer(ctx, `early${i}`)
        ids.push(
          await article(
            ctx,
            authorId,
            `early${i}`,
            `e${i}`,
            start - (i + 1) * HOUR
          )
        )
      }
      return ids
    })
    const result = await t.query(api.today.opening, { at: HALF_PAST })
    const order = [...ids].sort(compareForWindow(windowOf(HALF_PAST).index))
    expect([
      result.opening!.articleId,
      ...result.more.map((m) => m.articleId),
    ]).toEqual(order)
  })

  test('at the hour boundary an article of the past hour joins the hour’s order', async () => {
    const t = convexTest(schema, modules)
    const [older] = await catalogue(t, 1)
    if (!older) throw new Error('the catalogue made no article')
    const nextHour = windowOf(HALF_PAST).endsAt
    const fresh = await t.run(async (ctx) => {
      const authorId = await writer(ctx, 'fresh')
      return article(ctx, authorId, 'fresh', 'fresh', HALF_PAST)
    })
    // The last moment of the hour: the opening held, the new article after it.
    const before = await t.query(api.today.opening, { at: nextHour - 1 })
    expect(before.opening!.articleId).toBe(older)
    expect(before.more.map((m) => m.articleId)).toEqual([fresh])
    // The first moment of the next hour: both are in that hour's order.
    const after = await t.query(api.today.opening, { at: nextHour })
    const order = [older, fresh].sort(
      compareForWindow(windowOf(nextHour).index)
    )
    expect([
      after.opening!.articleId,
      ...after.more.map((m) => m.articleId),
    ]).toEqual(order)
  })

  test('an article published after the moment rendered is not shown yet', async () => {
    const t = convexTest(schema, modules)
    const start = windowOf(HALF_PAST).startsAt
    const [early, late] = await t.run(async (ctx) => {
      const a = await writer(ctx, 'early')
      const b = await writer(ctx, 'late')
      return [
        await article(ctx, a, 'early', 'early', start + 1),
        await article(ctx, b, 'late', 'late', HALF_PAST + 1),
      ]
    })
    const now = await t.query(api.today.opening, { at: HALF_PAST })
    expect(now.opening!.articleId).toBe(early)
    expect(now.more).toEqual([])
    const after = await t.query(api.today.opening, { at: HALF_PAST + 1 })
    expect(after.opening!.articleId).toBe(late)
  })

  test('an opened article from the current hour moves to the back like any other', async () => {
    const t = convexTest(schema, modules)
    const start = windowOf(HALF_PAST).startsAt
    const [older, newer] = await t.run(async (ctx) => {
      const a = await writer(ctx, 'older')
      const b = await writer(ctx, 'newer')
      return [
        await article(ctx, a, 'older', 'older', start + 1),
        await article(ctx, b, 'newer', 'newer', start + 10 * MINUTE),
      ]
    })
    const result = await t.query(api.today.opening, {
      at: HALF_PAST,
      exclude: [newer],
    })
    expect(result.opening!.articleId).toBe(older)
    // A skipped article does not fill the list once another opens.
    expect(result.more).toEqual([])
  })

  test('a finished article is skipped while another exists', async () => {
    const t = convexTest(schema, modules)
    await catalogue(t, 3)
    const plain = await t.query(api.today.opening, { at: NOW })
    const finished = plain.opening!.articleId
    const result = await t.query(api.today.opening, {
      at: NOW,
      exclude: [finished],
    })
    expect(result.opening!.articleId).not.toBe(finished)
    expect(result.more.map((m) => m.articleId)).not.toContain(finished)

    // Finished everything: the opening is still an article, never empty.
    const all = [finished, ...plain.more.map((m) => m.articleId)]
    const none = await t.query(api.today.opening, { at: NOW, exclude: all })
    expect(none.opening).not.toBeNull()
  })

  test('a writer whose account is gone is skipped', async () => {
    const t = convexTest(schema, modules)
    const kept = await t.run(async (ctx) => {
      const goneId = await writer(ctx, 'gone')
      await article(ctx, goneId, 'gone', 'gone', NOW - 24 * HOUR)
      await ctx.db.delete(goneId)
      const authorId = await writer(ctx, 'here')
      return article(ctx, authorId, 'here', 'here', NOW - 48 * HOUR)
    })
    const result = await t.query(api.today.opening, { at: NOW })
    expect(result.opening!.articleId).toBe(kept)
    expect(result.opening!.author).toEqual({ name: 'here', username: 'here' })
  })

  test('the byline and the link use the current handle', async () => {
    const t = convexTest(schema, modules)
    await t.run(async (ctx) => {
      const authorId = await writer(ctx, 'new_handle', 'Ama')
      await article(ctx, authorId, 'old_handle', 'piece', NOW - 24 * HOUR)
    })
    const result = await t.query(api.today.opening, { at: NOW })
    expect(result.opening!.href).toBe('/new_handle/piece')
    expect(result.opening!.author.name).toBe('Ama')
  })
})

describe('the opening rule', () => {
  test('takes whole paragraphs up to 90 words, never more', () => {
    // Paragraphs of 29 words: three fit (87), the fourth would not.
    const opening = openingOf(body(12, 3))!
    expect(opening.paragraphs).toHaveLength(3)
    expect(opening.shownWords).toBe(87)
    expect(opening.continues).toBe(true)
    // Paragraphs of 47 words: one fits (47), two would not (94).
    expect(openingOf(body(4, 5))!.paragraphs).toHaveLength(1)
    // A short article shows whole, and says it does not continue.
    const whole = openingOf(body(2, 4))!
    expect(whole.paragraphs).toHaveLength(2)
    expect(whole.continues).toBe(false)
    expect(whole.shownWords).toBe(whole.totalWords)
    expect(opening.nextParagraph).toBe(3)
  })

  test('the peek is the first words not shown, from where Read more continues', () => {
    // Whole paragraphs: the next paragraph's first words.
    const whole = openingOf(body(12, 3))!
    expect(whole.peek).toMatch(/^Part 4: /)
    expect(whole.peek.split(' ')).toHaveLength(PEEK_WORDS)
    // A cut paragraph: the words after the cut, in the same paragraph.
    const cut = openingOf(body(2, 30))!
    const shown = cut.paragraphs[0]!.split(' ').length
    const first = body(2, 30).content[0]!.content[0]!.text.split(' ')
    expect(cut.peek).toBe(first.slice(shown, shown + PEEK_WORDS).join(' '))
    // A whole article: nothing to peek at.
    expect(openingOf(body(2, 4))!.peek).toBe('')
  })

  test('a first paragraph over 90 words is cut at a sentence', () => {
    // 30 sentences of nine words in one paragraph, then a second paragraph.
    const opening = openingOf(body(2, 30))!
    expect(opening.paragraphs).toHaveLength(1)
    expect(opening.shownWords).toBeLessThanOrEqual(90)
    expect(opening.paragraphs[0]).toMatch(/bread\.$/)
    expect(opening.continues).toBe(true)
    // Reading continues in the same first paragraph.
    expect(opening.nextParagraph).toBe(0)
  })

  test('needs at least two body paragraphs', () => {
    expect(openingOf(body(1, 30))).toBeNull()
    expect(openingOf(body(2, 1))).not.toBeNull()
  })

  test('reads paragraphs in quotes, joins line breaks, skips headings and empty paragraphs', () => {
    const doc = {
      type: 'doc',
      content: [
        { type: 'heading', content: [{ type: 'text', text: 'Heading' }] },
        { type: 'paragraph', content: [] },
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Line one' },
            { type: 'hardBreak' },
            { type: 'text', text: 'line two.', marks: [{ type: 'bold' }] },
          ],
        },
        {
          type: 'blockquote',
          content: [
            paragraph(`${SENTENCE} ${SENTENCE} ${SENTENCE} ${SENTENCE}`),
          ],
        },
        paragraph(`${SENTENCE} ${SENTENCE} ${SENTENCE}`),
      ],
    }
    expect(openingOf(doc)!.paragraphs[0]).toBe('Line one line two.')
    expect(openingOf(doc)!.paragraphs).toHaveLength(3)
  })

  test('minutes left are the remaining words at 230 a minute, rounded up', () => {
    expect(minutesLeft(0)).toBe(0)
    expect(minutesLeft(-5)).toBe(0)
    expect(minutesLeft(1)).toBe(1)
    expect(minutesLeft(230)).toBe(1)
    expect(minutesLeft(231)).toBe(2)
    expect(minutesLeft(920)).toBe(4)
  })

  test('a first sentence is whole, or cut at a word', () => {
    expect(firstSentence('One. Two.')).toBe('One.')
    expect(firstSentence('No full stop')).toBe('No full stop')
    const long = `${'word '.repeat(60)}end.`
    expect(firstSentence(long).length).toBeLessThanOrEqual(180)
    expect(firstSentence(long)).toMatch(/word…$/)
    expect(firstSentence('')).toBe('')
  })

  test('a first sentence ends where the article view ends it', () => {
    // A title, initials, a Latin abbreviation and dotted letters stay open.
    expect(
      firstSentence(
        'The first time Mr. Danczak came to the back door I thought he was lost. He was not.'
      )
    ).toBe(
      'The first time Mr. Danczak came to the back door I thought he was lost.'
    )
    expect(firstSentence('J. M. Coetzee wrote it. Then he left.')).toBe(
      'J. M. Coetzee wrote it.'
    )
    expect(
      firstSentence('It was Ali vs. Frazier that night. Nobody slept.')
    ).toBe('It was Ali vs. Frazier that night.')
    expect(
      firstSentence('She moved to the U.S. Army base in May. It rained.')
    ).toBe('She moved to the U.S. Army base in May.')
    // "No." is an abbreviation before a number and a word at a sentence end.
    expect(firstSentence('See No. 4 on the list. It is short.')).toBe(
      'See No. 4 on the list.'
    )
    expect(firstSentence('She said no. Then she left.')).toBe('She said no.')
    // A list number opens its sentence. A closing quote stays with its stop.
    expect(firstSentence('1. Weigh the coffee. Then grind.')).toBe(
      '1. Weigh the coffee.'
    )
    expect(firstSentence('“Stay.” She did not.')).toBe('“Stay.”')
  })

  test('a long first sentence is cut at a word, whatever its stops', () => {
    const long = `Mr. ${'word '.repeat(200)}end. Next.`
    expect(firstSentence(long).length).toBeLessThanOrEqual(180)
    expect(firstSentence(long)).toMatch(/^Mr\. word .*word…$/)
  })

  test('cleans the skip list: ids only, at most the limit', () => {
    const many = Array.from({ length: 60 }, (_, i) => `id${i}`)
    expect(cleanExclude(many).size).toBe(EXCLUDE_LIMIT)
    expect([
      ...cleanExclude(['ok1', '../x', '', 'a b', 'x'.repeat(65)]),
    ]).toEqual(['ok1'])
    expect(cleanExclude(undefined).size).toBe(0)
  })
})

describe('today.opening past the first page', () => {
  test('a writer whose newest article is older than 60 others still gets a turn', async () => {
    const t = convexTest(schema, modules)
    const quiet = await t.run(async (ctx) => {
      const busyId = await writer(ctx, 'busy')
      for (let i = 0; i < 70; i++)
        await article(ctx, busyId, 'busy', `busy-${i}`, NOW - 24 * HOUR - i)
      const quietId = await writer(ctx, 'quiet')
      return article(ctx, quietId, 'quiet', 'quiet', NOW - 30 * 24 * HOUR)
    })
    const result = await t.query(api.today.opening, { at: NOW })
    const ids = [
      result.opening!.articleId,
      ...result.more.map((m) => m.articleId),
    ]
    expect(ids).toContain(quiet)
    expect(ids).toHaveLength(2)
  })

  test('60 newer articles without a body do not leave Today empty', async () => {
    const t = convexTest(schema, modules)
    const real = await t.run(async (ctx) => {
      const notesId = await writer(ctx, 'notes')
      for (let i = 0; i < 70; i++)
        await article(ctx, notesId, 'notes', `note-${i}`, NOW - 24 * HOUR - i, {
          content: body(1, 1),
        })
      const writerId = await writer(ctx, 'writer')
      return article(ctx, writerId, 'writer', 'real', NOW - 30 * 24 * HOUR)
    })
    const result = await t.query(api.today.opening, { at: NOW })
    expect(result.opening!.articleId).toBe(real)
  })

  test('200 newer one-paragraph articles still leave Today open, on the newest of them', async () => {
    const t = convexTest(schema, modules)
    const newest = await t.run(async (ctx) => {
      const notesId = await writer(ctx, 'notes')
      let first: Id<'articles'> | null = null
      for (let i = 0; i < 210; i++) {
        const id = await article(
          ctx,
          notesId,
          'notes',
          `note-${i}`,
          NOW - 24 * HOUR - i,
          {
            content: body(1, 1),
          }
        )
        first ??= id
      }
      // Older than the 200 read: not reached.
      const writerId = await writer(ctx, 'writer')
      await article(ctx, writerId, 'writer', 'real', NOW - 30 * 24 * HOUR)
      return first
    })
    const result = await t.query(api.today.opening, { at: NOW })
    expect(result.opening!.articleId).toBe(newest)
    expect(result.opening!.readMoreHref).toBe('/notes/note-0')
  })
})

describe('today.latestDraft', () => {
  test('the caller’s own newest draft: id, title and words; nothing for anyone else', async () => {
    const t = convexTest(schema, modules)
    const ids = await t.run(async (ctx) => {
      const me = await writer(ctx, 'me')
      const other = await writer(ctx, 'other')
      await article(ctx, me, 'me', 'old-draft', 0, {
        published: false,
        publishedAt: undefined,
        updatedAt: 10,
      })
      const latest = await article(ctx, me, 'me', 'new-draft', 0, {
        published: false,
        publishedAt: undefined,
        title: '  The year I stopped buying books ',
        content: { type: 'doc', content: [paragraph('One two three four.')] },
        updatedAt: 20,
      })
      // A newer published article and another writer's draft never count.
      await article(ctx, me, 'me', 'published', NOW, { updatedAt: 30 })
      await article(ctx, other, 'other', 'their-draft', 0, {
        published: false,
        publishedAt: undefined,
        updatedAt: 40,
      })
      return { me, other, latest }
    })
    expect(await t.query(api.today.latestDraft, {})).toBeNull()
    const mine = await t
      .withIdentity({ subject: `${ids.me}|session` })
      .query(api.today.latestDraft, {})
    expect(mine).toEqual({
      id: ids.latest,
      title: 'The year I stopped buying books',
      words: 4,
    })
    const nobody = await t.run(async (ctx) => writer(ctx, 'nobody'))
    expect(
      await t
        .withIdentity({ subject: `${nobody}|session` })
        .query(api.today.latestDraft, {})
    ).toBeNull()
  })
})

describe('Read more', () => {
  test('a whole article links to itself, with no anchor', async () => {
    const t = convexTest(schema, modules)
    await t.run(async (ctx) => {
      const authorId = await writer(ctx, 'short')
      await article(ctx, authorId, 'short', 'short', NOW - 24 * HOUR, {
        content: body(2, 4),
      })
    })
    const result = await t.query(api.today.opening, { at: NOW })
    expect(result.opening!.continues).toBe(false)
    expect(result.opening!.readMoreHref).toBe('/short/short')
  })

  test('paragraphs in quotes count, as the article view counts them', () => {
    const doc = {
      type: 'doc',
      content: [
        paragraph(`${SENTENCE} `.repeat(6)),
        { type: 'blockquote', content: [paragraph(`${SENTENCE} `.repeat(3))] },
        { type: 'heading', content: [{ type: 'text', text: 'Heading' }] },
        paragraph(`${SENTENCE} `.repeat(6)),
      ],
    }
    // 54 + 27 words fit; the third body paragraph (index 2) does not.
    expect(openingOf(doc)!.nextParagraph).toBe(2)
    expect(openingOf(doc)!.nextSentence).toBe(0)
    expect(readAnchor(2)).toBe('s-2-0')
    expect(readAnchor(2, 3)).toBe('s-2-3')
  })

  test('a cut paragraph continues at the start of that paragraph', async () => {
    const t = convexTest(schema, modules)
    await t.run(async (ctx) => {
      const authorId = await writer(ctx, 'cut')
      return article(ctx, authorId, 'cut', 'cut', NOW - 24 * HOUR, {
        content: body(2, 30),
      })
    })
    const result = await t.query(api.today.opening, { at: NOW })
    // "Part 1: " and nine sentences of nine words: 83 words shown, reading
    // goes on at sentence 9 of paragraph 0. The link names the paragraph:
    // only paragraphs have an id in the article's server HTML.
    expect(result.opening!.readMoreHref).toBe('/cut/cut#s-0-0')
  })
})

/** The sentences of a paragraph node, by the shared rule, as plain text. */
const sentencesIn = (node: unknown) =>
  sentencesOf(canonicalText(node)).map((s) => s.text.replace(/\s+/g, ' '))

describe('the first sentence not fully shown', () => {
  test('is 0 when the opening shows whole paragraphs', () => {
    const opening = openingOf(body(12, 3))!
    expect(opening.nextParagraph).toBe(3)
    expect(opening.nextSentence).toBe(0)
  })

  test('after a cut at a sentence, is the next sentence, where the peek starts', () => {
    const doc = body(2, 30)
    const opening = openingOf(doc)!
    const sentences = sentencesIn(doc.content[0])
    const k = opening.nextSentence
    expect(k).toBe(9)
    // Every sentence before it is shown whole, and the opening ends there.
    expect(opening.paragraphs[0]).toBe(sentences.slice(0, k).join(' '))
    // The peek starts with that sentence.
    expect(sentences.slice(k).join(' ').startsWith(opening.peek)).toBe(true)
  })

  test('after a cut at a word, is the sentence that was cut', () => {
    const run = (n: number) =>
      Array.from({ length: n }, (_, i) => `Word${i}`).join(' ')
    // One sentence of 120 words: cut at word 90, inside sentence 0.
    const long = {
      type: 'doc',
      content: [paragraph(`${run(120)}.`), paragraph(SENTENCE)],
    }
    const first = openingOf(long)!
    expect(first.paragraphs[0]).toMatch(/…$/)
    expect(first.shownWords).toBe(90)
    expect(first.nextSentence).toBe(0)
    // A short sentence, then one of 120 words: too little before the long
    // one, so the cut is at a word inside sentence 1.
    const short = {
      type: 'doc',
      content: [
        paragraph(`Five words in this one. ${run(120)}.`),
        paragraph(SENTENCE),
      ],
    }
    const second = openingOf(short)!
    expect(second.paragraphs[0]).toMatch(/^Five words in this one\. .*…$/)
    expect(second.nextSentence).toBe(1)
  })

  test('the cut follows the shared sentence rule: an abbreviation does not end a sentence', () => {
    const run = (n: number) =>
      Array.from({ length: n }, (_, i) => `W${i}`).join(' ')
    // A sentence of 50 words, then one that says "Dr." at word 9 and runs
    // past the opening. The last stop inside 90 words is after "Dr.", which
    // does not end a sentence; the cut is after the first sentence.
    const text = `${run(50)}. Then it was ${run(4)} Dr. Okafor who ${run(60)}.`
    const opening = openingOf({
      type: 'doc',
      content: [paragraph(text), paragraph(SENTENCE)],
    })!
    expect(opening.paragraphs[0]).toBe(`${run(50)}.`)
    expect(opening.shownWords).toBe(50)
    expect(opening.nextSentence).toBe(1)
    expect(sentencesIn(paragraph(text))[1]).toMatch(
      /^Then it was .* Dr\. Okafor/
    )
  })

  test('a hard break counts as a space, as the article view counts it', () => {
    const run = (n: number) =>
      Array.from({ length: n }, (_, i) => `H${i}`).join(' ')
    const node = {
      type: 'paragraph',
      content: [
        { type: 'text', text: `${run(45)}.` },
        { type: 'hardBreak' },
        { type: 'text', text: `${run(70)}.` },
      ],
    }
    const opening = openingOf({
      type: 'doc',
      content: [node, paragraph(SENTENCE)],
    })!
    expect(opening.paragraphs[0]).toBe(`${run(45)}.`)
    expect(opening.nextSentence).toBe(1)
    expect(sentencesIn(node)).toHaveLength(2)
  })
})

describe('the read is bounded', () => {
  test('at most 200 articles are read: a writer behind them is not a candidate that day', async () => {
    const t = convexTest(schema, modules)
    const quiet = await t.run(async (ctx) => {
      const busyId = await writer(ctx, 'busy')
      for (let i = 0; i < 210; i++)
        await article(ctx, busyId, 'busy', `busy-${i}`, NOW - 24 * HOUR - i)
      const quietId = await writer(ctx, 'quiet')
      return article(ctx, quietId, 'quiet', 'quiet', NOW - 30 * 24 * HOUR)
    })
    const result = await t.query(api.today.opening, { at: NOW })
    const ids = [
      result.opening!.articleId,
      ...result.more.map((m) => m.articleId),
    ]
    expect(ids).toHaveLength(1)
    expect(ids).not.toContain(quiet)
  })

  test('more than 50 articles at one publish time do not stall the read', async () => {
    const t = convexTest(schema, modules)
    const quiet = await t.run(async (ctx) => {
      const busyId = await writer(ctx, 'busy')
      for (let i = 0; i < 60; i++)
        await article(ctx, busyId, 'busy', `same-${i}`, NOW - 24 * HOUR)
      const quietId = await writer(ctx, 'quiet')
      return article(ctx, quietId, 'quiet', 'quiet', NOW - 30 * 24 * HOUR)
    })
    const result = await t.query(api.today.opening, { at: NOW })
    const ids = [
      result.opening!.articleId,
      ...result.more.map((m) => m.articleId),
    ]
    expect(ids).toContain(quiet)
  })
})

describe('a short first paragraph', () => {
  test('goes on into the next paragraph, cut at a sentence, never past 90 words', () => {
    const doc = {
      type: 'doc',
      content: [
        paragraph('A short first paragraph of eight words.'),
        paragraph(Array.from({ length: 30 }, () => SENTENCE).join(' ')),
        paragraph(SENTENCE),
      ],
    }
    const opening = openingOf(doc)!
    expect(opening.paragraphs).toHaveLength(2)
    expect(opening.shownWords).toBeGreaterThanOrEqual(40)
    expect(opening.shownWords).toBeLessThanOrEqual(90)
    expect(opening.paragraphs[1]).toMatch(/bread\.$/)
    // Read more continues in the paragraph that was cut.
    expect(opening.nextParagraph).toBe(1)
    expect(opening.continues).toBe(true)
  })
})

describe('the shorter openings', () => {
  const firstWords = (
    doc: { content: { content: { text: string }[] }[] },
    n: number
  ) =>
    doc.content
      .map((p) => p.content[0]!.text)
      .join(' ')
      .split(' ')
      .slice(0, n)
      .join(' ')

  test('one per budget, each a whole-sentence part of the opening, the last the floor', () => {
    const doc = body(12, 3)
    const whole = openingOf(doc)!
    const cuts = shorterOpeningsOf(doc, whole)
    expect(cuts).toHaveLength(SHORTER_WORDS.length)
    expect(SHORTER_WORDS.at(-1)).toBe(SHORTER_FLOOR_WORDS)
    // Paragraphs of 29 words: two fit 60, one fits 35; the floor (20) ends
    // after the first paragraph's second sentence ("Part 1: " + 9 + 9).
    expect(cuts.map((cut) => cut.words)).toEqual([58, 29, 20])
    expect(cuts.map((cut) => cut.nextParagraph)).toEqual([2, 1, 0])
    for (const cut of cuts) {
      expect(cut.words).toBeLessThanOrEqual(whole.shownWords)
      expect(cut.ellipsis).toBe(false)
      expect(firstWords(doc, cut.words)).toMatch(/[.!?]$/)
    }
    // The faded line is the first words not shown.
    const first = doc.content[0]!.content[0]!.text.split(' ')
    expect(cuts[2]!.peek).toBe(first.slice(20, 20 + PEEK_WORDS).join(' '))
    expect(cuts[1]!.peek).toMatch(/^Part 2: /)
  })

  test('a long first paragraph is cut after a sentence, and reading goes on in it', () => {
    const doc = body(2, 30)
    const cuts = shorterOpeningsOf(doc, openingOf(doc)!)
    // "Part 1: " and sentences of nine words: 11, 20, 29, ... words.
    expect(cuts.map((cut) => cut.words)).toEqual([56, 29, 20])
    expect(cuts.map((cut) => cut.nextParagraph)).toEqual([0, 0, 0])
    const words = doc.content[0]!.content[0]!.text.split(' ')
    expect(cuts[0]!.peek).toBe(words.slice(56, 56 + PEEK_WORDS).join(' '))
  })

  test('never longer than the opening, nor than the budget before', () => {
    // A short article shown whole (32 words): no level shows more.
    const doc = body(2, 1)
    const whole = openingOf(doc)!
    expect(whole.continues).toBe(false)
    const cuts = shorterOpeningsOf(doc, whole).map((cut) => cut.words)
    expect(cuts[0]).toBeLessThanOrEqual(whole.shownWords)
    for (let i = 1; i < cuts.length; i++)
      expect(cuts[i]).toBeLessThanOrEqual(cuts[i - 1]!)
  })

  test('a budget no sentence fits is cut at a word, with an ellipsis', () => {
    // One sentence of 120 words, then another paragraph: no whole sentence
    // fits 60, 35 or 20, so each level ends at a word and shows "…".
    const run = Array.from({ length: 120 }, (_, i) => `Word${i}`).join(' ')
    const doc = {
      type: 'doc',
      content: [paragraph(`${run}.`), paragraph(SENTENCE)],
    }
    const cuts = shorterOpeningsOf(doc, openingOf(doc)!)
    expect(cuts.map((cut) => cut.words)).toEqual([60, 35, 20])
    expect(cuts.map((cut) => cut.ellipsis)).toEqual([true, true, true])
    expect(cuts.map((cut) => cut.nextParagraph)).toEqual([0, 0, 0])
    // Reading goes on at the next word.
    expect(cuts[2]!.peek.split(' ')[0]).toBe('Word20')
  })

  test('a word cut never ends straight after a comma or on an opening quote or bracket', () => {
    const words = Array.from({ length: 30 }, (_, i) => `w${i}`)
    // Word 20 (the floor's last) ends with a comma; word 19 opens a quote.
    words[19] = '“quoted'
    words[18] = 'list,'
    const doc = {
      type: 'doc',
      content: [
        paragraph(`${words.join(' ')} and on to the end.`),
        paragraph(SENTENCE),
      ],
    }
    const cuts = shorterOpeningsOf(doc, openingOf(doc)!)
    // 20 would end on '“quoted', 19 after 'list,': the cut steps back to 18.
    expect(cuts[2]!.words).toBe(18)
    expect(cuts[2]!.ellipsis).toBe(true)
  })

  test('no article gives a level of 0 words', () => {
    const run = (n: number) =>
      Array.from({ length: n }, (_, i) => `Word${i}`).join(' ')
    const docs = [
      body(12, 3),
      body(2, 30),
      body(1, 1),
      body(3, 1),
      { type: 'doc', content: [paragraph(`${run(400)}.`)] },
      { type: 'doc', content: [paragraph('One.'), paragraph(`${run(90)}.`)] },
      {
        type: 'doc',
        content: [paragraph(`“${run(70)}”`), paragraph(SENTENCE)],
      },
      { type: 'doc', content: [paragraph(`${run(25)},`), paragraph(SENTENCE)] },
    ]
    for (const doc of docs) {
      const whole = openingOf(doc) ?? fallbackOpeningOf(doc)!
      for (const cut of shorterOpeningsOf(doc, whole)) {
        expect(cut.words).toBeGreaterThan(0)
        expect(cut.words).toBeLessThanOrEqual(whole.shownWords)
      }
    }
  })

  test('the query sends them with their own Read more and minutes left', async () => {
    const t = convexTest(schema, modules)
    await t.run(async (ctx) => {
      const authorId = await writer(ctx, 'fit')
      return article(ctx, authorId, 'fit', 'fit', NOW - 24 * HOUR, {
        content: body(12, 3),
      })
    })
    const result = await t.query(api.today.opening, { at: NOW })
    expect(result.opening!.shorter).toEqual([
      expect.objectContaining({ words: 58, readMoreHref: '/fit/fit#s-2-0' }),
      expect.objectContaining({ words: 29, readMoreHref: '/fit/fit#s-1-0' }),
      expect.objectContaining({
        words: 20,
        ellipsis: false,
        readMoreHref: '/fit/fit#s-0-0',
      }),
    ])
    // 12 paragraphs of 29 words: 348 in all.
    expect(result.opening!.shorter.map((cut) => cut.minutesLeft)).toEqual([
      minutesLeft(348 - 58),
      minutesLeft(348 - 29),
      minutesLeft(348 - 20),
    ])
  })
})

describe('the opening is an article a reader can tip', () => {
  /** Three writers with one article each, published a day apart. */
  async function three(t: ReturnType<typeof convexTest>, tipsOn: boolean[]) {
    return t.run(async (ctx) => {
      const ids: Id<'articles'>[] = []
      for (let i = 0; i < 3; i++) {
        const username = `w${i}`
        const authorId = await writer(ctx, username)
        ids.push(
          await article(
            ctx,
            authorId,
            username,
            `t${i}`,
            NOW - (i + 1) * 24 * HOUR,
            {},
            tipsOn[i]
          )
        )
      }
      return ids
    })
  }

  test('only one has tips on: it opens, and the others stay in More to read', async () => {
    for (const on of [0, 1, 2]) {
      const t = convexTest(schema, modules)
      const ids = await three(
        t,
        [0, 1, 2].map((i) => i === on)
      )
      const result = await t.query(api.today.opening, { at: NOW })
      expect(result.opening!.articleId).toBe(ids[on])
      expect(result.more.map((m) => m.articleId).sort()).toEqual(
        ids.filter((_, i) => i !== on).sort()
      )
    }
  })

  test('the hour still chooses among the articles whose tips are on', async () => {
    const t = convexTest(schema, modules)
    const ids = await three(t, [true, true, false])
    const seen = new Set<string>()
    for (let hour = 0; hour < 24; hour++) {
      const result = await t.query(api.today.opening, {
        at: NOW + hour * HOUR,
      })
      seen.add(result.opening!.articleId)
    }
    expect([...seen].sort()).toEqual([ids[0], ids[1]].sort())
  })

  test('a registration that pays someone else, or a writer who moved their address, is not tippable', async () => {
    const t = convexTest(schema, modules)
    const [split, moved, on] = await t.run(async (ctx) => {
      const ids: Id<'articles'>[] = []
      for (let i = 0; i < 3; i++) {
        const username = `x${i}`
        const authorId = await writer(ctx, username)
        ids.push(
          await article(
            ctx,
            authorId,
            username,
            `x${i}`,
            NOW - (i + 1) * 24 * HOUR,
            {},
            false
          )
        )
      }
      // Pays a second recipient.
      await register(ctx, ids[0]!, addressOf('x0'), [
        { recipient: addressOf('x0'), bps: 5000 },
        { recipient: addressOf('someone-else'), bps: 5000 },
      ])
      // Registered to an address the writer no longer has verified.
      await register(ctx, ids[1]!, addressOf('an-old-wallet'))
      await register(ctx, ids[2]!, addressOf('x2'))
      return ids
    })
    const result = await t.query(api.today.opening, { at: NOW })
    expect(result.opening!.articleId).toBe(on)
    expect(result.more.map((m) => m.articleId)).toEqual(
      expect.arrayContaining([split, moved])
    )
  })

  test('with no article whose tips are on, the newest opens', async () => {
    const t = convexTest(schema, modules)
    const ids = await three(t, [false, false, false])
    // w0's article is the newest (a day before NOW).
    for (let hour = 0; hour < 6; hour++) {
      const result = await t.query(api.today.opening, {
        at: NOW + hour * HOUR,
      })
      expect(result.opening!.articleId).toBe(ids[0])
      expect(result.more).toHaveLength(2)
    }
  })

  test('with the balance contract not configured, the newest opens', async () => {
    vi.stubEnv('TAB_CONTRACT_ID', '')
    const t = convexTest(schema, modules)
    const ids = await three(t, [true, true, true])
    const result = await t.query(api.today.opening, { at: NOW })
    expect(result.opening!.articleId).toBe(ids[0])
  })

  test('an article the reader finished does not open over unfinished ones with tips off', async () => {
    const t = convexTest(schema, modules)
    // Only w1's article has tips on, and the reader has finished it.
    const ids = await three(t, [false, true, false])
    const result = await t.query(api.today.opening, {
      at: NOW,
      exclude: [ids[1]!],
    })
    // The newest unfinished article opens (w0's, a day before NOW).
    expect(result.opening!.articleId).toBe(ids[0])
  })

  /** Two writers: `a` and `b`, a day and two days old, with these bodies. */
  async function pair(
    t: ReturnType<typeof convexTest>,
    a: { content: unknown; tips: boolean },
    b: { content: unknown; tips: boolean }
  ) {
    return t.run(async (ctx) => {
      const ids: Id<'articles'>[] = []
      for (const [i, x] of [a, b].entries()) {
        const username = `p${i}`
        const authorId = await writer(ctx, username)
        ids.push(
          await article(
            ctx,
            authorId,
            username,
            `p${i}`,
            NOW - (i + 1) * 24 * HOUR,
            { content: x.content as Doc<'articles'>['content'] },
            x.tips
          )
        )
      }
      return ids
    })
  }

  test('a short article does not open while a long one with tips on exists', async () => {
    const t = convexTest(schema, modules)
    // body(2, 4): 74 words, all shown. body(12, 3): 348 words, 87 shown.
    expect(openingOf(body(12, 3))!.totalWords - 87).toBeGreaterThanOrEqual(
      MIN_WORDS_AFTER_OPENING
    )
    const [short, long] = await pair(
      t,
      { content: body(2, 4), tips: true },
      { content: body(12, 3), tips: true }
    )
    for (let hour = 0; hour < 12; hour++) {
      const result = await t.query(api.today.opening, {
        at: NOW + hour * HOUR,
      })
      expect(result.opening!.articleId).toBe(long)
      expect(result.more.map((m) => m.articleId)).toEqual([short])
    }
  })

  test('a long article with tips off and a short one with tips on: neither qualifies, so the newest opens', async () => {
    const t = convexTest(schema, modules)
    const [newestShort] = await pair(
      t,
      { content: body(2, 4), tips: true },
      { content: body(12, 3), tips: false }
    )
    const result = await t.query(api.today.opening, { at: NOW })
    expect(result.opening!.articleId).toBe(newestShort)
  })

  test('just under the words needed after the opening does not qualify; just enough does', async () => {
    // Three paragraphs of 29 words shown (87), then paragraphs of 29.
    const enough = body(3 + Math.ceil(MIN_WORDS_AFTER_OPENING / 29), 3)
    const under = body(3 + Math.floor(MIN_WORDS_AFTER_OPENING / 29), 3)
    const left = (doc: unknown) => {
      const o = openingOf(doc)!
      return o.totalWords - o.shownWords
    }
    expect(left(enough)).toBeGreaterThanOrEqual(MIN_WORDS_AFTER_OPENING)
    expect(left(under)).toBeLessThan(MIN_WORDS_AFTER_OPENING)
    const t = convexTest(schema, modules)
    const [, ok] = await pair(
      t,
      { content: under, tips: true },
      { content: enough, tips: true }
    )
    const result = await t.query(api.today.opening, { at: NOW })
    expect(result.opening!.articleId).toBe(ok)
  })
})

describe('today.opening on the reading form', () => {
  test('shows the words the page shows: no control the reading view drops', async () => {
    const RLE = String.fromCharCode(0x202b)
    const PDF = String.fromCharCode(0x202c)
    const t = convexTest(schema, modules)
    await t.run(async (ctx) => {
      const id = await writer(ctx, 'pasted')
      const content = body(12, 3, 'pasted ')
      // Pasted right-to-left text in a link in the first paragraph.
      const first = content.content[0] as { content: unknown[] }
      first.content.unshift({
        type: 'text',
        text: `Go ${RLE}here${PDF} `,
        marks: [{ type: 'link', attrs: { href: 'https://example.com' } }],
      })
      await article(ctx, id, 'pasted', 'pasted', NOW - 24 * HOUR, { content })
    })
    const result = await t.query(api.today.opening, { at: NOW })
    const shown = result.opening!.paragraphs.join(' ')
    expect(shown).toContain('Go here')
    expect(shown).not.toMatch(/[‪-‮]/)
  })
})

describe('today.opening on the reading form, every path', () => {
  const RLE = String.fromCharCode(0x202b)
  const PDF = String.fromCharCode(0x202c)
  const CONTROLS = /[‪-‮⁦-⁩]/
  const pasted = {
    type: 'text',
    text: `Go ${RLE}here${PDF} `,
    marks: [{ type: 'link', attrs: { href: 'https://example.com' } }],
  }

  test('the one-paragraph fallback shows the words the page shows', async () => {
    const t = convexTest(schema, modules)
    await t.run(async (ctx) => {
      const id = await writer(ctx, 'single')
      const content = body(1, 3, 'single ')
      ;(content.content[0] as { content: unknown[] }).content.unshift(pasted)
      await article(ctx, id, 'single', 'single', NOW - 24 * HOUR, { content })
    })
    const result = await t.query(api.today.opening, { at: NOW })
    expect(result.opening).not.toBeNull()
    expect(result.opening!.paragraphs.join(' ')).toContain('Go here')
    expect(result.opening!.paragraphs.join(' ')).not.toMatch(CONTROLS)
  })

  test('the shorter openings show the words the page shows', async () => {
    const t = convexTest(schema, modules)
    await t.run(async (ctx) => {
      const id = await writer(ctx, 'shorter')
      const content = body(12, 3, 'shorter ')
      // In the second paragraph: past every shorter cut, inside a peek.
      ;(content.content[1] as { content: unknown[] }).content.unshift(pasted)
      await article(ctx, id, 'shorter', 'shorter', NOW - 24 * HOUR, {
        content,
      })
    })
    const result = await t.query(api.today.opening, { at: NOW })
    const cuts = result.opening!.shorter ?? []
    expect(cuts.length).toBeGreaterThan(0)
    expect(JSON.stringify(cuts)).not.toMatch(CONTROLS)
    expect(JSON.stringify(result.opening)).not.toMatch(CONTROLS)
  })

  test('an article past the reading limits does not open Today', async () => {
    const t = convexTest(schema, modules)
    await t.run(async (ctx) => {
      const id = await writer(ctx, 'huge')
      const content = body(3, 3, 'huge ')
      ;(content.content[0] as { content: unknown[] }).content.push({
        type: 'text',
        text: ` ${'a'.repeat(50_001)}`,
      })
      await article(ctx, id, 'huge', 'huge', NOW - 24 * HOUR, { content })
    })
    const result = await t.query(api.today.opening, { at: NOW })
    expect(result.opening).toBeNull()
    expect(result.more).toEqual([])
  })
})

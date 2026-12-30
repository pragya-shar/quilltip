// Synthetic public data for the page-load budget check. It mirrors the shape
// of the public queries the measured pages read, so CI can render real pages
// without a backend or secrets. All text here is written for the fixture.

import { LIBRARY_TEXTS, pathOf } from '../../lib/library/texts'
import {
  fallbackOpeningOf,
  firstSentence,
  minutesLeft,
  openingOf,
  readAnchor,
  shorterOpeningsOf,
  windowOf,
} from '../../convex/lib/todayOpening'

export const FIXTURE_WRITER = 'fixture-writer'
export const FIXTURE_SLUG = 'the-lamp-on-orchard-street'
export const FIXTURE_ARTICLE_PATH = `/${FIXTURE_WRITER}/${FIXTURE_SLUG}`
/** The writer's other published articles, 2 to 9. */
export const fixtureArticlePath = (n: number) =>
  `/${FIXTURE_WRITER}/fixture-article-${n}`
/** An unpublished article by the fixture writer: no public page shows it. */
export const FIXTURE_DRAFT = {
  slug: 'the-unsent-letter',
  title: 'The Unsent Letter',
  text: 'This draft sentence must never reach a public page.',
}

const PARAGRAPHS = [
  'The lamp on Orchard Street came on every evening at a quarter past six, a little before the others, as if it had somewhere to be.',
  'Noor had walked past it for eleven years without once looking up. She knew the cracked kerb under it, the bakery bins beside it and the dent in the post where a delivery van had misjudged the corner one wet November, but the lamp itself had never been part of the picture she kept of the street.',
  'That changed on the evening it did not come on. The bakery had closed early, the bins were already out, and the corner sat in a grey half-light that made the whole street look unfinished, like a sketch somebody meant to come back to.',
  'She stood there longer than she meant to. A man with a dog stopped as well, then a teenager with a skateboard under one arm, and for a moment the three of them looked up at the dark glass together, the way people look at a clock that has stopped.',
  '“It’s always first,” the man said, to nobody in particular.',
  '“I thought I imagined that,” said Noor.',
  'The teenager shrugged. “My nan times her tea by it.”',
  'They laughed, and then they did not quite know how to leave. Strangers who have shared a small surprise owe each other something, even if it is only a nod, and none of them had worked out the size of the debt.',
  'The next morning Noor wrote to the council. She was not sure what she expected: a reference number, perhaps, or a form that asked her to describe the lamp in a box too small for the description.',
  'What came back was a short reply from someone called Ade, who looked after the street lights on that side of the river. He thanked her, said the lamp was one of the old ones with a slightly faster timer, and promised a visit within the week.',
  'He came on the Thursday. Noor saw the van from her window and went down, telling herself it was to check the work, though really she wanted to see the inside of a thing she had suddenly started to care about.',
  'Ade let her look. The timer was a small grey box with a dial that had drifted over the years. “Most of them run late,” he said. “This one decided to run early. I could set it right.”',
  'Noor thought about the teenager’s nan and her tea, and about the man with the dog, and about all the evenings the lamp had quietly told the street it was time to go home.',
  '“Could you set it wrong?” she asked. “The same wrong as before.”',
  'Ade looked at her for a long second, then at the dial, then back at her. He did not say anything about regulations. He turned the dial a fraction past where it should have been and closed the box.',
  'That evening the lamp came on at a quarter past six. Noor was not at the window to see it. She was downstairs, on the corner, with the man and the dog, and the teenager, and an older woman with a thermos who said she had heard there might be a small gathering.',
  'Nobody made a speech. Someone had brought biscuits from the bakery. The lamp hummed above them, and when the others came on a few minutes later, down the length of the street, it looked for all the world as if they were catching up.',
  'Noor still walks past it most days. She looks up now. Sometimes she thinks about writing to Ade again, just to say thank you properly, but she suspects he already knows.',
]

export const FIXTURE_SHARE_CODE = 'k7m2p9qa'
export const FIXTURE_SHARE_LINE = PARAGRAPHS[0]!

const FIXTURE_AUTHOR = {
  id: 'fixtureauthor0000000000000000000',
  name: 'Fixture Writer',
  username: FIXTURE_WRITER,
}

const BASE_TIME = 1_790_000_000_000

function articleContent(paragraphs: string[]) {
  return {
    type: 'doc',
    attrs: { quilltipAppearance: null },
    content: paragraphs.map((text) => ({
      type: 'paragraph',
      attrs: { textAlign: null },
      content: [{ type: 'text', text }],
    })),
  }
}

function fixtureArticle(index: number, draft = false) {
  const title = draft
    ? FIXTURE_DRAFT.title
    : index === 0
      ? 'The Lamp on Orchard Street'
      : `Fixture Article ${index + 1}: Notes from a Quiet Street`
  const slug = draft
    ? FIXTURE_DRAFT.slug
    : index === 0
      ? FIXTURE_SLUG
      : `fixture-article-${index + 1}`
  const paragraphs = draft
    ? [FIXTURE_DRAFT.text]
    : index === 0
      ? PARAGRAPHS
      : PARAGRAPHS.slice(0, 6)
  return {
    _creationTime: BASE_TIME - index * 86_400_000,
    _id: `fixturearticle${String(index).padStart(18, '0')}`,
    arweaveStatus: undefined,
    author: FIXTURE_AUTHOR,
    authorId: FIXTURE_AUTHOR.id,
    authorName: FIXTURE_AUTHOR.name,
    authorUsername: FIXTURE_WRITER,
    content: articleContent(paragraphs),
    contentVersion: 1,
    // No cover: list cards use the local public-domain artwork, so the check
    // needs no image host.
    coverImage: undefined,
    createdAt: BASE_TIME - index * 86_400_000,
    excerpt:
      'A street lamp that always came on a little early, and the neighbours who noticed when it stopped.',
    highlightCount: 0,
    published: !draft,
    publishedAt: draft ? undefined : BASE_TIME - index * 86_400_000,
    readTime: index === 0 ? 4 : 1,
    // Real rows carry the search text too; /articles must not send it.
    searchContent: `${title} ${paragraphs.join(' ')}`,
    slug,
    tags: ['stories'],
    tipCount: 0,
    tipStats: { totalTips: 0, totalAmountUsd: 0, uniqueTippers: 0 },
    title,
    totalTipsUsd: 0,
    updatedAt: BASE_TIME - index * 86_400_000,
    viewCount: 0,
  }
}

/**
 * Every row the fixture writer has, as the database holds them. The public
 * queries below return published rows only, as the real Convex queries do.
 */
const ROWS = [
  // An opening and a full list: Today shows up to 12 after the opening.
  ...Array.from({ length: 13 }, (_, index) => fixtureArticle(index)),
  fixtureArticle(13, true),
]
const publishedRows = () => ROWS.filter((row) => row.published)
const ARTICLES = publishedRows()

/**
 * Changes for checks that edit the fixture while the app runs. The pages and
 * the list read the rows as they are at that moment.
 */
let writerHandle = FIXTURE_WRITER
let writes = 0

function writeRow(slug: string) {
  const row = ROWS.find((candidate) => candidate.slug === slug)
  if (!row) throw new Error(`No fixture article ${slug}`)
  // Every write sets updatedAt, as the real mutations do.
  row.updatedAt = BASE_TIME + ++writes
  return row
}

/** The version the route check reports for an article. */
export function fixtureArticleVersion(slug: string) {
  const row = ROWS.find((candidate) => candidate.slug === slug)
  if (!row) throw new Error(`No fixture article ${slug}`)
  return `${row._id}:${row.updatedAt}`
}

/** Publishes or hides an article, as an unpublish or a republish does. */
export function setFixtureArticlePublished(slug: string, published: boolean) {
  const row = writeRow(slug)
  row.published = published
  row.publishedAt = published ? row.updatedAt : undefined
}

/**
 * Deletes the article at `slug` and publishes a different one there, with
 * another id and the given text, as a later article taking a freed slug does.
 */
export function replaceFixtureArticle(slug: string, text: string) {
  const row = writeRow(slug)
  row._id = `fixturereplaced${String(writes).padStart(17, '0')}`
  row.content = articleContent([text])
  row.searchContent = `${row.title} ${text}`
  row.published = true
}

/** The writer's current handle; the fixture handle redirects to it. */
export function setFixtureWriterHandle(handle: string) {
  writerHandle = handle
}

function publishedBySlug(username: unknown, slug: unknown) {
  if (username !== writerHandle) return null
  return publishedRows().find((row) => row.slug === slug) ?? null
}

type QueryArgs = Record<string, unknown>

/**
 * Today's answer (`today.opening`): the articles in their fixed order, the
 * skipped ones (`exclude`) moved to the back, as the query does. The first
 * opens Today, up to 12 follow. Built with the query's own opening rule, so
 * the page renders what the backend would send for these articles.
 */
function todayOpening(at: number, exclude: unknown) {
  const skip = new Set(Array.isArray(exclude) ? exclude : [])
  const articles = publishedRows()
  const ordered = [
    ...articles.filter((a) => !skip.has(a._id)),
    ...articles.filter((a) => skip.has(a._id)),
  ]
  const card = (article: (typeof ARTICLES)[number]) => ({
    articleId: article._id,
    title: article.title,
    href: `/${FIXTURE_WRITER}/${article.slug}`,
    author: { name: FIXTURE_AUTHOR.name, username: FIXTURE_WRITER },
    readMinutes: article.readTime,
  })
  const first = ordered[0]!
  const opening = openingOf(first.content)!
  return {
    window: windowOf(at),
    opening: {
      ...card(first),
      publishedAt: first.publishedAt,
      paragraphs: opening.paragraphs,
      continues: opening.continues,
      readMoreHref: opening.continues
        ? `/${FIXTURE_WRITER}/${first.slug}#${readAnchor(opening.nextParagraph)}`
        : `/${FIXTURE_WRITER}/${first.slug}`,
      minutesLeft: minutesLeft(opening.totalWords - opening.shownWords),
      peek: opening.peek,
      shorter: shorterOpeningsOf(first.content, opening).map((cut) => ({
        words: cut.words,
        ellipsis: cut.ellipsis,
        readMoreHref: `/${FIXTURE_WRITER}/${first.slug}#${readAnchor(cut.nextParagraph)}`,
        minutesLeft: minutesLeft(opening.totalWords - cut.words),
        peek: cut.peek,
      })),
    },
    more: ordered.slice(1, 13).map((article) => ({
      ...card(article),
      first: firstSentence(openingOf(article.content)!.paragraphs[0]!),
    })),
    library: true,
  }
}

/** Answers a public query by function path, or returns undefined if unknown. */
export function answerFixtureQuery(
  path: string,
  args: QueryArgs
): { value: unknown } | undefined {
  switch (path) {
    case 'shares:resolve': {
      const article = publishedBySlug(writerHandle, FIXTURE_SLUG)
      if (args.code !== FIXTURE_SHARE_CODE || !article) return { value: null }
      return {
        value: {
          status: 'exact',
          article: {
            id: article._id,
            slug: article.slug,
            title: article.title,
            writerName: article.author.name,
            href: `/${writerHandle}/${article.slug}`,
            contentVersion: article.contentVersion,
          },
          passage: {
            passageId: 'fixture-share-line',
            sentenceStart: 0,
            sentenceEnd: 0,
            startOffset: 0,
            endOffset: FIXTURE_SHARE_LINE.length,
            text: FIXTURE_SHARE_LINE,
          },
        },
      }
    }
    case 'publicRoutes:resolvePublicRoute': {
      if (args.slug === undefined && writerNameSample(args.username))
        return { value: { kind: 'found' } }
      if (args.username !== writerHandle) {
        // An earlier handle redirects to the current one.
        const moved =
          args.username === FIXTURE_WRITER &&
          (args.slug === undefined ||
            publishedBySlug(writerHandle, args.slug) !== null)
        return {
          value: moved
            ? { kind: 'moved', username: writerHandle }
            : { kind: 'missing' },
        }
      }
      if (args.slug === undefined) return { value: { kind: 'found' } }
      const article = publishedBySlug(args.username, args.slug)
      return {
        value: article
          ? { kind: 'found', version: fixtureArticleVersion(article.slug) }
          : { kind: 'missing' },
      }
    }
    // The proxy's /articles check (#609) asks for a handle no writer can have.
    case 'publicRoutes:publicRouteExists':
      return {
        value:
          (args.slug === undefined &&
            Boolean(writerNameSample(args.username))) ||
          (args.username === writerHandle &&
            (args.slug === undefined ||
              publishedBySlug(writerHandle, args.slug) !== null)),
      }
    case 'articles:getArticleBySlug': {
      const row = publishedBySlug(args.username, args.slug)
      // As the real query: the search text is not sent.
      return { value: row && { ...row, searchContent: undefined } }
    }
    // The article view's live check: the id and text version only.
    case 'articles:getArticleVersion': {
      const row = publishedBySlug(args.username, args.slug)
      return {
        value: row
          ? { _id: row._id, contentVersion: row.contentVersion ?? 0 }
          : null,
      }
    }
    // The writer page (/fixture-writer): public fields only, as the real
    // query returns them.
    case 'users:getUserByUsername':
      return {
        value:
          args.username === writerHandle
            ? {
                _id: FIXTURE_AUTHOR.id,
                _creationTime: BASE_TIME,
                name: FIXTURE_AUTHOR.name,
                username: FIXTURE_WRITER,
                bio: 'Writes short stories about streets and the people on them.',
                avatar: undefined,
                articleCount: ARTICLES.length,
                highlightCount: 0,
                nftsCreated: 0,
                nftsOwned: 0,
                createdAt: BASE_TIME,
              }
            : null,
      }
    // The Quilltip Library is open here, and none of its texts is hidden.
    case 'articleCredits:libraryTexts':
      return { value: LIBRARY_TEXTS.map(pathOf) }
    case 'today:opening':
      return {
        value: todayOpening(Number(args.at) || BASE_TIME, args.exclude),
      }
    case 'search:find': {
      // The search page's read: the fixture writer when every word of the
      // query is in their name or handle, and fixture articles whose title
      // or text has every word.
      const words = String(args.q ?? '')
        .toLowerCase()
        .split(/\s+/)
        .filter(Boolean)
      if (words.length === 0)
        return {
          value: {
            writers: [],
            articles: [],
            library: null,
            incomplete: false,
          },
        }
      const has = (text: string) =>
        words.every((word) => text.toLowerCase().includes(word))
      return {
        value: {
          writers: has(`${FIXTURE_AUTHOR.name} ${FIXTURE_WRITER}`)
            ? [
                {
                  name: FIXTURE_AUTHOR.name,
                  username: FIXTURE_WRITER,
                  href: `/${FIXTURE_WRITER}`,
                },
              ]
            : [],
          articles: publishedRows()
            .filter((a) => has(`${a.title} ${a.searchContent}`))
            .slice(0, 20)
            .map((article) => ({
              articleId: article._id,
              title: article.title,
              href: `/${FIXTURE_WRITER}/${article.slug}`,
              first: firstSentence(openingOf(article.content)!.paragraphs[0]!),
              writer: { name: FIXTURE_AUTHOR.name, username: FIXTURE_WRITER },
              readMinutes: article.readTime,
            })),
          library: [],
          incomplete: false,
        },
      }
    }
    case 'articles:listArticles': {
      const articles = publishedRows()
      return {
        value: {
          articles,
          browseMeta: {},
          limit: 9,
          page: 1,
          total: articles.length,
          totalPages: 1,
        },
      }
    }
    case 'articles:getReadNextArticles':
      return { value: readNextFixture(args) }
    case 'writerPage:page':
      return { value: writerPageFixture(args) }
    // No line of the fixture articles has a public count.
    case 'passages:byWriter':
      return { value: [] }
    default:
      return undefined
  }
}

// --- The writer package's answers (writer page) ------------------------
// `writerPage.page` for /fixture-writer: the writer's public fields and the
// published fixture articles, newest first, in the query's shape.
const writerNameSamples: Record<string, string> = {
  'fixture-writer-long':
    'Alexandria Montgomery Fitzwilliam de la Cruz Montgomery Hall',
  'fixture-writer-hindi': 'अनुपमा श्रीवास्तव',
  'fixture-writer-arabic': 'ليلى أحمد منصور',
  'fixture-writer-with-long-handle': 'Fixture Writer',
  'fixture-writer-links': 'Nora Vale',
}

/** The links of /fixture-writer-links, as stored. The last one could never be
 * saved: the page must not draw it. */
export const FIXTURE_LINKS = [
  'https://nora.example/',
  'https://social.example/@noravale',
  'https://a-long-name-for-a-small-magazine-of-short-stories.example/writers/nora-vale?from=quilltip&page=all#about',
  'javascript:alert(1)',
]

function writerNameSample(handle: unknown) {
  return typeof handle === 'string' && Object.hasOwn(writerNameSamples, handle)
    ? writerNameSamples[handle]
    : undefined
}

function writerPageFixture(args: QueryArgs) {
  const handle = String(args.username)
  const sample = writerNameSample(handle)
  if (args.username !== writerHandle && !sample) return null
  const limit = Math.max(1, Math.min(100, Number(args.limit) || 10))
  const rows = [...publishedRows()].sort(
    (a, b) => (b.publishedAt ?? 0) - (a.publishedAt ?? 0)
  )
  return {
    writer: {
      userId: FIXTURE_AUTHOR.id,
      username: sample ? handle : FIXTURE_WRITER,
      name: sample ?? FIXTURE_AUTHOR.name,
      bio: 'Writes short stories about streets and the people on them.',
      avatar: null,
      avatarSmall: null,
      // As its user read: no verified address.
      payTo: null,
      ...(handle === 'fixture-writer-links' ? { links: FIXTURE_LINKS } : {}),
    },
    articles: rows.slice(0, limit).map((article) => {
      // As the query: the opening, else the fallback, else no sentence.
      const lead = (
        openingOf(article.content) ?? fallbackOpeningOf(article.content)
      )?.paragraphs[0]
      return {
        articleId: article._id,
        slug: article.slug,
        title: article.title,
        href: `/${FIXTURE_WRITER}/${article.slug}`,
        first: lead ? firstSentence(lead) : '',
        readMinutes: article.readTime,
        publishedAt: article.publishedAt ?? 0,
        updatedAt: article.updatedAt,
        ...(article.contentVersion !== undefined
          ? { contentVersion: article.contentVersion }
          : {}),
      }
    }),
    more: rows.length > limit,
  }
}

// --- The read package's answers (article view) -------------------------
// Read next for the fixture article: the other fixture articles, in the
// shape of `articles.getReadNextArticles`, so the article's server HTML
// (and the no-script check) carries its Read more links.
function readNextFixture(args: QueryArgs) {
  return publishedRows()
    .filter((article) => article._id !== args.articleId)
    .slice(0, args.articleId === undefined ? 3 : 2)
    .map((article) => ({
      id: article._id,
      title: article.title,
      slug: article.slug,
      username: writerHandle,
      opening: firstSentence(
        openingOf(article.content)?.paragraphs[0] ?? article.excerpt
      ),
    }))
}

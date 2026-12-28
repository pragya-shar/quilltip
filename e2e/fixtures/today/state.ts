import {
  minutesLeft,
  openingOf,
  readAnchor,
  shorterOpeningsOf,
} from '../../../convex/lib/todayOpening'
import type { FunctionArgs, FunctionReturnType } from 'convex/server'
import type { api } from '../../../convex/_generated/api'
import type { Id } from '../../../convex/_generated/dataModel'
import { answerFixtureQuery } from '../../../scripts/perf/convex-fixture'
import type { TodayData, TodayResult } from '../../../components/today/types'

/**
 * What one fixture page shows, from its query string:
 * - `data`: ready (default), empty, unreachable, long (an unbreakable
 *   word everywhere), worst (the worst realistic text: a web address, a
 *   200-character title, right-to-left, marks, markup, emoji, one letter),
 *   sentence (an opening whose first sentence runs past 60 words), one (an
 *   article of three short lines, and no other).
 * - `library`: open (default), closed, or unsaid (an older backend, which
 *   does not say).
 * - `auth`: signed-out (default), signed-in, loading (never answers).
 * - `draft`: none (default) or some: the signed-in person's latest draft.
 * - `latest`: none (default), some, long (a long name and title) or error:
 *   the followed writers' newest article, and an earlier one by another
 *   writer. An article in the query's `exclude` is never the answer.
 * - `tips`: none (default), one, many (three), long (a long title),
 *   unpublished (its article has no link now) or error: the writer's tips
 *   not thanked. The newest is at `TIPS_AT`. Balance lists them.
 * - `thanks`: none (default), one, long (a long name and title), unnamed (a
 *   server from before it said which receipt), or error: the newest writer's
 *   thanks for the reader's tips whose article is public now, said at
 *   `THANKS_AT`, for the first tip of `thanked`.
 * - `sent`, `thanked`, `ask`: the tips the reader sent, in Balance
 *   (../sentTips).
 * - `slow`: the name of one row's query that answers 5 s late (`latest`,
 *   `draft`, `tips` or `thanks`). `todayLive(row, value)`: that row's answer changes
 *   now, on every open page.
 * - `delay`: ms before auth answers, like a slow backend (300).
 * - `title`: long, a title of three lines at 390 and 360 (four at 320).
 * - `leave`: ids of opened articles that Today leads nobody to
 *   (`notOffered`), with commas between them.
 * - `arrive`: load (default) or client: Today is drawn only after the page
 *   hydrated, as an arrival from inside the app is, so its inline script
 *   never runs; `stale` first leaves that level on <html>, as an earlier
 *   visit could.
 */
export type FixtureState = {
  data:
    | 'ready'
    | 'empty'
    | 'unreachable'
    | 'long'
    | 'worst'
    | 'sentence'
    | 'one'
  library: 'open' | 'closed' | 'unsaid'
  auth: 'signed-out' | 'signed-in' | 'loading'
  delay: number
  title: 'long' | null
  leave: string[]
  arrive: 'load' | 'client'
  stale: string | null
}

export const FIXTURE_NOW = Date.UTC(2026, 10, 28, 7)

export function stateFrom(search: string): FixtureState {
  const params = new URLSearchParams(search)
  const data = params.get('data')
  const auth = params.get('auth')
  const library = params.get('library')
  return {
    data:
      data === 'empty' ||
      data === 'unreachable' ||
      data === 'long' ||
      data === 'worst' ||
      data === 'sentence' ||
      data === 'one'
        ? data
        : 'ready',
    library: library === 'closed' || library === 'unsaid' ? library : 'open',
    auth: auth === 'signed-in' || auth === 'loading' ? auth : 'signed-out',
    delay: Number(params.get('delay') ?? 300) || 0,
    title: params.get('title') === 'long' ? 'long' : null,
    leave: params.get('leave')?.split(',') ?? [],
    arrive: params.get('arrive') === 'client' ? 'client' : 'load',
    stale: /^[1-3]$/.test(params.get('stale') ?? '')
      ? params.get('stale')
      : null,
  }
}

export type RowAnswer =
  | { status: 'pending' }
  | { status: 'success'; data: unknown }
  | { status: 'error'; error: Error }

type Draft = FunctionReturnType<typeof api.today.latestDraft>
type Latest = FunctionReturnType<typeof api.today.followedNew>
type Pending = FunctionReturnType<typeof api.thanks.pending>
type Received = FunctionReturnType<typeof api.thanks.received>

const DRAFT: NonNullable<Draft> = {
  id: 'draftfixture0001' as Id<'articles'>,
  title: 'The year I stopped buying books',
  words: 812,
}
/** When the newest tip of the fixture's writer came. */
export const TIPS_AT = FIXTURE_NOW
/** When a writer thanked the fixture's reader. */
export const THANKS_AT = FIXTURE_NOW - 60 * 60 * 1000
/** The sentence a reader tipped, for `?tips=line`. */
export const TIPPED_LINE = 'The rye keeps the shape of the wind for an hour.'
const LATEST: NonNullable<Latest> = {
  articleId: 'latestfixture0001' as Id<'articles'>,
  title: 'What the river kept',
  href: '/tomas_rivera/what-the-river-kept',
  publishedAt: FIXTURE_NOW,
  newest: true,
  writer: { name: 'Tomás Rivera', username: 'tomas_rivera' },
}
const EARLIER: NonNullable<Latest> = {
  articleId: 'earlierfixture001' as Id<'articles'>,
  title: 'Notes on a lighthouse',
  href: '/noor/notes-on-a-lighthouse',
  publishedAt: FIXTURE_NOW - 24 * 60 * 60 * 1000,
  newest: true,
  writer: { name: 'Noor Haddad', username: 'noor' },
}

/** What a signed-in row's query answers, and how late. */
export function answerRow(
  name: string,
  args: unknown,
  search: string
): { after: number; answer: RowAnswer } {
  const params = new URLSearchParams(search)
  const row = {
    'today:latestDraft': 'draft',
    'today:followedNew': 'latest',
    'thanks:pending': 'tips',
    'thanks:received': 'thanks',
  }[name]
  if (!row) return { after: 0, answer: { status: 'pending' } }
  const value = params.get(row)
  const after = params.get('slow') === row ? 5000 : 0
  if (value === 'error')
    return {
      after,
      answer: { status: 'error', error: new Error(`[fixture] ${name}`) },
    }
  const success = (data: Draft | Latest | Pending | Received) => ({
    after,
    answer: { status: 'success' as const, data },
  })
  if (row === 'draft') return success(value === 'some' ? DRAFT : null)
  if (row === 'tips')
    return success(
      !value || value === 'none'
        ? null
        : {
            count: value === 'many' ? 3 : 1,
            newestAt: TIPS_AT,
            article: {
              title: value === 'long' ? WORST.longTitle : 'A field of rye',
              href: value === 'unpublished' ? null : '/reader/a-field-of-rye',
            },
            // The words the newest tip was for; none: the whole article.
            passage: value === 'line' ? TIPPED_LINE : null,
          }
    )
  if (row === 'thanks')
    return success(
      !value || value === 'none'
        ? null
        : {
            newestAt: THANKS_AT,
            ...(value === 'unnamed'
              ? // As an earlier server answers: the page must do without it.
                ({} as { receiptId: Id<'tabReceipts'> })
              : {
                  receiptId:
                    `sent-${params.get('thanked')?.split(',')[0] ?? 1}` as Id<'tabReceipts'>,
                }),
            writerName:
              value === 'long'
                ? 'Wilhelmina-Alexandra Okonkwo'
                : 'Tomás Rivera',
            article: {
              title: value === 'long' ? WORST.longTitle : 'A field of rye',
              href: '/tomas_rivera/a-field-of-rye',
            },
          }
    )
  const { exclude } = args as FunctionArgs<typeof api.today.followedNew>
  if (!value || value === 'none') return success(null)
  const newest = [LATEST, EARLIER].find(
    ({ articleId }) => !exclude?.includes(articleId)
  )
  return success(
    value === 'long' && newest
      ? {
          ...newest,
          title: WORST.longTitle,
          writer: { ...newest.writer, name: 'Wilhelmina-Alexandra Okonkwo' },
        }
      : (newest ?? null)
  )
}

const LONG_WORD = 'Unbreakablewordwithoutanyspacesthatkeepsgoingandgoing'

function longResult(base: TodayResult): TodayResult {
  const opening = base.opening!
  return {
    ...base,
    opening: {
      ...opening,
      title: `${LONG_WORD} and a title long enough to wrap over four or five lines on a phone`,
      author: {
        name: `Writer ${LONG_WORD}`,
        username: 'writer_with_a_long_handle',
      },
      paragraphs: [
        `${LONG_WORD} ${opening.paragraphs[0]}`,
        ...opening.paragraphs.slice(1),
      ],
    },
    more: base.more.map((item) => ({
      ...item,
      title: `${LONG_WORD} ${item.title}`,
      first: `${LONG_WORD} ${item.first}`,
      author: { ...item.author, name: `Ama ${LONG_WORD}` },
    })),
  }
}

/** The worst realistic text a writer can store (title limit: 200). */
export const WORST = {
  address:
    'https://web.archive.org/web/20190301000000/northwind-industries-holdings.example.com/press/2019/annual-report-final-v12.pdf',
  longTitle:
    'Notes from three winters in Szczebrzeszyn: what Aleksandra Wiśniewska-Kowalczyk’s family archive taught me about letters, rivers, the 1997 flood, and the people who kept writing to each other anyway'.slice(
      0,
      200
    ),
  rtlTitle: 'ملاحظات عن المد والجزر في الخليج',
  rtlParagraph: 'كتبت هذه الملاحظات في الصيف.',
  marksTitle: 'Những ngày ở Huế: nắng, mưa và bánh bèo',
  markupTitle: '<b>Bold</b> &amp; **not bold**',
  emojiTitle: '🌊🌊 Tides, a list',
  shortTitle: 'Q',
}

function worstResult(base: TodayResult): TodayResult {
  const opening = base.opening!
  const titles = [
    WORST.rtlTitle,
    WORST.address,
    WORST.longTitle,
    WORST.marksTitle,
    WORST.markupTitle,
    WORST.emojiTitle,
    WORST.shortTitle,
  ]
  const firsts = [
    WORST.rtlParagraph,
    `See ${WORST.address} for the whole report.`,
  ]
  return {
    ...base,
    opening: {
      ...opening,
      title: WORST.longTitle,
      author: {
        name: 'Aleksandra Wiśniewska-Kowalczyk',
        username: 'aleksandra_wisniewska_kowalczyk',
      },
      // An Arabic first paragraph: the lead-in's first line is the hard case.
      paragraphs: [
        WORST.rtlParagraph,
        `The report is at ${WORST.address} and nowhere else.`,
        ...opening.paragraphs.slice(1),
      ],
      peek: WORST.address,
    },
    more: base.more.map((item, index) => ({
      ...item,
      title: titles[index % titles.length]!,
      first: firsts[index % firsts.length]!,
      author: {
        ...item.author,
        name: index % 2 ? 'ف' : 'Aleksandra Wiśniewska-Kowalczyk',
      },
    })),
  }
}

/** Adapted from Benjamin Franklin, "The Way to Wealth" (1758), with its
 * first two sentences joined, so the opening sentence runs past 60 words. */
const LONG_SENTENCE = [
  'Courteous Reader, I have heard that nothing gives an author so great pleasure as to find his works respectfully quoted by other learned authors, and this pleasure I have seldom enjoyed; for though I have been, if I may say it without vanity, an eminent author of almanacks annually now a full quarter of a century, my brother authors in the same way, for what reason I know not, have ever been very sparing in their applauses, and no other author has taken the least notice of me.',
  'So that did not my writings produce me some solid pudding, the great deficiency of praise would have quite discouraged me. I concluded at length, that the people were the best judges of my merit; for they buy my works; and besides, in my rambles, where I am not personally known, I have frequently heard one or other of my adages repeated, with, as Poor Richard says, at the end of it.',
  'This gave me some satisfaction, as it showed not only that my instructions were regarded, but discovered likewise some respect for my authority; and I own, that to encourage the practice of remembering and repeating those wise sentences, I have sometimes quoted myself with great gravity.',
  'Judge then how much I must have been gratified by an incident I am going to relate to you. I stopped my horse lately where a great number of people were collected at a vendue of merchant goods. The hour of sale not being come, they were conversing on the badness of the times.',
]

/** Today's opening on the long-sentence article, as the backend builds it. */
function sentenceResult(result: TodayResult): TodayResult {
  const content = {
    type: 'doc',
    content: LONG_SENTENCE.map((text) => ({
      type: 'paragraph',
      content: [{ type: 'text', text }],
    })),
  }
  const text = openingOf(content)!
  const href = result.opening!.href
  return {
    ...result,
    opening: {
      ...result.opening!,
      title: 'The Way to Wealth',
      paragraphs: text.paragraphs,
      continues: text.continues,
      readMoreHref: `${href}#${readAnchor(text.nextParagraph)}`,
      minutesLeft: minutesLeft(text.totalWords - text.shownWords),
      peek: text.peek,
      shorter: shorterOpeningsOf(content, text).map((cut) => ({
        words: cut.words,
        ellipsis: cut.ellipsis,
        readMoreHref: `${href}#${readAnchor(cut.nextParagraph)}`,
        minutesLeft: minutesLeft(text.totalWords - cut.words),
        peek: cut.peek,
      })),
    },
  }
}

/** The one article there is: three short lines, shown whole. */
const oneResult = (result: TodayResult): TodayResult => ({
  ...result,
  opening: {
    ...result.opening!,
    title: 'Hello',
    paragraphs: ['What is this? Is it any good?', 'I think so.', 'Ama'],
    continues: false,
    minutesLeft: 0,
    peek: '',
    shorter: [],
  },
  more: [],
})

/** Three lines at 390 and 360 in the display face, four at 320. */
export const LONG_TITLE =
  'The lamp on Orchard Street and the evening it went dark'

export function todayData(state: FixtureState): TodayData {
  if (state.data === 'unreachable') return { status: 'unreachable' }
  const answer = answerFixtureQuery('today:opening', { at: FIXTURE_NOW })!
    .value as TodayResult
  const ready = {
    ...answer,
    ...(state.leave.length > 0 ? { notOffered: state.leave } : {}),
    library: state.library === 'open',
  }
  if (state.library === 'unsaid') Reflect.deleteProperty(ready, 'library')
  const result =
    state.data === 'empty'
      ? { ...ready, opening: null, more: [] }
      : state.data === 'long'
        ? longResult(ready)
        : state.data === 'worst'
          ? worstResult(ready)
          : state.data === 'sentence'
            ? sentenceResult(ready)
            : state.data === 'one'
              ? oneResult(ready)
              : ready
  // A long title goes on whatever opening the text gives.
  if (state.title === 'long' && result.opening)
    return {
      status: 'ready',
      result: { ...result, opening: { ...result.opening, title: LONG_TITLE } },
    }
  return { status: 'ready', result }
}

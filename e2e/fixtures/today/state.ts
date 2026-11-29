import { answerFixtureQuery } from '../../../scripts/perf/convex-fixture'
import type { TodayData, TodayResult } from '../../../components/today/types'
import type { DraftSummary } from '../../../components/today/rowsSource'

/**
 * What one fixture page shows, from its query string:
 * - `data`: ready (default), empty, unreachable, long (an unbreakable
 *   word everywhere), worst (the worst realistic text: a web address, a
 *   200-character title, right-to-left, marks, markup, emoji, one letter).
 * - `auth`: signed-out (default), signed-in, loading (never answers).
 * - `draft`: none (default) or some: the signed-in person's latest draft.
 * - `delay`: ms before auth and drafts answer, like a slow backend (300).
 * - `title`: long, a title of three lines at 390 and 360 (four at 320).
 * - `arrive`: load (default) or client: Today is drawn only after the page
 *   hydrated, as an arrival from inside the app is, so its inline script
 *   never runs; `stale` first leaves that level on <html>, as an earlier
 *   visit could.
 */
export type FixtureState = {
  data: 'ready' | 'empty' | 'unreachable' | 'long' | 'worst'
  auth: 'signed-out' | 'signed-in' | 'loading'
  draft: DraftSummary | null
  delay: number
  title: 'long' | null
  arrive: 'load' | 'client'
  stale: string | null
}

export const FIXTURE_NOW = Date.UTC(2026, 10, 28, 7)

export function stateFrom(search: string): FixtureState {
  const params = new URLSearchParams(search)
  const data = params.get('data')
  const auth = params.get('auth')
  return {
    data:
      data === 'empty' ||
      data === 'unreachable' ||
      data === 'long' ||
      data === 'worst'
        ? data
        : 'ready',
    auth: auth === 'signed-in' || auth === 'loading' ? auth : 'signed-out',
    draft:
      params.get('draft') === 'some'
        ? {
            id: 'draftfixture0001',
            title: 'The year I stopped buying books',
            words: 812,
          }
        : null,
    delay: Number(params.get('delay') ?? 300) || 0,
    title: params.get('title') === 'long' ? 'long' : null,
    arrive: params.get('arrive') === 'client' ? 'client' : 'load',
    stale: /^[1-3]$/.test(params.get('stale') ?? '')
      ? params.get('stale')
      : null,
  }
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

/** Three lines at 390 and 360 in the display face, four at 320. */
export const LONG_TITLE =
  'The lamp on Orchard Street and the evening it went dark'

export function todayData(state: FixtureState): TodayData {
  if (state.data === 'unreachable') return { status: 'unreachable' }
  const result = answerFixtureQuery('today:opening', { at: FIXTURE_NOW })!
    .value as TodayResult
  if (state.title === 'long' && result.opening)
    return {
      status: 'ready',
      result: {
        ...result,
        opening: { ...result.opening, title: LONG_TITLE },
      },
    }
  if (state.data === 'empty')
    return { status: 'ready', result: { ...result, opening: null, more: [] } }
  if (state.data === 'long')
    return { status: 'ready', result: longResult(result) }
  if (state.data === 'worst')
    return { status: 'ready', result: worstResult(result) }
  return { status: 'ready', result }
}

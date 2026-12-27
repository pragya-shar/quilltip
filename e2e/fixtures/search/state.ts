import type {
  SearchArticle as SearchResult,
  SearchData,
  SearchFound,
  SearchWriter,
} from '../../../components/search/types'
import { normalizeQuery } from '../../../components/search/query'

/** The fixture's articles: a query matches a word in the title or first sentence. */
const ARTICLES: SearchResult[] = [
  {
    articleId: 'searchfixture0001' as SearchResult['articleId'],
    title: 'The last keeper of the Ras al-Hadd light',
    href: '/noor/ras-al-hadd',
    first:
      'Salim climbs the ninety-one steps twice a night, though the lamp has run itself since 2009.',
    writer: { name: 'Noor Haddad', username: 'noor' },
    readMinutes: 9,
  },
  {
    articleId: 'searchfixture0002' as SearchResult['articleId'],
    title: 'The Lamp on Orchard Street',
    href: '/fixture-writer/the-lamp-on-orchard-street',
    first:
      'The lamp on Orchard Street came on every evening at a quarter past six.',
    writer: { name: 'Fixture Writer', username: 'fixture-writer' },
    readMinutes: 4,
  },
  // Worst-case text, found by "worst": right to left, a 200-character
  // title, a web address with no spaces.
  {
    articleId: 'searchfixture0003' as SearchResult['articleId'],
    title: 'ملاحظات عن المد والجزر في الخليج worst',
    href: '/rana/tides',
    first: 'كتبت هذه الملاحظات في الصيف. worst',
    writer: { name: 'رنا', username: 'rana' },
    readMinutes: 3,
  },
  {
    articleId: 'searchfixture0004' as SearchResult['articleId'],
    title:
      'Notes from three winters in Szczebrzeszyn: what Aleksandra Wiśniewska-Kowalczyk’s family archive taught me about letters, rivers, the 1997 flood, and the worst people who kept writing'.slice(
        0,
        200
      ),
    href: '/aleksandra/winters',
    first:
      'The worst report is at https://web.archive.org/web/20190301000000/northwind-industries-holdings.example.com/press/2019/annual-report-final-v12.pdf and nowhere else.',
    writer: { name: 'Aleksandra Wiśniewska-Kowalczyk', username: 'aleksandra' },
    readMinutes: 12,
  },
]

const writer = (name: string, username: string): SearchWriter => ({
  name,
  username,
  href: `/${username}`,
})

/** The fixture's writers: a query matches a word in the name or handle. */
const WRITERS: SearchWriter[] = [
  writer('Noor Haddad', 'noor'),
  writer('Noah Brooks', 'nbrooks'),
  writer('Fixture Writer', 'fixture-writer'),
  writer('رنا', 'rana'),
  writer('Aleksandra Wiśniewska-Kowalczyk', 'aleksandra'),
  writer('李', 'li'),
]

/** The Quilltip Library's texts, as the search read gives them. */
const LIBRARY = [
  { title: 'Youth', author: 'Joseph Conrad', href: '/julian/youth' },
  {
    title: 'On Running After One’s Hat',
    author: 'G. K. Chesterton',
    href: '/dalia_mahlangu/on-running-after-ones-hat',
  },
]

/** What a normalized query finds: every word must appear. While the index
 * is `building`, writers are found by the start of their handle only and
 * the answer says so. */
export function findFixture(q: string, building = false): SearchFound {
  const words = q.toLowerCase().split(' ').filter(Boolean)
  const has = (text: string) =>
    words.every((w) => text.toLowerCase().includes(w))
  return {
    writers: WRITERS.filter((w) =>
      building
        ? w.username.startsWith(words[0] ?? '')
        : has(`${w.name} ${w.username}`)
    ).slice(0, 3),
    articles: ARTICLES.filter((a) => has(`${a.title} ${a.first}`)),
    incomplete: building,
    library: LIBRARY.filter((text) => has(`${text.title} ${text.author}`)),
  }
}

/**
 * One fixture page from its query string: `q` (normalized as the page does)
 * and `backend`: up (default) or down (the read fails); `index=building`:
 * the backend's reading index is not complete yet.
 */
export function searchData(search: string): SearchData {
  const params = new URLSearchParams(search)
  // `drawn=empty`: the page drawn for an entry before its query was typed,
  // as the app router restores it on Back while the address keeps `?q=`.
  if (params.get('drawn') === 'empty') return { status: 'empty' }
  const q = normalizeQuery(params.get('q') ?? '')
  if (!q) return { status: 'empty' }
  if (params.get('backend') === 'down') return { status: 'unreachable', q }
  return {
    status: 'ready',
    q,
    found: findFixture(q, params.get('index') === 'building'),
  }
}

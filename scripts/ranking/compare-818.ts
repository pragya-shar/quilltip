/**
 * The old and new browse orders side by side (#818), from table files, for
 * the record before release. Read-only: it reads the files given and prints;
 * it writes nothing and calls no backend.
 *
 *   bun scripts/ranking/compare-818.ts \
 *     --articles articles.jsonl --tips tips.jsonl \
 *     --highlight-tips highlightTips.jsonl --users users.jsonl
 *
 * Each file holds one table as JSON lines (the Convex CLI's table read in
 * jsonl form). The files hold personal data: the script prints only ranks,
 * the article slug, the stored count, the counted count, the rows read and
 * a reason. It ranks the default listing (no filter) in each tip view, for
 * four rule variants: base, T (test accounts left out), P (passage tips
 * counted) and T+P (as shipped).
 */
import fs from 'fs'

import {
  sortArticlesForBrowse,
  type BrowseRanking,
  type BrowseSort,
  type BrowseView,
} from '../../convex/lib/articleBrowseSort'
import { isArticleListingReady } from '../../convex/lib/articleListingReady'
import {
  RANKING_ROWS_PER_ARTICLE,
  rankingWindow,
  type RankingKey,
  type RankingRules,
  type RankingTally,
} from '../../convex/lib/browseRanking'
import {
  tallyArticleTips,
  type RankingTipRow,
} from '../../convex/lib/browseRankingTally'
import { countsAsPaid } from '../../convex/lib/tipReads'
import { legacySortArticlesForBrowse } from './legacyBrowseSort'

type ArticleRow = {
  _id: string
  _creationTime: number
  slug: string
  title: string
  excerpt?: string
  content?: unknown
  authorUsername?: string
  authorId: string
  published?: boolean
  publishedAt?: number
  createdAt?: number
  tipCount?: number
  highlightCount?: number
}

type TipFileRow = RankingTipRow & {
  _id: string
  _creationTime: number
  articleId: string
}

export type CompareFiles = {
  articles: string
  tips: string
  highlightTips: string
  users: string
}

const FLAGS: Record<string, keyof CompareFiles> = {
  '--articles': 'articles',
  '--tips': 'tips',
  '--highlight-tips': 'highlightTips',
  '--users': 'users',
}

export function parseCompareArgs(argv: readonly string[]): CompareFiles {
  const files: Partial<CompareFiles> = {}
  for (let i = 0; i < argv.length; i += 2) {
    const key = FLAGS[argv[i] ?? '']
    const value = argv[i + 1]
    if (!key || !value || files[key]) {
      throw new Error(
        'Usage: --articles <file> --tips <file> --highlight-tips <file> --users <file>'
      )
    }
    files[key] = value
  }
  for (const key of Object.values(FLAGS)) {
    if (!files[key]) throw new Error(`Missing the ${key} file.`)
  }
  return files as CompareFiles
}

/** JSON lines, each a document that has every field in `required`. */
function readTable<T>(file: string, required: readonly string[], name: string) {
  const rows: T[] = []
  for (const [i, line] of fs.readFileSync(file, 'utf8').split('\n').entries()) {
    if (!line.trim()) continue
    let row: Record<string, unknown>
    try {
      row = JSON.parse(line)
    } catch {
      throw new Error(`${name}: line ${i + 1} is not JSON.`)
    }
    for (const field of required) {
      if (!(field in row)) {
        throw new Error(`${name}: line ${i + 1} has no ${field}; wrong file?`)
      }
    }
    rows.push(row as T)
  }
  return rows
}

export const VARIANTS: Array<[string, RankingRules]> = [
  ['base', { excludeTestAccounts: false, includePassageTips: false }],
  ['T', { excludeTestAccounts: true, includePassageTips: false }],
  ['P', { excludeTestAccounts: false, includePassageTips: true }],
  ['T+P', { excludeTestAccounts: true, includePassageTips: true }],
]

const VIEWS: Array<[string, BrowseView, BrowseSort]> = [
  ['Featured', 'featured', 'newest'],
  ['Most tipped', 'latest', 'most_tipped'],
  ['Trending', 'trending', 'newest'],
]

/** The lines to print. Pure apart from reading the four files. */
export function compare818(files: CompareFiles): string[] {
  const articles = readTable<ArticleRow>(
    files.articles,
    ['_id', 'slug', 'authorId'],
    'articles'
  ).filter((a) => a.published === true && isArticleListingReady(a))
  const tipRows = readTable<TipFileRow>(
    files.tips,
    ['_id', 'articleId', 'tipperId', 'status'],
    'tips'
  )
  const passageRows = readTable<TipFileRow>(
    files.highlightTips,
    ['_id', 'articleId', 'tipperId', 'status'],
    'highlightTips'
  )
  // Users: only the ID and the flag are kept.
  const flagged = readTable<{ _id: string; isTestAccount?: boolean }>(
    files.users,
    ['_id', 'username'],
    'users'
  )
    .filter((u) => u.isTestAccount === true)
    .map((u) => u._id)

  const byArticle = (rows: TipFileRow[]) => {
    const map = new Map<string, TipFileRow[]>()
    // Newest first, as the server reads them (#923).
    for (const row of [...rows].sort(
      (a, b) => b._creationTime - a._creationTime
    )) {
      const list = map.get(row.articleId) ?? []
      list.push(row)
      map.set(row.articleId, list)
    }
    return map
  }
  const tipsOf = byArticle(tipRows)
  const passagesOf = byArticle(passageRows)
  const keyOf = (a: ArticleRow): RankingKey => ({
    id: a._id,
    publishedAt: a.publishedAt,
    // One tie key on every path: the creation time (#923).
    createdAt: a._creationTime,
  })
  const legacy = articles.map((a) => ({ ...a, id: a._id }))
  const take = RANKING_ROWS_PER_ARTICLE + 1

  const lines: string[] = [
    `Articles listed: ${articles.length}. Tip rows: ${tipRows.length} article, ${passageRows.length} passage. Test accounts: ${flagged.length}.`,
  ]
  for (const [variant, rules] of VARIANTS) {
    // Rule T holds at any number of flagged accounts (#923).
    const testIds = rules.excludeTestAccounts ? new Set(flagged) : null
    const tallies = new Map<string, RankingTally>()
    const detail = new Map<string, string>()
    for (const a of rankingWindow(articles, keyOf)) {
      const own = (tipsOf.get(a._id) ?? []).slice(0, take)
      const passages = rules.includePassageTips
        ? (passagesOf.get(a._id) ?? []).slice(0, take - own.length)
        : []
      const tally = tallyArticleTips({
        authorId: a.authorId,
        articleRows: own,
        passageRows: passages,
        testAccountIds: testIds,
        rules,
      })
      tallies.set(a._id, tally)
      detail.set(a._id, reasonFor(a, own, passages, tally, testIds))
    }
    const ranking: BrowseRanking<ArticleRow> = {
      keyOf,
      tallyOf: (a) => tallies.get(a._id),
      meta: {},
    }
    for (const [name, view, sort] of VIEWS) {
      const before = legacySortArticlesForBrowse(legacy, view, sort)
      const after = sortArticlesForBrowse(articles, view, sort, ranking)
      const oldRank = new Map(before.articles.map((a, i) => [a._id, i + 1]))
      const newRank = new Map(after.articles.map((a, i) => [a._id, i + 1]))
      lines.push(
        '',
        `== ${name}, ${variant}: ${before.articles.length} before, ${after.articles.length} after${after.meta.featuredFallback || after.meta.trendingFallback ? ' (fallback: newest first)' : ''}`,
        'new  old  slug | stored counted rows | reason'
      )
      const shown = [
        ...after.articles,
        ...before.articles.filter((a) => !newRank.has(a._id)),
      ]
      for (const a of shown) {
        const tally = tallies.get(a._id)
        lines.push(
          [
            String(newRank.get(a._id) ?? '-').padStart(3),
            String(oldRank.get(a._id) ?? '-').padStart(4),
            ` ${a.slug} |`,
            String(a.tipCount ?? 0).padStart(6),
            String(tally?.count ?? '-').padStart(7),
            String(tally?.rowsRead ?? '-').padStart(4),
            `| ${detail.get(a._id) ?? 'outside the window of the newest articles'}`,
          ].join(' ')
        )
      }
    }
  }
  return lines
}

function reasonFor(
  article: ArticleRow,
  own: TipFileRow[],
  passages: TipFileRow[],
  tally: RankingTally,
  testIds: ReadonlySet<string> | null
): string {
  const parts: string[] = []
  if (testIds?.has(article.authorId)) parts.push('written by a test account')
  const rows = [...own, ...passages].slice(0, RANKING_ROWS_PER_ARTICLE)
  const notPaid = rows.filter((r) => !countsAsPaid(r)).length
  const fromTest = rows.filter(
    (r) => countsAsPaid(r) && testIds?.has(r.tipperId)
  ).length
  const passageCounted = passages
    .slice(0, Math.max(0, RANKING_ROWS_PER_ARTICLE - own.length))
    .filter((r) => countsAsPaid(r) && !testIds?.has(r.tipperId)).length
  parts.push(`${tally.count} counted`)
  if (passageCounted > 0) parts.push(`${passageCounted} of them passage tips`)
  if (notPaid > 0) parts.push(`${notPaid} not counted by the paid rule`)
  if (fromTest > 0) parts.push(`${fromTest} from test accounts`)
  if (!tally.complete) parts.push('more rows than the bound: at least')
  if ((article.tipCount ?? 0) !== tally.count) {
    parts.push(`stored count ${article.tipCount ?? 0} not read`)
  }
  return parts.join('; ')
}

if (import.meta.main) {
  try {
    for (const line of compare818(parseCompareArgs(process.argv.slice(2)))) {
      console.log(line)
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  }
}

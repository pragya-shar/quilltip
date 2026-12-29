import type { Metadata } from 'next'
import { cache } from 'react'
import { notFound, redirect } from 'next/navigation'
import { WRITER_NOT_FOUND_TITLE } from '@/lib/seo/notFoundTitles'
import { api } from '@/convex/_generated/api'
import { loadWriter } from '@/components/writer/loadWriter'
import { WriterView } from '@/components/writer/WriterView'
import {
  shownFrom,
  toWriterArticle,
  toWriterLine,
  toWriterPage,
  type WriterArticle,
} from '@/components/writer/writerModel'
import { articleTippable, publicTipTerms } from '@/components/read/tipState'
import {
  getWriterPage,
  movedPublicPath,
  proxyAnsweredMissing,
} from '@/lib/seo/publicContent'
import { SAMPLE_ACCOUNT_NOTE } from '@/lib/library/credit'
import { publicQuery } from '@/lib/seo/publicQuery'
import { isReservedFirstSegment } from '@/lib/routing/publicContentPath'
import { reservedWordRedirect } from '@/lib/routing/reservedWordRedirect'
import {
  SITE_NAME,
  profilePath,
  toMetaDescription,
} from '@/lib/seo/siteMetadata'
import { ReadingUnavailable } from '@/system/components/ReadingUnavailable'
import { PushedHeader } from '@/shell/PushedHeader'
import { PushedScreen } from '@/shell/PushedScreen'
import { READ_LIMIT_MS, retryHrefFor } from '@/shell/public/boundedRead'

type WriterPageProps = {
  params: Promise<{ username: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

/** Public lines on the page. */
const LINES_SHOWN = 5
/** Newest articles checked for one whose tips are on: these first, and as
 * many again only when none of these takes a tip. */
const DOCK_CANDIDATES = 3
const DOCK_CHECKS = 2 * DOCK_CANDIDATES

/** The handle in the address, or null when it is not valid percent-coding. */
function decoded(username: string): string | null {
  try {
    return decodeURIComponent(username)
  } catch {
    return null
  }
}

const reads = (
  query: Record<string, string | string[] | undefined>,
  shown: number
) => ({
  page: (username: string) => getWriterPage(username, shown),
  moved: (username: string) => movedPublicPath(username, undefined, query),
})

/**
 * The route's one load, for the page and for its metadata: both say the
 * same thing about one request. A handle the page could not look up is
 * never titled as a writer who does not exist. `query` is the search
 * parameters as JSON (a cache key must compare equal).
 */
const writerLoad = cache((handle: string, shown: number, query: string) =>
  loadWriter(
    handle,
    reads(
      JSON.parse(query) as Record<string, string | string[] | undefined>,
      shown
    )
  )
)

export async function generateMetadata({
  params,
  searchParams,
}: WriterPageProps): Promise<Metadata> {
  const { username } = await params
  const handle = decoded(username)
  // A reserved word is not a writer: it goes home (see the page).
  const home = handle && reservedWordRedirect(handle)
  if (home) redirect(home)
  // The same title as this route's not-found (its static metadata is the
  // one the first response carries): one name for every miss here. A
  // framework or route-handler path (`api`) is never a writer.
  if (!handle || isReservedFirstSegment(handle))
    return {
      title: { absolute: WRITER_NOT_FOUND_TITLE },
      robots: { index: false },
    }
  // The proxy found no writer by this handle.
  if (await proxyAnsweredMissing())
    return {
      title: { absolute: WRITER_NOT_FOUND_TITLE },
      robots: { index: false },
    }
  const query = await searchParams
  const load = await writerLoad(
    handle,
    shownFrom(query.shown),
    JSON.stringify(query)
  )
  // Not reached in time, the page read or the moved-handle lookup: the
  // page shows its readable fallback, and the title says the same.
  if (load.kind === 'unreachable')
    return { title: 'Writer unavailable', robots: { index: false } }
  // An unknown handle: the writer's not-found title, never indexed. (A
  // moved handle redirects from the page.)
  if (load.kind !== 'found')
    return {
      title: { absolute: WRITER_NOT_FOUND_TITLE },
      robots: { index: false },
    }
  const writer = toWriterPage(load.page.writer)
  const description = toMetaDescription(
    writer.sample
      ? SAMPLE_ACCOUNT_NOTE
      : (writer.bio ?? `Articles by ${writer.name} on ${SITE_NAME}.`)
  )
  const url = profilePath(writer.username)
  const images = writer.avatar ? [{ url: writer.avatar }] : undefined
  return {
    title: writer.name,
    // Images on this page send no referrer, as on the article.
    referrer: 'no-referrer',
    description,
    // A test account's page opens from its link only.
    ...(load.page.writer.unlisted ? { robots: { index: false } } : {}),
    alternates: { canonical: url },
    openGraph: {
      type: 'profile',
      siteName: SITE_NAME,
      title: writer.name,
      description,
      url,
      images,
      username: writer.username,
    },
    twitter: {
      card: 'summary',
      title: writer.name,
      description,
      images: images?.map((image) => image.url),
    },
  }
}

/**
 * The newest article whose tips are on, among the first few. `none` only
 * when every article given is known to take no tip; a late or failed read, or
 * one past the few that are asked for, is `unknown` (no dock, and no sentence
 * that says there is nothing to tip).
 */
async function newestTippable(
  articles: WriterArticle[],
  limitMs: number
): Promise<WriterArticle | 'none' | 'unknown'> {
  const endsAt = Date.now() + limitMs
  let off = 0
  for (let from = 0; from < DOCK_CHECKS; from += DOCK_CANDIDATES) {
    const candidates = articles.slice(from, from + DOCK_CANDIDATES)
    const left = endsAt - Date.now()
    if (!candidates.length || left <= 0) break
    const answers = await Promise.all(
      candidates.map((article) => articleTippable(article.id, left))
    )
    const found = candidates.find((_, index) => answers[index] === true)
    if (found) return found
    off += answers.filter((answer) => answer === false).length
  }
  return off === articles.length ? 'none' : 'unknown'
}

/**
 * A writer's page, rendered on the server and complete without scripts:
 * the writer, the lines readers tipped (2 or more people only) and their
 * articles, with plain links. Every read that gates the first byte shares
 * one limit: the page read, then the moved-handle lookup for an unknown
 * handle, or the lines, the dock's article and the tip terms together in
 * what is left. A late page read gives the unreachable state, never a 404.
 * The writer's own view, Edit profile and the dock are islands.
 */
export default async function WriterPage({
  params,
  searchParams,
}: WriterPageProps) {
  const { username } = await params
  const handle = decoded(username)
  if (!handle) notFound()
  // A reserved word with no page of its own: never "Writer not found".
  const home = reservedWordRedirect(handle)
  if (home) redirect(home)
  // A framework or route-handler path: no backend read.
  if (isReservedFirstSegment(handle)) notFound()
  if (await proxyAnsweredMissing()) notFound()
  const query = await searchParams
  const shown = shownFrom(query.shown)
  const startedAt = Date.now()
  const load = await writerLoad(handle, shown, JSON.stringify(query))
  // Temporary: writers can switch back to an earlier handle.
  if (load.kind === 'moved') redirect(load.to)
  if (load.kind === 'missing') notFound()
  if (load.kind === 'unreachable')
    return (
      <PushedScreen>
        <div className="qt-page" data-width="read">
          <PushedHeader fallbackHref="/" backLabel="Back to Today" />
          <ReadingUnavailable
            what="This writer’s page"
            retryHref={retryHrefFor(`/${encodeURIComponent(handle)}`, query)}
          />
        </div>
      </PushedScreen>
    )
  const writer = toWriterPage(load.page.writer)
  const articles = load.page.articles.map((row) => toWriterArticle(row))
  const left = Math.max(0, READ_LIMIT_MS - (Date.now() - startedAt))
  const [lines, tipArticle, tipTerms] = await Promise.all([
    left > 0
      ? publicQuery(left, api.passages.byWriter, {
          userId: writer.userId,
          limit: LINES_SHOWN,
        }).catch(() => [])
      : [],
    writer.sample ? 'unknown' : newestTippable(articles, left),
    publicTipTerms(left),
  ])
  return (
    <WriterView
      writer={writer}
      articles={articles}
      more={load.page.more}
      shown={shown}
      lines={lines.map(toWriterLine)}
      tipArticle={typeof tipArticle === 'string' ? null : tipArticle}
      // Said only when it is known for every published article: tips are
      // set up (the terms are read), and each article was read as off.
      nothingToTip={
        tipArticle === 'none' && Boolean(tipTerms) && !load.page.more
      }
      tipTerms={tipTerms}
    />
  )
}

export const dynamic = 'force-dynamic'
export const dynamicParams = true

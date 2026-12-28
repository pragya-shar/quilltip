import type { Metadata } from 'next'
import { headers } from 'next/headers'
import { notFound, permanentRedirect } from 'next/navigation'
import { ArticleView } from '@/components/read/ArticleView'
import { loadArticle } from '@/components/read/loadArticle'
import { toReadArticle } from '@/components/read/readModel'
import {
  libraryNextFor,
  readNextBudget,
  readNextFor,
} from '@/components/read/readNext'
import { PREVIEW_CARD_SIZE } from '@/components/read/shareCardSize'
import {
  articleTippable,
  articleWalletTippable,
  publicTipTerms,
} from '@/components/read/tipState'
import {
  articleParts,
  landingForBody,
  landingOf,
  shareDescription,
  shareCodeOfSegment,
  sharePath,
  type SharedLanding,
} from '@/lib/share/landing'
import { markSharedLine } from '@/lib/share/markSharedLine'
import { readShare } from '@/lib/share/readShare'
import { creditBy } from '@/lib/library/credit'
import { NONCE_HEADER } from '@/lib/security/contentSecurityPolicy'
import {
  getPublishedArticle,
  proxyAnsweredMissing,
} from '@/lib/seo/publicContent'
import {
  SITE_NAME,
  articlePath,
  toMetaDescription,
} from '@/lib/seo/siteMetadata'
import { readingPlainText } from '@/lib/tiptap/readingPlainText'
import { renderReadingHtml } from '@/lib/tiptap/renderReadingHtml'
import { READ_LIMIT_MS, retryHrefFor } from '@/shell/public/boundedRead'
import { PushedHeader } from '@/shell/PushedHeader'
import { PushedScreen } from '@/shell/PushedScreen'
import { ReadingUnavailable } from '@/system/components/ReadingUnavailable'

type SharePageProps = { params: Promise<{ code: string }> }

// A shared line has one address; its article is read from where the share
// points. A moved handle is not followed here: `resolve` gives the current
// address.
const reads = {
  article: getPublishedArticle,
  moved: async () => null,
  proxyMissing: proxyAnsweredMissing,
}

type Loaded =
  | { kind: 'missing' }
  | { kind: 'unreachable' }
  | {
      kind: 'found'
      landing: SharedLanding
      /** The text version `resolve` found the line in, if it says. */
      foundIn: number | undefined
      article: PublishedArticle
      startedAt: number
    }

type PublishedArticle = NonNullable<
  Awaited<ReturnType<typeof getPublishedArticle>>
>

/**
 * The share and its article, under one read limit for both (1.5 s, as the
 * article page): the share first, the article in what is left.
 */
async function load(code: string): Promise<Loaded> {
  const startedAt = Date.now()
  const share = await readShare(code)
  if (share.kind !== 'found') return share
  const landing = landingOf(code, share.resolved)
  const parts = articleParts(share.resolved.article.href)
  if (!landing || !parts) return { kind: 'missing' }
  const left = READ_LIMIT_MS - (Date.now() - startedAt)
  if (left <= 0) return { kind: 'unreachable' }
  const article = await loadArticle(parts.username, parts.slug, reads, left)
  // The article the address names must be the one the share points to.
  if (
    article.kind === 'found' &&
    String(article.article._id) === share.resolved.article.id
  )
    return {
      kind: 'found',
      landing,
      foundIn: share.resolved.article.contentVersion,
      article: article.article,
      startedAt,
    }
  if (article.kind === 'found') return { kind: 'missing' }
  return article.kind === 'unreachable'
    ? { kind: 'unreachable' }
    : { kind: 'missing' }
}

/** The article's unreachable state, with Try again on this address. */
function unreachable(code: string) {
  return (
    <PushedScreen>
      <div className="qt-page" data-width="read">
        <PushedHeader fallbackHref="/" backLabel="Back to Today" />
        <ReadingUnavailable
          what="This article"
          retryHref={retryHrefFor(sharePath(code), {})}
        />
      </div>
    </PushedScreen>
  )
}

/** The code as the backend reads it: another spelling of a code (upper
 * case, say) reads the same share. */
async function codeOf(params: SharePageProps['params']): Promise<string> {
  const { code } = await params
  return shareCodeOfSegment(code) ?? code
}

export async function generateMetadata({
  params,
}: SharePageProps): Promise<Metadata> {
  const code = await codeOf(params)
  const loaded = await load(code)
  if (loaded.kind !== 'found')
    return {
      title:
        loaded.kind === 'unreachable'
          ? 'Article unavailable'
          : 'Page not found',
      robots: { index: false },
      openGraph: { images: [] },
    }
  const article = loaded.article
  // Who wrote it, not who is paid.
  const authorName = article.credit
    ? creditBy(article.credit)
    : article.author.name || article.author.username
  const description = shareDescription(
    loaded.landing,
    toMetaDescription(
      article.excerpt?.trim() || readingPlainText(article.content)
    )
  )
  const url = sharePath(code)
  const images = [
    {
      url: `${url}/card`,
      ...PREVIEW_CARD_SIZE,
      alt: (loaded.landing.kind === 'line'
        ? loaded.landing.passage.text
        : article.title
      ).replace(/\p{Bidi_Control}/gu, ''),
    },
  ]
  return {
    title: article.title,
    referrer: 'no-referrer',
    description,
    ...(article.unlisted ? { robots: { index: false } } : {}),
    authors: [{ name: authorName }],
    // The article is the page; this address is one way into it.
    alternates: {
      canonical: articlePath(article.author.username, article.slug),
    },
    openGraph: {
      type: 'article',
      siteName: SITE_NAME,
      title: article.title,
      description,
      url,
      images,
      authors: [authorName],
    },
    twitter: {
      card: 'summary_large_image',
      title: article.title,
      description,
      images,
    },
  }
}

/**
 * A shared line: the article view, server-rendered, with the shared line
 * drawn as the chosen line in the HTML and placed at the reading line before
 * paint (the line engine adopts it when it loads), or, when the line
 * changed, the article at the top with one notice above the title. No banner, no card and no sharer's name. An
 * unknown code, a removed article and a cleared row are the same 404; a
 * read that runs out of time is the article's unreachable state.
 */
export default async function SharePage({ params }: SharePageProps) {
  const { code: segment } = await params
  const code = shareCodeOfSegment(segment) ?? segment
  // One address per shared line: another spelling goes to it.
  if (code !== segment) permanentRedirect(sharePath(code))
  const loaded = await load(code)
  if (loaded.kind === 'unreachable') return unreachable(code)
  if (loaded.kind === 'missing') notFound()
  const article = loaded.article

  const { html } = renderReadingHtml(article.content)
  if (html === undefined) return unreachable(code)
  const shared = landingForBody(
    loaded.landing,
    loaded.foundIn,
    article.contentVersion
  )
  // The line drawn in the server HTML, so it shows from the first paint and
  // is placed before it; the line engine adopts it when it loads.
  const marked =
    shared.kind === 'line' ? markSharedLine(html, shared.passage) : null
  const nonce = marked
    ? ((await headers()).get(NONCE_HEADER) ?? undefined)
    : undefined
  const left = readNextBudget(Date.now() - loaded.startedAt)
  const [readNext, libraryNext, tippable, tipTerms, walletTippable] =
    await Promise.all([
      readNextFor(article._id, left),
      libraryNextFor(article, left),
      articleTippable(article._id, left),
      publicTipTerms(left),
      articleWalletTippable(article._id, left),
    ])
  return (
    <ArticleView
      article={{ ...toReadArticle(article), tippable, walletTippable }}
      bodyHtml={marked ?? html}
      readNext={readNext}
      libraryNext={libraryNext}
      tipTerms={tipTerms}
      shared={shared}
      placeShared={marked ? { nonce } : undefined}
    />
  )
}

export const dynamic = 'force-dynamic'
export const dynamicParams = true

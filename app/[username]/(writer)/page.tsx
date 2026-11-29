import type { Metadata } from 'next'
import { notFound, redirect } from 'next/navigation'
import { ProfilePageClient } from '@/components/profile/ProfilePageClient'
import {
  getPublicProfile,
  getPublicProfileArticles,
  movedPublicPath,
  proxyAnsweredMissing,
} from '@/lib/seo/publicContent'
import {
  ReadingUnavailable,
  retryHrefFor,
} from '@/components/articles/ReadingUnavailable'
import { parseProfilePage } from '@/lib/profile/profileArticles'
import { parseProfileTab } from '@/lib/profile/profileTab'
import {
  SITE_NAME,
  profilePath,
  toMetaDescription,
} from '@/lib/seo/siteMetadata'
import { shownAvatar } from '@/lib/profile/shownAvatar'
import { WRITER_NOT_FOUND_TITLE } from '@/lib/seo/notFoundTitles'

interface ProfilePageProps {
  params: Promise<{
    username: string
  }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

const WRITER_NOT_FOUND_METADATA: Metadata = {
  title: WRITER_NOT_FOUND_TITLE,
  robots: { index: false },
}

export async function generateMetadata({
  params,
}: ProfilePageProps): Promise<Metadata> {
  const { username } = await params
  // An unknown writer gets the not-found screen's own title and noindex here
  // too, not the site defaults: when the page reads the profile itself (the
  // proxy does not check an address with a dot), this metadata can reach the
  // browser after the not-found page's, and its title would win (#793).
  if (await proxyAnsweredMissing()) return WRITER_NOT_FOUND_METADATA
  const profile = await getPublicProfile(username)
  if (profile === null) {
    // The same answers as the page below (one lookup per request): not found
    // only when the handle did not move. A moved handle redirects before any
    // HTML, and a failed lookup shows the "unavailable" screen: site defaults
    // for both, never a not-found title or noindex.
    const moved = await movedPublicPath(username, undefined, {})
    return moved === null ? WRITER_NOT_FOUND_METADATA : {}
  }
  // Backend unreachable: site defaults; the page shows its own notice.
  if (!profile) return {}

  const displayName = profile.name || profile.username
  const description = toMetaDescription(
    profile.bio?.trim() || `Articles by ${displayName} on ${SITE_NAME}.`
  )
  const url = profilePath(profile.username)
  // A photo from another host counts as none (#633).
  const avatar = shownAvatar(profile.avatar)
  const images = avatar ? [{ url: avatar }] : undefined

  return {
    title: `${displayName} · ${SITE_NAME}`,
    description,
    alternates: { canonical: url },
    openGraph: {
      type: 'profile',
      siteName: SITE_NAME,
      title: displayName,
      description,
      url,
      images,
      username: profile.username,
    },
    twitter: {
      card: 'summary',
      title: displayName,
      description,
      images: images?.map((image) => image.url),
    },
  }
}

export default async function ProfilePage({
  params,
  searchParams,
}: ProfilePageProps) {
  const { username } = await params
  const query = await searchParams
  // The proxy already answered "missing", moved handles included (#609).
  if (await proxyAnsweredMissing()) notFound()
  const page = parseProfilePage(query.page)
  const onArticlesTab = parseProfileTab(firstValue(query.tab)) === 'articles'
  // Render the writer and their first articles in the HTML. These reads are
  // anonymous, so they show only what any reader can see; the browser then
  // takes over with live queries. `undefined` (backend unreachable) falls back
  // to loading in the browser. Both reads start together, because the page
  // now waits for them before its first byte (#428): the handle lookup is
  // exact, so a found writer has this username, and the articles are dropped
  // when the writer is missing or moved.
  const [profile, articles] = await Promise.all([
    getPublicProfile(username),
    onArticlesTab ? getPublicProfileArticles(username, page) : undefined,
  ])
  if (profile === null) {
    const moved = await movedPublicPath(username, undefined, query)
    // Temporary: writers can switch back to an earlier handle.
    if (moved) redirect(moved)
    // A failed lookup (undefined) shows the readable fallback, never a 404.
    if (moved === null) notFound()
  }
  const initialArticles = profile ? articles : undefined
  // Out of time or unreachable: the writer (or the moved-handle lookup), or
  // their articles on this tab.
  // The fallbacks are rendered here, on the server, so they add nothing to
  // the client bundle (#609).
  const retryHref = retryHrefFor(`/${encodeURIComponent(username)}`, query)
  return (
    <ProfilePageClient
      username={username}
      initialProfile={profile ?? undefined}
      initialArticles={initialArticles}
      unavailable={
        !profile ? (
          <ReadingUnavailable
            what="writer"
            retryHref={retryHref}
            headingLevel={1}
          />
        ) : undefined
      }
      articlesUnavailable={
        onArticlesTab && initialArticles === undefined ? (
          <ReadingUnavailable what="articles" retryHref={retryHref} />
        ) : undefined
      }
    />
  )
}

function firstValue(value: string | string[] | undefined): string | null {
  return (Array.isArray(value) ? value[0] : value) ?? null
}

export const dynamic = 'force-dynamic'
export const dynamicParams = true

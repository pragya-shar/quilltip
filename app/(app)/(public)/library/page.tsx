import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { LibraryTexts } from '@/components/texts/LibraryTexts'
import { LIBRARY_NAME, LIBRARY_PATH } from '@/lib/library/credit'
import { PAGE_NOT_FOUND_TITLE } from '@/lib/seo/notFoundTitles'
import { getLibraryTexts } from '@/lib/seo/publicContent'
import { SITE_NAME } from '@/lib/seo/siteMetadata'
import { PushedHeader } from '@/shell/PushedHeader'
import { PushedScreen } from '@/shell/PushedScreen'
import { ReadingUnavailable } from '@/system/components/ReadingUnavailable'

const DESCRIPTION =
  'Texts in the public domain, chosen by Quilltip. Read them free, and share or keep a line.'

const OPEN: Metadata = {
  title: LIBRARY_NAME,
  description: DESCRIPTION,
  alternates: { canonical: LIBRARY_PATH },
  openGraph: {
    type: 'website',
    url: LIBRARY_PATH,
    siteName: SITE_NAME,
    title: LIBRARY_NAME,
    description: DESCRIPTION,
  },
  twitter: { card: 'summary', title: LIBRARY_NAME, description: DESCRIPTION },
}

export async function generateMetadata(): Promise<Metadata> {
  const texts = await getLibraryTexts()
  if (texts) return OPEN
  return {
    title:
      texts === undefined
        ? 'Page unavailable'
        : { absolute: PAGE_NOT_FOUND_TITLE },
    robots: { index: false },
  }
}

/**
 * The texts Quilltip put up itself, apart from what people write here. While
 * the Library is not open there is no such page, and when that could not be
 * read the page says only that it could not load: it names no text and
 * promises nothing about a tip.
 */
export default async function LibraryPage() {
  const texts = await getLibraryTexts()
  if (texts) return <LibraryTexts texts={texts} />
  if (texts === null) notFound()
  return (
    <PushedScreen>
      <div className="qt-page" data-width="read">
        <PushedHeader fallbackHref="/" backLabel="Back to Today" />
        <ReadingUnavailable what="This page" retryHref={LIBRARY_PATH} />
      </div>
    </PushedScreen>
  )
}

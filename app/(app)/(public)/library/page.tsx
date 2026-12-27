import type { Metadata } from 'next'
import { LibraryTexts } from '@/components/texts/LibraryTexts'
import { LIBRARY_NAME, LIBRARY_PATH } from '@/lib/library/credit'
import { SITE_NAME } from '@/lib/seo/siteMetadata'

const DESCRIPTION =
  'Texts in the public domain, chosen by Quilltip. Read them free, and share or keep a line.'

export const metadata: Metadata = {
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

/** The texts Quilltip put up itself, apart from what people write here. */
export default function LibraryPage() {
  return <LibraryTexts />
}

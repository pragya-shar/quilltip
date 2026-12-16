import type { Metadata } from 'next'
import { headers } from 'next/headers'
import { NONCE_HEADER } from '@/lib/security/contentSecurityPolicy'
import '@/components/shelf/shelf.css'
import { ShelfFrame } from '@/components/shelf/ShelfFrame'
import { ShelfLive } from '@/components/shelf/ShelfLive'
import { ArticleRouteWarmup } from '@/shell/ArticleRouteWarmup'
import { articleRouteFiles } from '@/shell/articleRouteFiles'

export const metadata: Metadata = {
  title: 'Shelf',
  robots: { index: false, follow: false },
}

/**
 * The Shelf place: what you are reading (at your sentence), your tips and
 * the lines you kept. Reading places live in this browser and the rest on
 * the account, so the sections are drawn in the browser; the server page
 * says so to a reader with no script.
 */
export default async function ShelfPage() {
  const nonce = (await headers()).get(NONCE_HEADER) ?? undefined
  return (
    <ShelfFrame nonce={nonce}>
      <ShelfLive />
      <ArticleRouteWarmup files={articleRouteFiles()} />
    </ShelfFrame>
  )
}

'use client'

import { lazy, Suspense, useSyncExternalStore, type ReactNode } from 'react'
import { writerPathUsername } from '@/lib/routing/publicContentPath'
import {
  PAGE_NOT_FOUND_TITLE,
  WRITER_NOT_FOUND_TITLE,
} from '@/lib/seo/notFoundTitles'

// The root 404 ships with every page, so load the writer screen (and the
// site header it carries) only when a writer URL is actually missing.
const AuthorNotFoundPage = lazy(() =>
  import('@/components/profile/AuthorNotFoundPage').then((mod) => ({
    default: mod.AuthorNotFoundPage,
  }))
)

const subscribe = () => () => {}
const getBrowserPath = () => window.location.pathname
const getServerPath = () => null

/**
 * The site 404 is prerendered, and Vercel serves it for every 404 the proxy
 * returns, so the server cannot know which URL was missing. After load, read
 * the address bar: an unknown writer gets the writer-not-found screen.
 *
 * The page's one <title> is rendered here (#731): the site 404 has no
 * metadata title, so no other element competes with it and a later metadata
 * update leaves it as it is. The server HTML says "Page not found"; for a
 * writer's address the same element then says "Writer not found". It goes
 * with this screen, and the next page's own title takes over.
 */
export function NotFoundScreen({ fallback }: { fallback: ReactNode }) {
  const path = useSyncExternalStore(subscribe, getBrowserPath, getServerPath)
  const username = path ? writerPathUsername(path) : null
  return (
    <>
      <title>{username ? WRITER_NOT_FOUND_TITLE : PAGE_NOT_FOUND_TITLE}</title>
      {username ? (
        <Suspense fallback={fallback}>
          <AuthorNotFoundPage username={username} />
        </Suspense>
      ) : (
        fallback
      )}
    </>
  )
}

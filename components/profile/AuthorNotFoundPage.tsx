'use client'

import Link from 'next/link'
import { useSyncExternalStore } from 'react'
import { FailurePageShell } from '@/components/error/FailurePageShell'
import AppNavigation from '@/components/layout/AppNavigation'
import { SiteFooter } from '@/components/layout/SiteFooter'
import { WRITER_NOT_FOUND_TITLE } from '@/lib/seo/notFoundTitles'

type AuthorNotFoundPageProps = {
  username: string
}

/** The reading room's search field, which the link below goes to. */
const ARTICLE_SEARCH_HREF = '/articles#reading-room-search'

const subscribe = () => () => {}

/** False in the server render and in hydration, true once mounted. */
function useMounted(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => true,
    () => false
  )
}

export function AuthorNotFoundPage({ username }: AuthorNotFoundPageProps) {
  // The page title (#731). The site 404 is prerendered with the general
  // title, and this screen is chosen in the browser from the address
  // (NotFoundScreen), so the title is rendered here, once mounted. React puts
  // a <title> it mounts before the page's own one, so this one names the page
  // and stays when React updates the site's title later; setting
  // document.title instead was overwritten by that update. It is removed with
  // the screen. Not in the server HTML, which has its title from metadata.
  const mounted = useMounted()

  return (
    <div className="failure-profile flex min-h-screen flex-col bg-ui-surface font-ui text-ui-foreground">
      {mounted ? <title>{WRITER_NOT_FOUND_TITLE}</title> : null}
      <AppNavigation />
      <main className="flex flex-1 flex-col">
        <FailurePageShell
          label="Writer not found"
          heading={<h1 className="failure-heading">No writer by that name.</h1>}
          description={
            <>
              <p>
                No writer profile exists for{' '}
                <span className="font-semibold text-ui-foreground">
                  @{username}
                </span>
                .
              </p>
              <p className="mt-2">
                Check the spelling or search for their articles.
              </p>
            </>
          }
          actions={
            <>
              <Link href={ARTICLE_SEARCH_HREF} className="failure-action">
                Search for articles
              </Link>
              <Link href="/articles" className="failure-link">
                Browse articles
              </Link>
              <Link href="/" className="failure-link">
                Go home
              </Link>
            </>
          }
        />
      </main>
      <SiteFooter variant="default" />
    </div>
  )
}

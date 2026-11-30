'use client'

import Link from 'next/link'
import { FailurePageShell } from '@/components/error/FailurePageShell'
import AppNavigation from '@/components/layout/AppNavigation'
import { SiteFooter } from '@/components/layout/SiteFooter'

type AuthorNotFoundPageProps = {
  username: string
}

/** The reading room's search field, which the link below goes to. */
const ARTICLE_SEARCH_HREF = '/articles#reading-room-search'

export function AuthorNotFoundPage({ username }: AuthorNotFoundPageProps) {
  // The page title comes from where this screen is shown: the writer
  // segment's metadata, or the site 404's one <title> (NotFoundScreen).
  return (
    <div className="failure-profile flex min-h-screen flex-col bg-ui-surface font-ui text-ui-foreground">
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

import type { Metadata } from 'next'
import Link from 'next/link'
import { FailurePageShell } from '@/components/error/FailurePageShell'
import { NotFoundScreen } from '@/components/error/NotFoundScreen'
import { PAGE_NOT_FOUND_TITLE } from '@/lib/seo/notFoundTitles'

// Its own title, not the site default (#731), and noindex: the host that
// serves the prerendered 404 adds no robots tag of its own.
export const metadata: Metadata = {
  title: PAGE_NOT_FOUND_TITLE,
  robots: { index: false },
}

export default function NotFound() {
  return (
    <NotFoundScreen
      fallback={
        <main>
          <FailurePageShell
            label="404 · Page not found"
            heading={<h1 className="failure-heading">This page is missing.</h1>}
            description="We couldn’t find the page you’re looking for. Head home or find something new to read."
            actions={
              <>
                <Link href="/" className="failure-action">
                  Go home
                </Link>
                <Link href="/articles" className="failure-link">
                  Browse articles
                </Link>
              </>
            }
          />
        </main>
      }
    />
  )
}

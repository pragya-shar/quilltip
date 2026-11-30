import type { Metadata } from 'next'
import Link from 'next/link'
import { FailurePageShell } from '@/components/error/FailurePageShell'
import { NotFoundScreen } from '@/components/error/NotFoundScreen'

// noindex: the host that serves the prerendered 404 adds no robots tag of
// its own. No title here, not even the site default: NotFoundScreen renders
// the page's one <title>, "Page not found" or "Writer not found" (#731).
export const metadata: Metadata = {
  title: null,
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

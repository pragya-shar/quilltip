import type { Metadata } from 'next'
import { PAGE_NOT_FOUND_TITLE } from '@/lib/seo/notFoundTitles'
import { EmptyState } from '@/system/components/EmptyState'
import { Button } from '@/system/components/Button'

// The shell's 404 (an unknown article, or a notFound() in any shell page):
// the site's not-found title, whole (not through the shell's title
// template), and kept out of search.
export const metadata: Metadata = {
  title: { absolute: PAGE_NOT_FOUND_TITLE },
  robots: { index: false },
}

export default function AppNotFound() {
  return (
    <div className="qt-page" data-not-found="">
      <EmptyState
        title="This page is not here"
        headingLevel={1}
        body="It may have moved, or the link may be wrong."
        action={
          <Button variant="primary" href="/">
            Go to reading
          </Button>
        }
      />
    </div>
  )
}

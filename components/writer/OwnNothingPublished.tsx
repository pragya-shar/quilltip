'use client'

import type { Id } from '@/convex/_generated/dataModel'
import { AppLink } from '@/system/components/AppLink'
import { useOwnPage } from './useOwnPage'

/** No published articles: nothing more for a reader; Go to Write for the
 * writer. */
export function OwnNothingPublished({ userId }: { userId: Id<'users'> }) {
  const own = useOwnPage(userId) === true
  return (
    <>
      <p className="qt-writer__fine">Nothing published yet.</p>
      {own ? (
        <AppLink href="/write" className="qt-link" data-variant="standalone">
          Go to Write
        </AppLink>
      ) : null}
    </>
  )
}

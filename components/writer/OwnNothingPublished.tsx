'use client'

import type { Id } from '@/convex/_generated/dataModel'
import { TextLink } from '@/system/components/TextLink'
import { useOwnPage } from './useOwnPage'

/** No published articles: nothing more for a reader; Go to Write for the
 * writer. */
export function OwnNothingPublished({ userId }: { userId: Id<'users'> }) {
  const own = useOwnPage(userId) === true
  return (
    <>
      <p className="qt-writer__fine">Nothing published yet.</p>
      {own ? (
        <TextLink href="/write" variant="standalone">
          Go to Write
        </TextLink>
      ) : null}
    </>
  )
}

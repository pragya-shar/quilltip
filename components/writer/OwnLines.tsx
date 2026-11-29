'use client'

import type { ReactNode } from 'react'
import type { Id } from '@/convex/_generated/dataModel'
import { OwnLinesSection } from './OwnLinesSection'
import { useOwnPage } from './useOwnPage'

/**
 * The lines section: the public lines (server HTML, `children`) for a
 * reader; for the writer, every tipped line from 1, 8 at a time.
 */
export function OwnLines({
  userId,
  children,
}: {
  userId: Id<'users'>
  children: ReactNode
}) {
  if (useOwnPage(userId) !== true) return <>{children}</>
  return <OwnLinesSection />
}

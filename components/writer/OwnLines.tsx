'use client'

import dynamic from 'next/dynamic'
import type { ReactNode } from 'react'
import type { Id } from '@/convex/_generated/dataModel'
import { useOwnPage } from './useOwnPage'

/** Loaded only for the writer: no reader's first load carries it. */
const OwnLinesSection = dynamic(
  () => import('./OwnLinesSection').then((module) => module.OwnLinesSection),
  { ssr: false }
)

/**
 * The lines section: the public lines (server HTML, `children`) for a
 * reader; for the writer, every tipped line from 1, 8 at a time. The
 * public lines stay until the writer's list loads.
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

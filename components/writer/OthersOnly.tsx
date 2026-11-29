'use client'

import type { ReactNode } from 'react'
import type { Id } from '@/convex/_generated/dataModel'
import { useOwnPage } from './useOwnPage'

/** Shown to everyone but the writer, once that is known. */
export function OthersOnly({
  userId,
  children,
}: {
  userId: Id<'users'>
  children: ReactNode
}) {
  return useOwnPage(userId) === false ? children : null
}

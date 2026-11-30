import type { ReactNode } from 'react'
import { notFound } from 'next/navigation'
import { isReservedFirstSegment } from '@/lib/routing/publicContentPath'

type WriterLayoutProps = {
  children: ReactNode
  params: Promise<{ username: string }>
}

/**
 * A reserved word with no page of its own (one reserved before it ships, or
 * a legacy one) is not a writer. Its notFound() here passes this group's
 * not-found and reaches the app's: the site's "Page not found" title, never
 * the writer's.
 */
export default async function WriterLayout({
  children,
  params,
}: WriterLayoutProps) {
  const { username } = await params
  let handle: string
  try {
    handle = decodeURIComponent(username)
  } catch {
    return children
  }
  if (isReservedFirstSegment(handle)) notFound()
  return children
}

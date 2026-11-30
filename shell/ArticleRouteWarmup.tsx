'use client'

import { useEffect } from 'react'
import { afterLoadWhenIdle } from '@/lib/scheduling/afterLoadWhenIdle'

type Connection = { saveData?: boolean; effectiveType?: string }

/** Only this app's static scripts and styles. */
const STATIC_FILE = /^\/_next\/static\/chunks\/[A-Za-z0-9_-]+\.(js|css)$/

/** A connection that asked for less data, or a 2g one: no warm-up. */
function sparing(): boolean {
  const connection = (navigator as Navigator & { connection?: Connection })
    .connection
  if (!connection) return false
  return (
    connection.saveData === true ||
    connection.effectiveType === '2g' ||
    connection.effectiveType === 'slow-2g'
  )
}

/** Whether this page already has the file. */
function present(url: string): boolean {
  if (document.querySelector(`script[src="${url}"], link[href="${url}"]`))
    return true
  return (
    performance.getEntriesByName(new URL(url, location.href).href).length > 0
  )
}

/**
 * Fetches the article route's own script and style files
 * (`articleRouteFiles`) once this page has loaded and is idle, as
 * low-priority prefetches, so a tap on an article waits only for its
 * payload. Static files only: no route check and no backend read. Nothing
 * on a sparing connection. Renders nothing.
 */
export function ArticleRouteWarmup({ files }: { files: readonly string[] }) {
  useEffect(() => {
    if (files.length === 0 || sparing()) return
    return afterLoadWhenIdle(() => {
      for (const url of files) {
        if (!STATIC_FILE.test(url) || present(url)) continue
        const link = document.createElement('link')
        link.rel = 'prefetch'
        link.as = url.endsWith('.css') ? 'style' : 'script'
        link.href = url
        document.head.append(link)
      }
    })
  }, [files])
  return null
}

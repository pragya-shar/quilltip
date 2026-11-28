/**
 * Sharing a published article: the system's share sheet where the browser
 * has one, otherwise the address copied. What happened, in the writer's
 * terms: shared (or the sheet was closed, which is no failure), copied, or
 * neither (the address is on screen to copy by hand).
 */
export type ShareOutcome = 'shared' | 'closed' | 'copied' | 'failed'

type Platform = {
  share?: (data: { title?: string; url?: string }) => Promise<void>
  canShare?: (data: { title?: string; url?: string }) => boolean
  clipboard?: { writeText: (text: string) => Promise<void> }
}

export async function shareArticle(
  url: string,
  title: string,
  platform: Platform = typeof navigator === 'undefined' ? {} : navigator
): Promise<ShareOutcome> {
  const data = { title: title.trim() || undefined, url }
  if (platform.share && (platform.canShare?.(data) ?? true)) {
    try {
      await platform.share(data)
      return 'shared'
    } catch (error) {
      // Closing the share sheet is a choice, not a failure.
      if ((error as { name?: string })?.name === 'AbortError') return 'closed'
    }
  }
  try {
    await platform.clipboard?.writeText(url)
    return platform.clipboard ? 'copied' : 'failed'
  } catch {
    return 'failed'
  }
}

/** The address as a writer reads it: no scheme, no trailing slash. */
export function shownAddress(url: string): string {
  return url.replace(/^https?:\/\//, '').replace(/\/$/, '')
}

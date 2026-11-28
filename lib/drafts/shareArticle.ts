/**
 * Sharing a published article: the system's share sheet where the browser
 * has one, with the share line as its text, otherwise the address copied.
 * What happened, in the writer's terms: shared (or the sheet was closed,
 * which is no failure), copied, or neither (the address is on screen to
 * copy by hand).
 */
export type ShareOutcome = 'shared' | 'closed' | 'copied' | 'failed'

type ShareData = { title?: string; text?: string; url?: string }
type Platform = {
  share?: (data: ShareData) => Promise<void>
  canShare?: (data: ShareData) => boolean
  clipboard?: { writeText: (text: string) => Promise<void> }
}

const browser = (): Platform =>
  typeof navigator === 'undefined' ? {} : navigator

/** Whether this browser has a system share sheet. */
export function canShareSheet(platform: Platform = browser()): boolean {
  return typeof platform.share === 'function'
}

export async function shareArticle(
  url: string,
  { title, line }: { title: string; line: string | null },
  platform: Platform = browser()
): Promise<ShareOutcome> {
  const data: ShareData = {
    title: title.trim() || undefined,
    ...(line ? { text: `“${line}”` } : {}),
    url,
  }
  if (platform.share && (platform.canShare?.(data) ?? true)) {
    try {
      await platform.share(data)
      return 'shared'
    } catch (error) {
      // Closing the share sheet is a choice, not a failure.
      if ((error as { name?: string })?.name === 'AbortError') return 'closed'
    }
  }
  return copyLink(url, platform)
}

/** The address copied, or `failed` (it is on screen to copy by hand). */
export async function copyLink(
  url: string,
  platform: Platform = browser()
): Promise<'copied' | 'failed'> {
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

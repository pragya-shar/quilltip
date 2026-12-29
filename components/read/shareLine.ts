/**
 * The Share sheet of a line (the sharing loop): the line, its writer and
 * article, Share and Copy link. The line gets its own address, `/p/<code>`,
 * made on the reader's first Share or Copy link press: opening the sheet
 * makes nothing. An article or a writer's page has no sheet: its
 * Share calls `shareLink` from `@/system/shareLink` in the press. The body
 * is `sheets/ShareLine.tsx`.
 */

import { LIBRARY_NAME } from '@/lib/library/credit'
import type { IslandArticle } from './readModel'

export const SHARE_SHEET = 'read-share'

export type ShareLineProps = {
  articleId: string
  /** The version of the text this page shows (0 when it has none): the
   * offsets below are counted in it. */
  contentVersion: number
  /** The chosen line: the offsets the tip's prepare sends. */
  passage: { startOffset: number; endOffset: number; text: string }
  /** The full name of who wrote it. */
  writerName: string
  credit?: IslandArticle['credit']
  articleTitle: string
  /** The article's own address (`/{user}/{slug}`): shared with the line's
   * words (`wordsHref`) when no code can be made, or alone where the words
   * stand twice. */
  articleHref: string
}

export const SHARE_LINE_TITLE = 'Share this line'

export const SHARE_LINE_NOTE = 'The link opens the article at this line.'

/** Said instead once the writer's edit is known to have moved or changed the
 * line since this page was opened. */
export const SHARE_LINE_CHANGED =
  'The article has changed since you opened it. The link opens the article.'

/**
 * What `navigator.share` sends with a line's address. No title field: some
 * apps print it twice. Where Quilltip put the text up itself (`credit`), its
 * author is not on Quilltip, and the words do not say so.
 */
export function shareLineText(
  line: string,
  writerName: string,
  credit?: IslandArticle['credit']
): string {
  const where = credit
    ? credit.library
      ? `, ${LIBRARY_NAME}`
      : ''
    : ' on Quilltip'
  return `“${line}” ${writerName}${where}`
}

/** How long a press waits for a line's code before it shares the
 * article's own link, with the line's words, instead. */
export const SHARE_CODE_WAIT_MS = 1500

/** Encoded words past this make a link too long to send. */
const WORDS_MAX = 900

/**
 * The article's own link with the line's words as its place (a text
 * fragment). The reader's page may be older than the article, so a paragraph
 * number could open at another sentence; the browser looks for these words
 * and, where they are gone, opens the article at its top. `#top` is what the
 * page itself can see: like any anchor, it keeps a reader who was here before
 * from being taken back to their own place (`shouldRestore`). A fragment is
 * never sent to a server.
 */
export function wordsHref(articleHref: string, words: string): string {
  try {
    // `-` has a meaning of its own in a text fragment.
    const text = encodeURIComponent(words.replace(/\s+/g, ' ').trim()).replace(
      /-/g,
      '%2D'
    )
    if (text && text.length <= WORDS_MAX)
      return `${articleHref}#top:~:text=${text}`
  } catch {
    // Half a character: no words to look for.
  }
  return articleHref
}

/** Said when no address on this site can be made for the line (the code
 * failed and the fallback would leave the site). */
export const SHARE_LINE_NO_LINK = 'A link to this line cannot be made here.'

/** Said when the browser refused a share that came after the wait for the
 * line's address: the next press shares at once. */
export const SHARE_LINE_AGAIN = 'The link is ready. Press Share again.'

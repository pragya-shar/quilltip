/**
 * The Share sheet's id, props and words (the sharing loop). One sheet for a
 * line, an article and a writer's page: a line gets its own address,
 * `/p/<code>`, made as the sheet opens; an article or a page shares its own
 * address and makes no code. The body is `sheets/ShareLine.tsx`.
 */

export const SHARE_SHEET = 'read-share'

export type ShareLineProps =
  | {
      kind: 'line'
      articleId: string
      /** The chosen line: the offsets the tip's prepare sends. */
      passage: { startOffset: number; endOffset: number; text: string }
      writerName: string
      articleTitle: string
      /** The article's own address with the line's anchor
       * (`/{user}/{slug}#s-{p}-{k}`): shared when no code can be made. */
      fallbackHref: string
    }
  | {
      kind: 'article' | 'page'
      writerName: string
      /** The address to share (`/{user}/{slug}`, `/{user}`). */
      href: string
    }

/** The sheet's title. */
export function shareTitle(props: Pick<ShareLineProps, 'kind'>): string {
  return props.kind === 'line'
    ? 'Share this line'
    : props.kind === 'article'
      ? 'Share this article'
      : 'Share this page'
}

export const SHARE_LINE_NOTE = 'The link opens the article at this line.'

/** What `navigator.share` sends with a line's address. No title field:
 * some apps print it twice. */
export function shareLineText(line: string, writerName: string): string {
  return `“${line}” ${writerName} on Quilltip`
}

/** How long the sheet waits for a line's code before it shares the
 * article's own link instead. */
export const SHARE_CODE_WAIT_MS = 1500

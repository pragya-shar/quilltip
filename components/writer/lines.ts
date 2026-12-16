/**
 * Tipped lines and the article list length as the writer page shows them,
 * and the plain-text rule for everything a writer typed. No imports: the
 * own view's island uses it in the browser.
 */

/** One tipped line: the line, its figure and its article. */
export type WriterLine = {
  passageId: string
  text: string
  /** "12 readers" or "12 tips", by the line's label. */
  figure: string
  articleTitle: string
  href: string
}

export type LineRead = {
  passageId: string
  text: string
  label: 'tips' | 'readers'
  count: number
  article: { title: string; href: string }
}

/** Articles shown first, and how many "Show more articles" adds. */
export const ARTICLES_STEP = 10
export const ARTICLES_MAX = 100

/** `?shown=20`: the list's length after "Show more articles", in steps of
 * 10, at most 100; anything else is the first 10. */
export function shownFrom(raw: string | string[] | undefined): number {
  const value = Number(Array.isArray(raw) ? raw[0] : raw)
  if (!Number.isInteger(value) || value <= ARTICLES_STEP) return ARTICLES_STEP
  return Math.min(
    ARTICLES_MAX,
    Math.ceil(value / ARTICLES_STEP) * ARTICLES_STEP
  )
}

const MAX_TITLE = 200
const MAX_LINE = 400

/** Plain text: control and direction characters out, white space
 * collapsed, cut at a word. */
export function plainText(value: unknown, max: number): string {
  if (typeof value !== 'string') return ''
  const text = value
    .replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (text.length <= max) return text
  const cut = text.slice(0, max - 1)
  const space = cut.lastIndexOf(' ')
  return `${(space > max / 2 ? cut.slice(0, space) : cut).trimEnd()}…`
}

export function toWriterLine(line: LineRead): WriterLine {
  return {
    passageId: line.passageId,
    text: plainText(line.text, MAX_LINE),
    // One only in the writer's own view (a public line has 2 or more).
    figure: `${line.count} ${line.label === 'readers' ? 'reader' : 'tip'}${line.count === 1 ? '' : 's'}`,
    articleTitle: plainText(line.article.title, MAX_TITLE) || 'Untitled',
    href: line.article.href,
  }
}

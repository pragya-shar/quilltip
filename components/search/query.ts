/** The longest query the search takes, in characters. */
export const QUERY_MAX = 100

/**
 * A search query as the page, the redirect and the backend use it: text
 * only, whitespace collapsed, trimmed, at most QUERY_MAX characters. It is
 * shown as text and sent as a value, never used as markup or a selector.
 */
export function normalizeQuery(raw: unknown): string {
  const first = Array.isArray(raw) ? raw[0] : raw
  if (typeof first !== 'string') return ''
  let text = ''
  // Only the start is looked at: no long input is walked in full.
  for (const char of first.slice(0, QUERY_MAX * 4)) {
    const code = char.codePointAt(0)!
    // Control characters become spaces.
    text += code < 0x20 || code === 0x7f ? ' ' : char
  }
  text = text.replace(/\s+/g, ' ').trim()
  return Array.from(text).slice(0, QUERY_MAX).join('').trim()
}

/** The search page for a query (`/search`, or `/search?q=…`). */
export function searchHref(query: string): string {
  const q = normalizeQuery(query)
  return q ? `/search?q=${encodeURIComponent(q)}` : '/search'
}

import {
  canonicalText,
  hasLongCombiningRun,
  normalizePassageText,
  sentencesOf,
} from '../../lib/passages/sentences'
import { textVersion, wordsAnchor } from '../../lib/passages/textVersion'
import { readingForm } from './readingForm'

/** Per result, before sanitising or splitting. One unusually long article
 * should neither stall typing nor keep the next article from matching. */
function fits(root: unknown) {
  const pending: unknown[] = [root]
  let nodes = 0,
    chars = 0
  while (pending.length) {
    const item = pending.pop()
    if (!item || typeof item !== 'object' || ++nodes > 600) return false
    const { content, text } = item as { content?: unknown; text?: unknown }
    if (typeof text === 'string') chars += text.length
    if (chars > 16_000) return false
    if (Array.isArray(content)) {
      if (nodes + pending.length + content.length > 600) return false
      pending.push(...content)
    }
  }
  return true
}
const comparable = (text: string) =>
  normalizePassageText(text).replace(/[’‘]/g, "'").toLowerCase()

/** Only a single matching sentence in the public reading form gets a
 * destination. Use the writer's same versioned words link. No search terms,
 * saved shares, extra database reads or preselection for payment. */
export function sentenceSearch(query: string) {
  const needle = comparable(query)
  return (article: { content: unknown; title: string }) => {
    if (
      needle.length < 4 ||
      !/\p{L}/u.test(needle) ||
      comparable(article.title).includes(needle) ||
      !fits(article.content)
    )
      return null
    const doc = readingForm(article.content)
    if (!doc) return null
    const canonical = canonicalText(doc)
    if (hasLongCombiningRun(canonical.text)) return null
    let hit = null
    for (const line of sentencesOf(canonical)) {
      if (!comparable(line.key).includes(needle)) continue
      if (hit || line.text.length > 240) return null
      hit = line
    }
    if (!hit) return null
    const anchor = wordsAnchor({
      version: textVersion(canonical.text),
      startOffset: hit.start,
      endOffset: hit.end,
    })
    return { first: hit.text, fragment: '#' + anchor }
  }
}

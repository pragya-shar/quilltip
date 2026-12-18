import { v, type Infer, type ObjectType } from 'convex/values'
import type { Id } from '../../_generated/dataModel'

/** The passage a tip is for, as `tabs.prepareTip` takes it. */
export const highlightValidator = v.object({
  text: v.string(),
  startOffset: v.number(),
  endOffset: v.number(),
  startContainerPath: v.optional(v.string()),
  endContainerPath: v.optional(v.string()),
})

/**
 * A tab tip's fields as the page sends them to `tabs.prepareTip`, less the
 * key id (`practice.grantFirst` takes them before the key is granted).
 */
export const tipFieldsValidator = {
  requestId: v.string(),
  articleId: v.id('articles'),
  amountCents: v.number(),
  highlight: v.optional(v.union(highlightValidator, v.null())),
}

export type TipFields = ObjectType<typeof tipFieldsValidator>

/**
 * `value` as a tip's fields, or null when any field has the wrong type or
 * a field is unknown. The article id is checked only as a string here: the
 * prepare that takes the fields checks it is an article's id.
 */
export function parseTipFields(value: unknown): TipFields | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const t = value as Record<string, unknown>
  const known = ['requestId', 'articleId', 'amountCents', 'highlight']
  if (Object.keys(t).some((k) => !known.includes(k))) return null
  if (typeof t.requestId !== 'string' || typeof t.articleId !== 'string') {
    return null
  }
  if (typeof t.amountCents !== 'number') return null
  const highlight = parseHighlight(t.highlight)
  if (highlight === false) return null
  return {
    requestId: t.requestId,
    articleId: t.articleId as Id<'articles'>,
    amountCents: t.amountCents,
    ...(highlight === undefined ? {} : { highlight }),
  }
}

type Highlight = Infer<typeof highlightValidator>

/** A passage, null or absent as given; false when malformed. */
function parseHighlight(value: unknown): Highlight | null | undefined | false {
  if (value === undefined || value === null) return value
  if (typeof value !== 'object' || Array.isArray(value)) return false
  const h = value as Record<string, unknown>
  const known = [
    'text',
    'startOffset',
    'endOffset',
    'startContainerPath',
    'endContainerPath',
  ]
  if (Object.keys(h).some((k) => !known.includes(k))) return false
  if (
    typeof h.text !== 'string' ||
    typeof h.startOffset !== 'number' ||
    typeof h.endOffset !== 'number'
  ) {
    return false
  }
  for (const k of ['startContainerPath', 'endContainerPath'] as const) {
    if (h[k] !== undefined && typeof h[k] !== 'string') return false
  }
  return {
    text: h.text,
    startOffset: h.startOffset,
    endOffset: h.endOffset,
    ...(typeof h.startContainerPath === 'string'
      ? { startContainerPath: h.startContainerPath }
      : {}),
    ...(typeof h.endContainerPath === 'string'
      ? { endContainerPath: h.endContainerPath }
      : {}),
  }
}

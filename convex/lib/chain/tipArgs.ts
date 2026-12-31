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
 * How a page names its press beside a prepare (`tipRevision.ts`): the number
 * it knew as the finger went down, null when it knew none, and the press's own
 * random id. A press that goes on with a tip offered again also names the
 * first press of that tip. A page of an earlier release sends none of them.
 */
export const pressFieldsValidator = {
  seenRevision: v.optional(v.union(v.string(), v.null())),
  pressId: v.optional(v.string()),
  firstPressId: v.optional(v.string()),
}

/** The earlier presses whose tip this one may take over, the newest first. */
export const leftPressValidator = v.optional(v.array(v.string()))

/**
 * A tab tip's fields as the page sends them to `tabs.prepareTip`, less the
 * key id (`practice.grantFirst` takes them before the key is granted).
 */
export const tipFieldsValidator = {
  requestId: v.string(),
  articleId: v.id('articles'),
  amountCents: v.number(),
  highlight: v.optional(v.union(highlightValidator, v.null())),
  // The gift's tip names no earlier press: a late one takes no tip over.
  ...pressFieldsValidator,
  /** The id under which the press asked before, or the tip was offered. */
  replacesRequestId: v.optional(v.string()),
}

export type TipFields = ObjectType<typeof tipFieldsValidator>

/** `Object.hasOwn`, which the Convex functions' ES2021 library lacks. */
const hasOwn = (object: object, key: string) =>
  Object.prototype.hasOwnProperty.call(object, key)

/**
 * The own fields of `value`, or null when it is not an object or has a
 * field not in `known`. Only own fields are read: a `__proto__` key in the
 * arguments' JSON sets the object's prototype, and no field comes from it.
 */
function ownFields(
  value: unknown,
  known: readonly string[]
): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const keys = Reflect.ownKeys(value)
  if (keys.some((k) => typeof k !== 'string' || !known.includes(k))) {
    return null
  }
  const out: Record<string, unknown> = Object.create(null)
  for (const k of known) {
    if (hasOwn(value, k)) out[k] = (value as Record<string, unknown>)[k]
  }
  return out
}

/**
 * `value` as a tip's fields, or null when any field has the wrong type or
 * a field is unknown. The article id is checked only as a string here: the
 * prepare that takes the fields checks it is an article's id.
 */
export function parseTipFields(value: unknown): TipFields | null {
  const t = ownFields(value, [
    'requestId',
    'articleId',
    'amountCents',
    'highlight',
    'seenRevision',
    'pressId',
    'firstPressId',
    'replacesRequestId',
  ])
  if (!t) return null
  if (typeof t.requestId !== 'string' || typeof t.articleId !== 'string') {
    return null
  }
  if (typeof t.amountCents !== 'number') return null
  const { seenRevision, pressId, firstPressId, replacesRequestId } = t
  if (
    (seenRevision !== undefined &&
      seenRevision !== null &&
      typeof seenRevision !== 'string') ||
    (pressId !== undefined && typeof pressId !== 'string') ||
    (firstPressId !== undefined && typeof firstPressId !== 'string') ||
    (replacesRequestId !== undefined && typeof replacesRequestId !== 'string')
  )
    return null
  const highlight = parseHighlight(t.highlight)
  if (highlight === false) return null
  return {
    requestId: t.requestId,
    articleId: t.articleId as Id<'articles'>,
    amountCents: t.amountCents,
    ...(highlight === undefined ? {} : { highlight }),
    ...(seenRevision === undefined ? {} : { seenRevision }),
    ...(pressId === undefined ? {} : { pressId }),
    ...(firstPressId === undefined ? {} : { firstPressId }),
    ...(replacesRequestId === undefined ? {} : { replacesRequestId }),
  }
}

type Highlight = Infer<typeof highlightValidator>

/** A passage, null or absent as given; false when malformed. */
function parseHighlight(value: unknown): Highlight | null | undefined | false {
  if (value === undefined || value === null) return value
  const h = ownFields(value, [
    'text',
    'startOffset',
    'endOffset',
    'startContainerPath',
    'endContainerPath',
  ])
  if (!h) return false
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

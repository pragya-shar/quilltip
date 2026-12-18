import { v } from 'convex/values'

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

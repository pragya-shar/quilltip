/**
 * What an earlier editor set on a draft that Write does not edit: a cover
 * image and tags. The Publish sheet shows them in this form, and
 * `write.publish` publishes them in this form, only when the draft still
 * holds what the sheet showed. A blank tag is not a tag.
 */
export type ShownExtras = {
  /** The cover image's address, or null for none. */
  cover: string | null
  tags: string[]
}

export function shownCover(cover: string | undefined | null): string | null {
  return cover?.trim() || null
}

export function shownTags(
  tags: readonly string[] | undefined | null
): string[] {
  return (tags ?? []).map((tag) => tag.trim()).filter(Boolean)
}

/** The draft's cover and tags as the sheet shows them. */
export function shownExtras(row: {
  coverImage?: string | null
  tags?: readonly string[] | null
}): ShownExtras {
  return { cover: shownCover(row.coverImage), tags: shownTags(row.tags) }
}

/** Whether the draft still holds what the sheet showed. */
export function sameExtras(a: ShownExtras, b: ShownExtras): boolean {
  return (
    a.cover === b.cover &&
    a.tags.length === b.tags.length &&
    a.tags.every((tag, i) => tag === b.tags[i])
  )
}

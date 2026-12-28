import { LIBRARY_TEXTS, type LibraryText } from './texts'

/**
 * The text after the one at this address in the Library's list; the last one
 * leads to the first. Null for an address that is not in the list.
 *
 * Ask only for an article that has a Library credit: the credits are written
 * and taken off all at once, so one credited text says that the next is there
 * and credited too.
 */
export function nextLibraryText(
  handle: string,
  slug: string
): LibraryText | null {
  const at = LIBRARY_TEXTS.findIndex(
    (text) => text.handle === handle && text.slug === slug
  )
  if (at < 0) return null
  return LIBRARY_TEXTS[(at + 1) % LIBRARY_TEXTS.length] ?? null
}

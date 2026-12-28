import { LIBRARY_TEXTS, type LibraryText } from './texts'

/**
 * The text after the one at this address in the Library's list, past each that
 * is not one of `open`, the texts that can be opened; the last one leads to the
 * first. Null for an address that is not in the list, and when no other text
 * is open.
 */
export function nextLibraryText(
  handle: string,
  slug: string,
  open: readonly LibraryText[]
): LibraryText | null {
  const at = LIBRARY_TEXTS.findIndex(
    (text) => text.handle === handle && text.slug === slug
  )
  if (at < 0) return null
  const after = [...LIBRARY_TEXTS.slice(at + 1), ...LIBRARY_TEXTS.slice(0, at)]
  return after.find((text) => open.includes(text)) ?? null
}

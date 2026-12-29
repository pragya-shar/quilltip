/**
 * A short name for one version of an article's text, for an address that
 * points at offsets in it (`#w-{version}-{start}-{end}`): offsets alone name
 * other words after an edit. Counted over the text the offsets are counted
 * in, so the server (`CanonicalText.text`) and the page (its text nodes, in
 * order) give the same name. It says that two texts are the same one; it
 * protects nothing, so a small sum does and no digest is awaited.
 */
export function textVersion(text: string): string {
  // Two 32-bit sums of the UTF-16 units, 53 bits kept: letters and digits
  // only, at most eleven.
  let a = 0xdeadbeef
  let b = 0x41c6ce57
  for (let i = 0; i < text.length; i++) {
    const unit = text.charCodeAt(i)
    a = Math.imul(a ^ unit, 2654435761)
    b = Math.imul(b ^ unit, 1597334677)
  }
  a =
    Math.imul(a ^ (a >>> 16), 2246822507) ^
    Math.imul(b ^ (b >>> 13), 3266489909)
  b =
    Math.imul(b ^ (b >>> 16), 2246822507) ^
    Math.imul(a ^ (a >>> 13), 3266489909)
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36)
}

/** The words an address points at: a range of one version of the text. */
export type WordsPlace = {
  version: string
  startOffset: number
  endOffset: number
}

/** `w-{version}-{start}-{end}`, with no `#`. */
export const wordsAnchor = (place: WordsPlace): string =>
  `w-${place.version}-${place.startOffset}-${place.endOffset}`

/** The place an address names (`#w-…`), or null. */
export function parseWordsAnchor(hash: string): WordsPlace | null {
  const match = /^#w-([0-9a-z]{1,11})-(\d{1,7})-(\d{1,7})$/.exec(hash)
  if (!match) return null
  const startOffset = Number(match[2])
  const endOffset = Number(match[3])
  return startOffset < endOffset
    ? { version: match[1]!, startOffset, endOffset }
    : null
}

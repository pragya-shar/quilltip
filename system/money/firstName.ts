/**
 * How a tip's words name the writer. Its own module so a page that shows a
 * writer's name in a tip's words but no tip control (the first-tip sheet's
 * title) does not load the control's code. system/money/tip.ts re-exports
 * it.
 */
/** The longest first name a tip's words show, in characters as a reader
 * sees them (graphemes). */
export const FIRST_NAME_MAX = 20

const graphemes = (text: string) =>
  [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)]
    .length

/**
 * How a tip's words name the writer (the button, the sheet's title):
 * "Tomás Reyes" → "Tomás". The first word with a letter in it, so
 * "🌿 Mara Ito" → "Mara". A word that looks like an email ("@" or "＠"),
 * runs past FIRST_NAME_MAX characters, no word with a letter, or no name
 * at all, gives "the writer": an address never shows in a tip's words, a
 * long word never fills the title, and a tip always names who gets it.
 */
export function firstName(name: string): string {
  const words = name.trim().split(/\s+/u).filter(Boolean)
  const word = words.find((each) => /\p{L}/u.test(each))
  if (!word || /[@＠]/u.test(word) || graphemes(word) > FIRST_NAME_MAX)
    return 'the writer'
  return word
}

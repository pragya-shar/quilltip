import type { SheetDeclarations } from './types'

type Props = { intent?: unknown } | null | undefined

/** A short text an intent carries, or null. */
function text(value: unknown, max: number): string | null {
  return typeof value === 'string' && value.length > 0 && value.length <= max
    ? value
    : null
}

/**
 * The name a title says: the first word of the display name that has a
 * letter ("🌿 Mara Ito" → "Mara"). None when that word is an address or
 * longer than 20 characters (graphemes): the title then says "the writer". The tip
 * bar's button follows the same rule (system/money/tip); not imported,
 * because this file is in every page's first load.
 */
function sayable(name: string): string | null {
  const word = name
    .trim()
    .split(/\s+/u)
    .find((part) => /\p{L}/u.test(part))
  if (!word || /[@＠]/u.test(word) || characters(word) > 20) return null
  return word
}

/** Characters as a reader sees them (graphemes), code points without
 * Intl.Segmenter. */
function characters(word: string): number {
  if (typeof Intl === 'undefined' || typeof Intl.Segmenter !== 'function')
    return [...word].length
  return [...new Intl.Segmenter().segment(word)].length
}

/**
 * The title, drawn before the sheet's code loads: the act the reader
 * pressed, in the button's words. The body checks the whole intent.
 */
function title(props: Props): string {
  try {
    const intent = props?.intent as Record<string, unknown> | null | undefined
    const amount = intent?.amount as Record<string, unknown> | null | undefined
    const shown = text(amount?.short, 16) ?? text(amount?.display, 16)
    if (intent?.kind === 'tip' && shown) {
      if (intent.passage) return `Tip this line ${shown}`
      const writer = text(intent.writer, 120)
      if (writer) return `Tip ${sayable(writer) ?? 'the writer'} ${shown}`
    }
  } catch {
    // A value whose reading throws is no intent.
  }
  return 'Tip on Quilltip'
}

/** The newcomer package's lazily loaded sheets. Owned by that package. */
export const sheets: SheetDeclarations = {
  'first-tip': {
    title,
    load: () => import('@/components/newcomer/sheets/FirstTip'),
  },
}

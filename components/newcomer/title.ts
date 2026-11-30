import { firstName } from '@/system/money/firstName'

/** A short text an intent carries, or null. */
function text(value: unknown, max: number): string | null {
  return typeof value === 'string' && value.length > 0 && value.length <= max
    ? value
    : null
}

/**
 * The first-tip sheet's title: the act the reader pressed, without the
 * amount (the notice and the button that sends state it). The opener
 * passes it in the sheet's props, so the rule stays out of a first load.
 */
export function firstTipTitle(intent: unknown): string {
  try {
    const tip = intent as Record<string, unknown> | null | undefined
    if (tip?.kind === 'tip') {
      if (tip.passage) return 'Tip this line'
      // The writer as the tip bar's button names them.
      const writer = text(tip.writer, 120)
      if (writer) return `Tip ${firstName(writer)}`
    }
  } catch {
    // A value whose reading throws is no intent.
  }
  return FALLBACK_TITLE
}

export const FALLBACK_TITLE = 'Tip on Quilltip'

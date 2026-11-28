import type { SheetDeclarations } from './types'

type Props = { intent?: unknown } | null | undefined

/** A short text an intent carries, or null. */
function text(value: unknown, max: number): string | null {
  return typeof value === 'string' && value.length > 0 && value.length <= max
    ? value
    : null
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
      // The first name, as the tip bar's own button says it (the same
      // rule as firstName in system/money/tip, not imported: this file is
      // in every page's first load).
      const writer = text(intent.writer, 120)?.trim().split(/\s+/u)[0]
      if (writer) return `Tip ${writer} ${shown}`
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
  'this-phone': {
    title: (props: { kind?: unknown } | null | undefined) =>
      props?.kind === 'renew'
        ? 'Renew practice money on this phone'
        : 'Tip from this phone',
    load: () => import('@/components/newcomer/sheets/ThisPhone'),
  },
}

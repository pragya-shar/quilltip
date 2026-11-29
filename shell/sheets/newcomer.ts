import { firstName } from '@/system/money/firstName'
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
 * pressed, without the amount (the notice and the button that sends state
 * it). The body checks the whole intent.
 */
function title(props: Props): string {
  try {
    const intent = props?.intent as Record<string, unknown> | null | undefined
    if (intent?.kind === 'tip') {
      if (intent.passage) return 'Tip this line'
      // The writer as the tip bar's button names them.
      const writer = text(intent.writer, 120)
      if (writer) return `Tip ${firstName(writer)}`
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

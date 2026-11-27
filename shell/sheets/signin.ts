import type { SheetDeclarations } from './types'

type Props = { intent?: unknown } | null | undefined

/** The sheet's title from the intent it was opened with; anything that is
 * not a recognised intent gets the plain title. Kept free of imports, as
 * every declaration is loaded with the shell. */
function title(props: Props): string {
  const intent = props?.intent as
    | {
        kind?: unknown
        passage?: unknown
        writer?: unknown
        amount?: { display?: unknown }
      }
    | undefined
  const amount =
    typeof intent?.amount?.display === 'string' &&
    intent.amount.display.length <= 16
      ? intent.amount.display
      : null
  switch (intent?.kind) {
    case 'tip':
      if (!amount) return 'Sign in to tip'
      if (intent.passage) return `Tip this line ${amount}`
      return typeof intent.writer === 'string' && intent.writer.length <= 60
        ? `Tip ${intent.writer} ${amount}`
        : `Tip ${amount}`
    case 'keep':
      return 'Keep this line'
    case 'publish':
      return 'Publish on Quilltip'
    case 'follow':
      return typeof intent.writer === 'string' && intent.writer.length <= 60
        ? `Follow ${intent.writer}`
        : 'Follow this writer'
    default:
      return 'Sign in to Quilltip'
  }
}

/** The signin package's lazily loaded sheets. Owned by that package. */
export const sheets: SheetDeclarations = {
  'sign-in': {
    title,
    load: () => import('@/components/signin/sheets/SignIn'),
  },
}

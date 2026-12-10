import type { SheetDeclarations } from './types'

type Props = { title?: unknown } | null | undefined

/**
 * The title, drawn before the sheet's code loads. Its opener works it out
 * from the intent (components/newcomer/title.ts) and passes it as `title`,
 * so no rule of the first tip is in a page's first load.
 */
function title(props: Props): string {
  const shown = props?.title
  return typeof shown === 'string' && shown.length > 0 && shown.length <= 160
    ? shown
    : 'Tip on Quilltip'
}

/** The newcomer package's lazily loaded sheets. Owned by that package. */
export const sheets: SheetDeclarations = {
  'first-tip': {
    title,
    // The sheet and the live bridge load together, so Try again reloads
    // both (components/newcomer/sheets/FirstTipSheet).
    load: () =>
      import('@/components/newcomer/sheets/FirstTipSheet').then((module) =>
        module.loadFirstTipSheet()
      ),
  },
}

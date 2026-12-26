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
    // The sheet and the live bridge (built in with the first tip on) load
    // together, both asked for at once, so Try again reloads both
    // (components/newcomer/sheets/FirstTipSheet).
    load: () => {
      const bridge =
        process.env.NEXT_PUBLIC_FIRST_TIP === 'passkey'
          ? import('@/components/newcomer/live/LiveBridge')
          : null
      // Its failure is told by the sheet's load, never left unhandled.
      bridge?.catch(() => {})
      return import('@/components/newcomer/sheets/FirstTipSheet').then(
        (module) => module.loadFirstTipSheet(bridge && (() => bridge))
      )
    },
  },
  // The reader's saved first tip (shell/savedTip.ts), from the tip bar and
  // the balance.
  'saved-tip': {
    title: 'Saved, not sent',
    load: () => import('@/components/newcomer/sheets/SavedTip'),
  },
}

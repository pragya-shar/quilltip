import type { ComponentType, ReactNode } from 'react'

/** What a lazily loaded sheet's body receives. */
export type SheetBodyProps<P = unknown> = {
  /** What `sheetStack.open(id, props)` was called with. */
  props: P
  /** Closes this sheet (focus returns to what opened it). */
  close: () => void
  /** False during the exit animation, before the body unmounts. */
  open?: boolean
  /** Identifies this opening while its body is mounted. */
  openingKey?: number
  /** The sheet footer, for an action rendered by the body. */
  footer?: HTMLElement | null
}

/**
 * A sheet whose code loads when it first opens. The shell draws the sheet
 * at once with its title and a placeholder, loads the body, and shows an
 * error with Try again if loading fails, never a blank sheet.
 *
 *   'add-money': {
 *     title: (props: { amount?: string }) =>
 *       props.amount ? `Add money to tip ${props.amount}` : 'Add money',
 *     load: () => import('@/components/pocket/sheets/AddMoney'),
 *   }
 *
 * The module's default export is the body. Keep loaded sheets under
 * `components/<area>/sheets/`: the first-load check refuses that path in
 * every measured route.
 */
export type SheetDeclaration<P = never> = {
  title: string | ((props: P) => string)
  /** The body displays the title in its own layout. */
  hideTitle?: boolean
  /** The body supplies its own action in the sheet footer. */
  footer?: boolean
  /** One line under the title, when it helps. */
  description?: ReactNode
  load: () => Promise<{ default: ComponentType<SheetBodyProps<P>> }>
  /** Opened after something was sent (a receipt): when it does not load,
   * it never says "Nothing was sent". */
  afterSend?: boolean
}

// Declarations of every package share one map; each sheet narrows its own
// props in its title and body.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type SheetDeclarations = Record<string, SheetDeclaration<any>>

import type { SheetDeclarations } from './types'
import type { NoKeyTipProps } from '@/components/read/noKeyTip'

/** The read package's lazily loaded sheets. Owned by that package. */
export const sheets: SheetDeclarations = {
  // The receipt of a tip the server accepted (components/read/receipt.ts
  // names the id and its props).
  'read-receipt': {
    title: 'Receipt',
    load: () => import('@/components/read/sheets/Receipt'),
  },
  // Choices for a reader whose browser cannot tip from the balance.
  // (components/read/noKeyTip.ts names the id and its props; the title is
  // the button's own words.)
  'read-no-key-tip': {
    title: (props: NoKeyTipProps) =>
      props.line
        ? `Tip this line ${props.amount.display}`
        : `Tip ${props.writerFirstName} ${props.amount.display}`,
    load: () => import('@/components/read/sheets/NoKeyTip'),
  },
}

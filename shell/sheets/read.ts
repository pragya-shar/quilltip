import type { SheetDeclarations } from './types'
import type { NoKeyTipProps } from '@/components/read/noKeyTip'
import { loadReceipt } from '@/components/read/receiptLoader'

/** The read package's lazily loaded sheets. Owned by that package. */
export const sheets: SheetDeclarations = {
  // The receipt of a tip the server accepted (components/read/receipt.ts
  // names the id and its props).
  'read-receipt': {
    title: 'Receipt',
    afterSend: true,
    load: loadReceipt,
  },
  // Choices for a reader whose browser cannot tip from the balance.
  // (components/read/noKeyTip.ts names the id and its props; the title is
  // the button's own words.)
  'read-no-key-tip': {
    title: (props: NoKeyTipProps) => {
      const words = props.line
        ? 'Tip this line'
        : `Tip ${props.writerFirstName}`
      return props.amount ? `${words} ${props.amount.display}` : words
    },
    load: () => import('@/components/read/sheets/NoKeyTip'),
  },
  // A chosen line's Share sheet (components/read/shareLine.ts names the
  // id and its props). The title is `SHARE_LINE_TITLE`, written here so
  // that module stays out of the first load (scripts/read tests both).
  'read-share': {
    title: 'Share this line',
    load: () => import('@/components/read/sheets/ShareLine'),
  },
  // Tip from wallet (`WALLET_TIP_SHEET` in lib/walletTip/flag.ts; props
  // in components/read/walletTip.ts). It may hold a tip already sent, so a
  // failed load never says nothing was sent.
  'read-wallet-tip': {
    title: (props: { line: unknown } | null) =>
      props?.line ? 'Tip this line from your wallet' : 'Tip from your wallet',
    afterSend: true,
    load: () => import('@/components/read/sheets/WalletTip'),
  },
}

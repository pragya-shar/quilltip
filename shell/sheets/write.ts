import type { SheetDeclarations } from './types'

/** The write package's lazily loaded sheets. Owned by that package. */
export const sheets: SheetDeclarations = {
  // Publish, from the editor: props are the open draft's session
  // (hooks/write/usePublish.ts, PublishProps).
  'write-publish': {
    title: 'Publish',
    load: () => import('@/components/write/sheets/PublishSheet'),
  },
  'write-article-details': {
    title: 'Article details',
    load: () => import('@/components/write/sheets/ArticleDetails'),
  },
  // The wallet that turns tips on, over Publish; opened by
  // components/write/sheets/tips/registerTips.ts.
  'write-wallet': {
    title: 'Choose your wallet',
    load: () => import('@/components/write/sheets/WalletPickerSheet'),
  },
}

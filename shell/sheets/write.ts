import type { SheetDeclarations } from './types'

/** The write package's lazily loaded sheets. Owned by that package. */
export const sheets: SheetDeclarations = {
  // Publish, from the editor: props are the open draft's session
  // (hooks/write/usePublish.ts, PublishProps).
  'write-publish': {
    title: 'Publish',
    load: () => import('@/components/write/sheets/PublishSheet'),
  },
}

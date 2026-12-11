import type { SheetDeclarations } from './types'
import type { WriterShareProps } from '@/components/writer/shareSheet'

/** The writer package's lazily loaded sheets. Owned by that package. */
export const sheets: SheetDeclarations = {
  'writer-share': {
    title: ({ name }: WriterShareProps) => name,
    hideTitle: true,
    footer: true,
    load: () => import('@/components/writer/sheets/ShareWriter'),
  },
}

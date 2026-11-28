import type { SheetDeclarations } from './types'

/** The you package's lazily loaded sheets. Owned by that package. */
export const sheets: SheetDeclarations = {
  'you-profile': {
    title: 'Profile',
    load: () => import('@/components/you/sheets/Profile'),
  },
  'you-delete': {
    title: 'Delete your account?',
    load: () => import('@/components/you/sheets/DeleteAccount'),
  },
}

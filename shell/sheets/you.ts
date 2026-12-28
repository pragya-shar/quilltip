import type { SheetDeclarations } from './types'

/** The you package's lazily loaded sheets. Owned by that package. */
export const sheets: SheetDeclarations = {
  'you-profile': {
    title: 'Profile',
    load: () => import('@/components/you/sheets/Profile'),
  },
  'you-feedback': {
    title: (props) =>
      (props as { request?: string } | null)?.request === 'delete'
        ? 'Ask to delete your account'
        : 'Send feedback',
    load: () => import('@/components/you/sheets/Feedback'),
  },
  'you-passkeys': {
    title: 'Passkeys',
    load: () => import('@/components/you/sheets/Passkeys'),
  },
  'you-delete': {
    title: 'Delete your account',
    load: () => import('@/components/you/sheets/DeleteAccount'),
  },
}

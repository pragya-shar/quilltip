import { declareSheets } from '@/shell/declareLater'
import { WORDS_SHEET } from './sheetIds'

/** The one name of the list: on what opens it, and over it. */
export const WORDS_TITLE = 'Words readers tipped'

/**
 * The words readers tipped, declared by the two surfaces that open it (the
 * writer's earnings, and their own article) once their code loads, as
 * `walletSheet.ts` does.
 */
declareSheets({
  [WORDS_SHEET]: {
    title: WORDS_TITLE,
    load: () => import('./sheets/TippedWords'),
  },
})

export { WORDS_SHEET }

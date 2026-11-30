import { LATER_SHEETS, SHEET_DECLARATIONS } from './sheets'
import type { SheetDeclarations } from './sheets/types'

/**
 * Adds a package's sheet declarations once its code has loaded, so no
 * page's first load carries them (the first tip's sheet, declared by
 * shell/firstTip.ts). Each id once, never one the page already declares.
 */
export function declareSheets(sheets: SheetDeclarations) {
  for (const [id, declaration] of Object.entries(sheets)) {
    const later = LATER_SHEETS[id]
    if (SHEET_DECLARATIONS[id] || (later && later !== declaration))
      throw new Error(`A sheet "${id}" is already declared`)
    LATER_SHEETS[id] = declaration
  }
}

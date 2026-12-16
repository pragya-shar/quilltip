import { SHEET_DECLARATIONS } from './sheets'
import type { SheetDeclarations } from './sheets/types'

/**
 * Adds a package's sheet declarations once its code has loaded, so no
 * page's first load carries them (the first tip's sheet, declared by
 * shell/firstTip.ts). Each id once, never one the page already declares.
 */
export function declareSheets(sheets: SheetDeclarations) {
  for (const [id, declaration] of Object.entries(sheets)) {
    const known = SHEET_DECLARATIONS[id]
    if (known && known !== declaration)
      throw new Error(`A sheet "${id}" is already declared`)
    SHEET_DECLARATIONS[id] = declaration
  }
}

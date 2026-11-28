import type { SheetDeclarations } from '../../../shell/sheets/types'

// Stands in for shell/sheets/signin.ts in the fixture build: with
// `?signin=sheet` the fixture registers its own stand-in sheet
// (./DemoSignInSheet); the real sheet and its auth client are not built.
export const sheets: SheetDeclarations = {}

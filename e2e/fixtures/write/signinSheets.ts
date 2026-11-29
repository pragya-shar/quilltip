import type { SheetDeclarations } from '../../../shell/sheets/types'

// Stands in for shell/sheets/signin.ts in the fixture build: the fixture
// registers its own sign-in sheet (./FixtureSignInSheet), which records
// what it is opened with; the real sheet and its auth client are not built.
export const sheets: SheetDeclarations = {}

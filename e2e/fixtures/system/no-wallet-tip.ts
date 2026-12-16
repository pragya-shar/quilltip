// Stands in for the live Tip from wallet services in a fixture that renders
// the shell but never opens the wallet tip sheet. The live services bring in
// the wallet kit, which a browser build run after a server build in the same
// process cannot bundle. The sheet, if opened, reports that it could not load.
export function createLiveWalletTipServices(): never {
  throw new Error('Tip from wallet is not part of this fixture.')
}

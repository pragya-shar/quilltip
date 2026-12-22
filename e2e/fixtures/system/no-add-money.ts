// Stands in for the live Add money services in a fixture that renders the
// shell but never opens Add money. The live services bring in the wallet
// kit, which a browser build run after a server build in the same process
// cannot bundle. The sheet, if opened, reports that it could not load.
export function createLiveServices(): never {
  throw new Error('Add money is not part of the Today fixture.')
}

// The writer's wallet withdrawal (lib/pocket/live/claim.ts) builds on the
// same services; it loads with the Withdraw sheet, which these fixtures
// never open.
export function liveDeps(): never {
  throw new Error('Add money is not part of the Today fixture.')
}

export function assembleWithFee(): never {
  throw new Error('Add money is not part of the Today fixture.')
}

export function asStep(error: unknown): unknown {
  return error
}

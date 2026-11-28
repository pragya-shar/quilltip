// Stands in for the live Add money services in the Today fixture. Today never
// opens Add money, and the live services bring in the wallet kit, which this
// fixture's browser build cannot bundle after its server build. The sheet,
// if opened, reports that it could not load.
export function createLiveServices(): never {
  throw new Error('Add money is not part of the Today fixture.')
}

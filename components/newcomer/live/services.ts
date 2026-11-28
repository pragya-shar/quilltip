import {
  NewcomerError,
  detectSupport,
  type NewcomerServices,
} from '../services'

/**
 * The live services. The passkey account and the gift are built by their
 * own packages; until both are joined here, every call that needs them
 * fails as "failed" (the sheet then offers email), and the path stays off
 * in the build (`NEXT_PUBLIC_FIRST_TIP` unset), so no reader meets this.
 */
export function liveServices(): NewcomerServices {
  const notJoined = (what: string) => () =>
    Promise.reject(
      new NewcomerError('failed', new Error(`${what} is not joined yet`))
    )
  return {
    support: () => detectSupport(),
    prepare: notJoined('The passkey account'),
    createPasskey: notJoined('The passkey account'),
    openAccount: notJoined('The passkey account'),
    deviceKey: notJoined('The device key'),
    grantGift: notJoined('The gift'),
    prepareDeposit: notJoined('The gift'),
    approveDeposit: notJoined('The gift'),
    submitDeposit: notJoined('The gift'),
    registerGiftKey: notJoined('The gift'),
    preparePhone: notJoined('The gift'),
    approvePhone: notJoined('The gift'),
    submitPhone: notJoined('The gift'),
  }
}

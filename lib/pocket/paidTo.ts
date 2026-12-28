/**
 * Where money paid out to a person went, said after "Paid" or an amount: by
 * the kind of account the server names (`passkeyAccount`). A passkey account
 * has no wallet: its own address receives, and it is called "passkey
 * account" wherever it is named. While the kind is not known, neither is
 * said.
 */
export const paidTo = (passkey: boolean | null) =>
  passkey === null
    ? 'to you'
    : passkey
      ? 'to your passkey account'
      : 'to your wallet'

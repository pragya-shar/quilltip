/**
 * The proof that a browser held a gift key it renews (a granted device key
 * that ended or ends within a day): the previous device key signs this
 * message over the new key and a fresh server value
 * (`api.practiceStore.renewalChallenge`). `api.practice.grantKey` checks it
 * against the previous key before it counts the new key as a renewal
 * instead of a new phone.
 *
 * Plain text with a fixed first line, so it can never be read as a voucher
 * payload or any other message a device key signs.
 */
export const RENEWAL_HEADER = 'Quilltip gift key renewal'

export type RenewalFields = {
  /** The network passphrase. */
  passphrase: string
  /** The reader's passkey account (contract address). */
  reader: string
  /** The granted key id this browser held. */
  replaces: number
  /** The new device key, 64 lowercase hex characters. */
  newKey: string
  /** The server's challenge, 64 lowercase hex characters. */
  nonce: string
}

export function renewalMessage(f: RenewalFields): Uint8Array {
  return new TextEncoder().encode(
    [
      RENEWAL_HEADER,
      `network:${f.passphrase}`,
      `reader:${f.reader}`,
      `replaces:${f.replaces}`,
      `key:${f.newKey}`,
      `nonce:${f.nonce}`,
    ].join('\n')
  )
}

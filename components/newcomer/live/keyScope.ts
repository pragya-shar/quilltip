/** The account's key scope as `api.passkeys.myPasskey` gives it: the
 * account's address and the network passphrase of the deployment that
 * stores it. */
export type ServerKeyScope = { contractId: string; network: string }

/**
 * The scope, when it is on this build's network: the server stores the
 * network passphrase, so it is compared with the build's own passphrase
 * (`tabConfig().networkPassphrase`), never with a network name. Null for
 * no scope or another network.
 */
export function scopeOnThisNetwork(
  scope: ServerKeyScope | null | undefined,
  passphrase: string
): ServerKeyScope | null {
  return scope && scope.network === passphrase ? scope : null
}

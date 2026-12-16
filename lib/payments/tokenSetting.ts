/**
 * The token this build's Tab moves. It is the network's native asset
 * contract (XLM), whose id follows from the network passphrase, so it is
 * committed here per network, not set per deployment
 * (scripts/payments/token-setting.test.ts derives each id again from its
 * passphrase).
 *
 * `NEXT_PUBLIC_TOKEN_CONTRACT_ID` may override it, for a deployment whose
 * Tab moves another token. A value that is set must be a contract id (C
 * followed by 55 base-32 characters): `next.config.ts` stops a build with a
 * malformed one. Unset, the committed id applies.
 *
 * Either way the browser signs a balance tip only at the price the session
 * lists for exactly this id (lib/payments/signBounds.ts): any other refuses.
 * No dependency here, so the page's first load can read it.
 */

export const CONTRACT_ID_PATTERN = /^C[A-Z2-7]{55}$/

/** The native asset contract per network passphrase. */
export const NATIVE_TOKEN_BY_PASSPHRASE: Readonly<Record<string, string>> = {
  // Stellar testnet.
  'Test SDF Network ; September 2015':
    'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
  // Stellar mainnet (the network guard refuses it today).
  'Public Global Stellar Network ; September 2015':
    'CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA',
  // A local standalone network.
  'Standalone Network ; February 2017':
    'CDMLFMKMMD7MWZP3FKUBZPVHTUEDLSX4BYGYKH4GCESXYHS3IHQ4EIG4',
}

const PASSPHRASE_BY_NETWORK: Readonly<Record<string, string>> = {
  TESTNET: 'Test SDF Network ; September 2015',
  MAINNET: 'Public Global Stellar Network ; September 2015',
  LOCAL: 'Standalone Network ; February 2017',
}

export const TOKEN_SETTING_MESSAGE =
  'NEXT_PUBLIC_TOKEN_CONTRACT_ID is set but is not a contract id (C followed by 55 base-32 characters). Fix it, or unset it to use the network’s native token.'

function overrideOf(value: string | undefined): string | undefined | null {
  const id = value?.trim()
  if (!id) return undefined
  return CONTRACT_ID_PATTERN.test(id) ? id : null
}

/**
 * The token contract id for a build signing under `passphrase`: the
 * override when it is a contract id, else the network's native token.
 * Undefined when there is none: a malformed override, or a network this
 * table does not know. Then every balance tip is refused.
 */
export function tokenContractIdFor(
  passphrase: string | undefined,
  override: string | undefined
): string | undefined {
  const set = overrideOf(override)
  if (set === null) return undefined
  if (set) return set
  return passphrase ? NATIVE_TOKEN_BY_PASSPHRASE[passphrase] : undefined
}

/**
 * The same for this build, without the Stellar SDK: the passphrase it
 * names, or the one its network name implies (as `v2Config()` resolves
 * it). The signer checks again with the passphrase it signs under.
 */
export function buildTokenContractId(): string | undefined {
  const passphrase =
    process.env.NEXT_PUBLIC_NETWORK_PASSPHRASE?.trim() ||
    PASSPHRASE_BY_NETWORK[
      process.env.NEXT_PUBLIC_STELLAR_NETWORK?.trim().toUpperCase() ?? ''
    ]
  return tokenContractIdFor(
    passphrase,
    process.env.NEXT_PUBLIC_TOKEN_CONTRACT_ID
  )
}

/**
 * For next.config.ts: throws for an override that is not a contract id.
 * `isContract` is the SDK's full check (with its checksum) where the SDK
 * is loaded; the pattern alone otherwise.
 */
export function checkTokenSetting(
  env: { NEXT_PUBLIC_TOKEN_CONTRACT_ID?: string },
  isContract: (id: string) => boolean = (id) => CONTRACT_ID_PATTERN.test(id)
): void {
  const set = overrideOf(env.NEXT_PUBLIC_TOKEN_CONTRACT_ID)
  if (set === undefined || (set && isContract(set))) return
  console.error(`[payments] ${TOKEN_SETTING_MESSAGE}`)
  throw new Error(TOKEN_SETTING_MESSAGE)
}

export const FIRST_TIP_TOKEN_MESSAGE =
  'NEXT_PUBLIC_FIRST_TIP is on, but NEXT_PUBLIC_TOKEN_CONTRACT_ID names a token other than the network’s native XLM. A first tip is priced in XLM, so every first tip would be refused. Unset NEXT_PUBLIC_TOKEN_CONTRACT_ID, or turn the first tip off.'

/**
 * For next.config.ts: throws when the first-tip switch is on with a token
 * that is not the network's native XLM. The first tip's press price is
 * XLM's price, so a build moving another token would refuse every one.
 */
export function checkFirstTipToken(env: {
  NEXT_PUBLIC_FIRST_TIP?: string
  NEXT_PUBLIC_TOKEN_CONTRACT_ID?: string
  NEXT_PUBLIC_NETWORK_PASSPHRASE?: string
  NEXT_PUBLIC_STELLAR_NETWORK?: string
}): void {
  if (!env.NEXT_PUBLIC_FIRST_TIP?.trim()) return
  const override = overrideOf(env.NEXT_PUBLIC_TOKEN_CONTRACT_ID)
  if (!override) return
  const passphrase =
    env.NEXT_PUBLIC_NETWORK_PASSPHRASE?.trim() ||
    PASSPHRASE_BY_NETWORK[
      env.NEXT_PUBLIC_STELLAR_NETWORK?.trim().toUpperCase() ?? ''
    ]
  if (passphrase && override === NATIVE_TOKEN_BY_PASSPHRASE[passphrase]) return
  console.error(`[newcomer] ${FIRST_TIP_TOKEN_MESSAGE}`)
  throw new Error(FIRST_TIP_TOKEN_MESSAGE)
}

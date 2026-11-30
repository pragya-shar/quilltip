/**
 * The token this build's Tab moves: `NEXT_PUBLIC_TOKEN_CONTRACT_ID`, a
 * Stellar contract id (C followed by 55 base-32 characters). Public
 * configuration, set per deployment; testnet's value is the native XLM
 * asset contract on Stellar testnet.
 *
 * The browser signs a balance tip only at the price of this token
 * (lib/payments/signBounds.ts). A build with tips on
 * (`NEXT_PUBLIC_TAB_CONTRACT_ID` set) and this unset or malformed stops in
 * `next.config.ts`: it never reaches a reader. In the browser a missing or
 * malformed value reads as none, and every balance tip is refused before it
 * is signed.
 */

export const CONTRACT_ID_PATTERN = /^C[A-Z2-7]{55}$/

export const TOKEN_SETTING_MESSAGE =
  'NEXT_PUBLIC_TOKEN_CONTRACT_ID must name the token contract the Tab moves (a C… contract id, the backend’s TOKEN_CONTRACT_ID) whenever NEXT_PUBLIC_TAB_CONTRACT_ID is set. Without it every balance tip is refused before it is signed.'

/** The configured token contract id, or undefined when unset or malformed. */
export function tokenContractIdOf(
  value: string | undefined
): string | undefined {
  const id = value?.trim()
  return id && CONTRACT_ID_PATTERN.test(id) ? id : undefined
}

/** For next.config.ts: throws when tips are on and the token is not set. */
export function checkTokenSetting(env: {
  NEXT_PUBLIC_TAB_CONTRACT_ID?: string
  NEXT_PUBLIC_TOKEN_CONTRACT_ID?: string
}): void {
  if (!env.NEXT_PUBLIC_TAB_CONTRACT_ID?.trim()) return
  if (tokenContractIdOf(env.NEXT_PUBLIC_TOKEN_CONTRACT_ID)) return
  console.error(`[payments] ${TOKEN_SETTING_MESSAGE}`)
  throw new Error(TOKEN_SETTING_MESSAGE)
}

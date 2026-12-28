import type { BalanceView } from '@/lib/pocket/types'

/** The state of the account, wherever it is named. */
export const TIPPING_STOPPED = 'Tipping is on hold'

/** The figure's label then: where the money is, not that it can be tipped. */
export const STOPPED_LABEL = 'In your balance'

/** Why, and the press where there is something to do. Nothing here says the
 * money is safe: another passkey may still act on Stellar testnet. */
export function stoppedWords({
  mode,
  cause,
}: NonNullable<BalanceView['backupClosed']>): {
  body: string
  label: string | null
} {
  if (cause === 'removal')
    return mode === 'act'
      ? {
          body: 'Finish removing the passkey to tip again.',
          label: 'Finish removing it',
        }
      : {
          body: 'A passkey is being removed. Quilltip finishes this by itself.',
          label: null,
        }
  return mode === 'act'
    ? {
        body: 'A passkey of this account changed outside Quilltip. Check it to tip again.',
        label: 'Check your passkeys',
      }
    : {
        body: 'Quilltip is checking the passkeys of this account. This finishes by itself.',
        label: null,
      }
}

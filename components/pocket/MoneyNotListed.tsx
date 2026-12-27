'use client'

import { usePocketSource } from '@/lib/pocket/source'

/** Moves of a person's own money that no record lists yet: added from their
 * wallet, and withdrawn from their balance. */
const NOT_RECORDED = ['added', 'withdrawn']

/** A source that does not say: a wallet account. */
const walletAccount = () => false

/**
 * The one line for the money that "Money in and out" leaves out, for an
 * account a wallet funds: a balance withdrawn to zero has no row that says
 * so. A passkey account, which no wallet can fund, never reads it, nor does
 * anyone before the account is known.
 *
 * `drawn` is the kinds the list has words for. Once it draws one of these
 * two, the line is gone, so no row ever stands beside a line that says such
 * money is not listed.
 */
export function MoneyNotListed({ drawn }: { drawn: readonly string[] }) {
  const usePasskeyAccount = usePocketSource().usePasskeyAccount ?? walletAccount
  const passkey = usePasskeyAccount()
  if (passkey !== false || NOT_RECORDED.some((kind) => drawn.includes(kind)))
    return null
  return (
    <p className="qt-pocket__fine">
      Money you add from your wallet, or withdraw from your balance, is not
      listed here yet.
    </p>
  )
}

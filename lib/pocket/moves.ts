import type { AmountAsset } from '@/lib/tokens/exact'

/**
 * A move of a person's own money that is not a tip, as the server lists it
 * (`earnings.mine`, `moves`): only from a record of a transaction that the
 * ledger shows. `kind` is open: a server newer than this page can list one
 * that has no words here, and it is not drawn.
 */
export type MoneyMove = {
  id: string
  /** `practice`: practice money given to their balance. `earnings`: their
   * earnings, paid out to their wallet or passkey account. `added` and
   * `withdrawn`: their own money, from their wallet into their balance and
   * back out. */
  kind: 'practice' | 'earnings' | 'added' | 'withdrawn' | (string & {})
  /** Exact, in `token`. */
  baseUnits: string
  token: AmountAsset
  /** The dollars practice money was given as; null for a move that was
   * never stated in dollars. */
  cents: number | null
  /** When its ledger closed; null where that is not known any more. */
  at: number | null
  txHash: string
  /** Earnings: the kind of account this payment went to, whatever account
   * the person has now. Absent where the server does not say. */
  to?: 'wallet' | 'passkey'
}

/** The newest moves, newest first, and whether older ones are left out.
 * `unlisted`: the server compared the balance with its records, and money
 * came in that none of them explains; null while it cannot tell.
 * `earningsTo`: the one kind of account that all earnings paid out so far
 * went to; null where they went to both, or where that is not known. Absent
 * from a server that does not say. */
export type MoneyMoves = {
  newest: MoneyMove[]
  more: boolean
  unlisted?: boolean | null
  earningsTo?: 'wallet' | 'passkey' | null
}

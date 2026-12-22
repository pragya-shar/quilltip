/** What `Tab.withdraw` pays: the balance less unspent practice money. */
export function withdrawAmount(balance: { confirmed: string; gift?: string }): {
  amount: string
  stays: string
} {
  const confirmed = BigInt(balance.confirmed)
  const gift = BigInt(balance.gift ?? '0')
  const stays = gift < confirmed ? gift : confirmed
  const amount = confirmed - stays
  return {
    amount: (amount > BigInt(0) ? amount : BigInt(0)).toString(),
    stays: (stays > BigInt(0) ? stays : BigInt(0)).toString(),
  }
}

/** A closing balance with only practice money in it: the tips sent before
 * the start settled, and used the last of the reader's own. */
export const ONLY_PRACTICE_LEFT =
  'Nothing of your own is left to withdraw, only practice money.'

/** The same, with no practice money either. */
export const NOTHING_LEFT = 'Nothing is left in your balance to withdraw.'

/**
 * What to say of a closing balance that holds nothing of the reader's own;
 * null when some of it is, or may be (an answer without the gift).
 */
export function nothingOwnWords(
  balance: Parameters<typeof withdrawAmount>[0]
): string | null {
  const { amount, stays } = withdrawAmount(balance)
  if (amount !== '0') return null
  return stays === '0' ? NOTHING_LEFT : ONLY_PRACTICE_LEFT
}

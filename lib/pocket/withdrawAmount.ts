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

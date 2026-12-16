/**
 * The wallet used to turn tips on, as sign-out needs it: a way to end its
 * connection when one was made, without loading the wallet code to find
 * out. Set by the registrar when it loads.
 */
let disconnect: (() => Promise<void>) | null = null

export function setTipsWalletDisconnect(end: () => Promise<void>) {
  disconnect = end
}

/** Ends the connection if one was made in this page, and forgets the
 * wallet kit's keys in this browser. */
export async function endTipsWallet(): Promise<void> {
  const end = disconnect
  disconnect = null
  if (end) await end().catch(() => {})
  const { forgetAllRememberedWallets } =
    await import('@/lib/wallet/remembered-wallet')
  try {
    forgetAllRememberedWallets(localStorage)
  } catch {
    // Storage blocked: nothing kept to remove.
  }
}

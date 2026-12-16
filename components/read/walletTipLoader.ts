import type { ConvexReactClient } from 'convex/react'
import type { WalletTipServices } from '@/lib/walletTip/services'

/**
 * The live wallet tip services, loaded with the sheet: the wallet kit and
 * the Stellar client never reach a first load. A fixture replaces this
 * module with an emulated wallet and chain.
 */
export async function loadWalletTipServices(
  convex: ConvexReactClient | null
): Promise<WalletTipServices> {
  if (!convex) throw new Error('No backend client on this page')
  const { createLiveWalletTipServices } = await import('@/lib/walletTip/live')
  return createLiveWalletTipServices(convex)
}

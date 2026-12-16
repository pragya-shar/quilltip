/**
 * A wallet tip this browser saw verified, told once to whoever draws the
 * article (the tip bar marks its line). The sheet's run and the tip bar's
 * own watch may both see it; each request is told once. No dependencies.
 */
import type { PendingLine } from './pending'

export type WalletTipSent = {
  requestId: string
  articleId: string
  amountCents: number
  line: PendingLine | null
}

const told = new Set<string>()
const listeners = new Set<(sent: WalletTipSent) => void>()

export function announceWalletTipSent(sent: WalletTipSent): void {
  if (told.has(sent.requestId)) return
  told.add(sent.requestId)
  listeners.forEach((listener) => listener(sent))
}

export function onWalletTipSent(
  listener: (sent: WalletTipSent) => void
): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

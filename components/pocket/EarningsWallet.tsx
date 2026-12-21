'use client'

import { Button } from '@/system/components/Button'
import { sheetStack } from '@/shell/sheetStack'
import { warmSheet } from '@/shell/sheets/preload'
import {
  earningsGoTo,
  earningsWalletAction,
  earningsWalletState,
} from '@/lib/pocket/earningsWallet'
import { WALLET_SHEET } from './walletSheet'

/**
 * Where a writer's earnings go, under "Your earnings": the confirmed
 * wallet with Change wallet, or, with none, one line and Confirm your
 * earnings wallet. Both open the earnings wallet sheet. Nothing for a
 * passkey account (its own address receives) or while the account is not
 * known.
 */
export function EarningsWallet({
  address,
  passkey,
}: {
  /** The writer's verified address on this network; null with none,
   * undefined while it loads. */
  address: string | null | undefined
  /** A passkey account; null while not known. */
  passkey: boolean | null
}) {
  if (address === undefined) return null
  const state = earningsWalletState({ userId: 'signed-in', address }, passkey)
  const line = earningsGoTo(state)
  const action = earningsWalletAction(state)
  if (!line || !action) return null
  return (
    <div className="qt-pocket__wallet">
      <p className="qt-pocket__plain">{line}</p>
      <Button
        variant={state.kind === 'none' ? 'primary' : 'secondary'}
        size={state.kind === 'none' ? 'l' : 'm'}
        block={state.kind === 'none'}
        {...warmSheet(WALLET_SHEET)}
        onClick={() => sheetStack.open(WALLET_SHEET, { from: 'pocket' })}
      >
        {action}
      </Button>
    </div>
  )
}

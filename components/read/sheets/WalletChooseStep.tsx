'use client'

import { useState } from 'react'
import { WalletChoice } from '@/components/pocket/money/WalletChoice'
import type { WalletRow } from '@/lib/walletTip/services'
import { phoneNoteOf } from '@/lib/walletTip/rows'
import { WORDS } from '@/lib/walletTip/words'
import type { WithoutWallet } from '../walletTip'
import { NoWalletHelp } from './NoWalletHelp'

/**
 * The wallet choice of the wallet tip sheet. On a phone it says which
 * wallets work here, and "No wallet on this phone?" opens a short help:
 * what a Stellar wallet is, the wallets that open in this browser, and the
 * tip without a wallet (a passkey) where the bar offers it. One action
 * each, and Back.
 */
export function WalletChooseStep({
  load,
  onChoose,
  pendingId,
  withoutWallet,
  close,
}: {
  load: () => Promise<WalletRow[]>
  onChoose: (row: WalletRow) => void
  pendingId: string | null
  withoutWallet: WithoutWallet | null
  close: () => void
}) {
  const [help, setHelp] = useState(false)
  if (!help)
    return (
      <WalletChoice
        title={WORDS.choose}
        load={load}
        onChoose={onChoose}
        onNoWallet={() => setHelp(true)}
        pendingId={pendingId}
        note={WORDS.chooseNote}
        phoneNote={phoneNoteOf}
      />
    )
  return (
    <NoWalletHelp
      load={load}
      onChoose={onChoose}
      pendingId={pendingId}
      withoutWallet={withoutWallet}
      onBack={() => setHelp(false)}
      close={close}
    />
  )
}

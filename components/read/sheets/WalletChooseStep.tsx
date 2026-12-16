'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { WalletChoice } from '@/components/pocket/money/WalletChoice'
import { passkeysSupported } from '@/lib/passkey/support'
import type { WalletRow } from '@/lib/walletTip/services'
import { phoneNoteOf } from '@/lib/walletTip/rows'
import { WORDS } from '@/lib/walletTip/words'
import type { WithoutWallet } from '../walletTip'
import { NoWalletHelp } from './NoWalletHelp'
import type { PasskeyHere, Shown } from './PasskeyHere'

type Here = typeof PasskeyHere

/**
 * The wallet choice of the wallet tip sheet. On a phone it says which
 * wallets work here, and "No wallet on this phone?" opens a short help:
 * the tip without a wallet (a passkey) where the bar offers it, what a
 * Stellar wallet is, and the wallets that open in this browser. One action
 * each, and Back. The help shows the rows the choice read, at once.
 *
 * The passkey part (the first tip's sentences and flow) loads while the
 * choice is shown, apart from the sheet, so the article's first load does
 * not grow; the help opens once it is there, so nothing in it comes late.
 */
export function WalletChooseStep({
  load,
  onChoose,
  pendingId,
  withoutWallet,
  shown,
  close,
}: {
  load: () => Promise<WalletRow[]>
  onChoose: (row: WalletRow) => void
  pendingId: string | null
  withoutWallet: WithoutWallet | null
  shown: Shown
  close: () => void
}) {
  const [help, setHelp] = useState(false)
  // A passkey only where this browser can make one: elsewhere the first
  // tip could not start, so it is not offered here.
  const [passkey] = useState(() =>
    withoutWallet && passkeysSupported() ? withoutWallet : null
  )
  const [here, setHere] = useState<Here | null>(null)
  const loading = useRef<Promise<Here | null> | null>(null)
  const loadHere = useCallback(() => {
    loading.current ??= import('./PasskeyHere').then(
      (part) => part.PasskeyHere,
      () => null
    )
    return loading.current
  }, [])
  useEffect(() => {
    if (passkey) loadHere().then((part) => setHere(() => part))
  }, [passkey, loadHere])
  const openHelp = () => {
    if (!passkey) return setHelp(true)
    loadHere().then((part) => {
      setHere(() => part)
      setHelp(true)
    })
  }
  const read = useRef<WalletRow[] | null>(null)
  const loadOnce = useCallback(
    () =>
      read.current
        ? Promise.resolve(read.current)
        : load().then((rows) => (read.current = rows)),
    [load]
  )
  if (!help)
    return (
      <WalletChoice
        title={WORDS.choose}
        load={loadOnce}
        onChoose={onChoose}
        onNoWallet={openHelp}
        pendingId={pendingId}
        note={WORDS.chooseNote}
        phoneNote={phoneNoteOf}
      />
    )
  return (
    <NoWalletHelp
      load={loadOnce}
      known={read.current}
      onChoose={onChoose}
      pendingId={pendingId}
      passkey={passkey && here ? { withoutWallet: passkey, Here: here } : null}
      shown={shown}
      onBack={() => setHelp(false)}
      close={close}
    />
  )
}

'use client'

import { useEffect, useRef, useState } from 'react'
import { Button } from '@/system/components/Button'
import { Spinner } from '@/system/components/Spinner'
import { passkeysSupported } from '@/lib/passkey/support'
import type { WalletRow } from '@/lib/walletTip/services'
import { WORDS } from '@/lib/walletTip/words'
import type { WithoutWallet } from '../walletTip'

/**
 * "No wallet on this phone?" in the wallet tip sheet: what a Stellar
 * wallet is, the wallets that open in this browser with nothing to install
 * (one Connect each), the tip without a wallet where the bar offers it and
 * this browser can make a passkey, and Back to the full choice. Never a dead end.
 */
export function NoWalletHelp({
  load,
  onChoose,
  pendingId,
  withoutWallet,
  onBack,
  close,
}: {
  load: () => Promise<WalletRow[]>
  onChoose: (row: WalletRow) => void
  pendingId: string | null
  withoutWallet: WithoutWallet | null
  onBack: () => void
  close: () => void
}) {
  const [rows, setRows] = useState<WalletRow[] | null>(null)
  // A passkey only where this browser can make one: elsewhere the first
  // tip could not start, so it is not offered here.
  const [passkey] = useState(() =>
    withoutWallet && passkeysSupported() ? withoutWallet : null
  )
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    let alive = true
    load()
      .then((all) => alive && setRows(all))
      .catch(() => alive && setRows([]))
    return () => {
      alive = false
    }
  }, [load])
  useEffect(() => {
    heading.current?.focus({ preventScroll: true })
  }, [])
  // The wallets that need nothing on this phone: they open in a window.
  const web = rows?.filter((r) => r.access === 'web') ?? []
  return (
    <div className="qt-add__wallets" data-wallet-help="">
      <h3 className="qt-add__heading" ref={heading} tabIndex={-1}>
        {WORDS.noWalletHeading}
      </h3>
      <p className="qt-add__body">{WORDS.whatIsAWallet}</p>
      {rows === null ? (
        <p className="qt-add__body qt-add__status">
          <Spinner /> Checking your wallet.
        </p>
      ) : web.length === 0 ? (
        <p className="qt-add__fine">{WORDS.noWebWallets}</p>
      ) : (
        <>
          <p className="qt-add__fine">{WORDS.webWallets}</p>
          <ul className="qt-add__rows">
            {web.map((row) => (
              <li key={row.id}>
                <button
                  type="button"
                  className="qt-add__wallet"
                  aria-busy={pendingId === row.id || undefined}
                  disabled={pendingId !== null && pendingId !== row.id}
                  onClick={() => pendingId === null && onChoose(row)}
                >
                  <span className="qt-add__wallet-mark" aria-hidden="true">
                    {row.name.charAt(0)}
                  </span>
                  <span className="qt-add__wallet-text">
                    <span className="qt-add__wallet-name">{row.name}</span>
                    <span className="qt-add__wallet-how">{row.howToUse}</span>
                  </span>
                  <span className="qt-add__wallet-go">
                    {pendingId === row.id ? <Spinner /> : 'Connect'}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      {passkey ? (
        <>
          <Button
            variant="primary"
            block
            data-wallet-help-passkey=""
            disabled={pendingId !== null}
            onClick={() => {
              close()
              passkey.start()
            }}
          >
            {WORDS.withPasskey(passkey.amountDisplay)}
          </Button>
          <p className="qt-add__fine">{WORDS.withPasskeyFine}</p>
        </>
      ) : null}
      <Button variant="quiet" disabled={pendingId !== null} onClick={onBack}>
        {WORDS.back}
      </Button>
    </div>
  )
}

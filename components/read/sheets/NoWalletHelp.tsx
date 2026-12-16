'use client'

import { useEffect, useRef, useState } from 'react'
import { Button } from '@/system/components/Button'
import { Spinner } from '@/system/components/Spinner'
import type { WalletRow } from '@/lib/walletTip/services'
import { siteLineOf } from '@/lib/walletTip/rows'
import { WORDS } from '@/lib/walletTip/words'
import type { WithoutWallet } from '../walletTip'
import type { PasskeyHere, Shown } from './PasskeyHere'

/**
 * "No wallet on this phone?" in the wallet tip sheet. First the tip
 * without a wallet, where the bar offers it and this browser can make a
 * passkey: the first tip's own start, one press. Then what a Stellar
 * wallet is and the wallets that open in this browser with nothing to
 * install (one Connect each), and Back to the full choice, beside the
 * heading. Never a dead end.
 *
 * The rows the choice already read are shown at once (`known`); read
 * again, their place is held, so Back does not move when they come.
 */
export function NoWalletHelp({
  load,
  known,
  onChoose,
  pendingId,
  passkey,
  shown,
  onBack,
  close,
}: {
  load: () => Promise<WalletRow[]>
  /** The rows the wallet choice read, when it has read them. */
  known: WalletRow[] | null
  onChoose: (row: WalletRow) => void
  pendingId: string | null
  /** The tip without a wallet, where it is offered, and its loaded part. */
  passkey: { withoutWallet: WithoutWallet; Here: typeof PasskeyHere } | null
  shown: Shown
  onBack: () => void
  close: () => void
}) {
  const [rows, setRows] = useState<WalletRow[] | null>(known)
  // While the passkey prompt is up no wallet and no Back: one tip at a time
  // (the prompt's own Cancel, or closing the sheet, is the way out).
  const [promptUp, setPromptUp] = useState(false)
  const locked = pendingId !== null || promptUp
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    if (known) return
    let alive = true
    load()
      .then((all) => alive && setRows(all))
      .catch(() => alive && setRows([]))
    return () => {
      alive = false
    }
  }, [load, known])
  useEffect(() => {
    heading.current?.focus({ preventScroll: true })
  }, [])
  // The wallets that need nothing on this phone: they open in a window.
  const web = rows?.filter((r) => r.access === 'web') ?? []
  return (
    <div className="qt-add__wallets qt-add__help" data-wallet-help="">
      {/* Back beside the heading: on screen with the first action. */}
      <div className="qt-add__help-head">
        <h3 className="qt-add__heading" ref={heading} tabIndex={-1}>
          {WORDS.noWalletHeading}
        </h3>
        <Button variant="quiet" disabled={locked} onClick={onBack}>
          {WORDS.back}
        </Button>
      </div>
      {passkey ? (
        <passkey.Here
          withoutWallet={passkey.withoutWallet}
          shown={shown}
          disabled={pendingId !== null}
          close={close}
          onPrompt={setPromptUp}
        />
      ) : null}
      <p className="qt-add__body">
        {WORDS.whatIsAWallet}{' '}
        {rows !== null && web.length === 0
          ? WORDS.noWebWallets
          : WORDS.webWallets}
      </p>
      {rows === null ? (
        // Two rows' place, held while they are read: nothing under them
        // moves when they come.
        <div className="qt-add__rows-wait" aria-busy="true">
          <Spinner />
        </div>
      ) : web.length > 0 ? (
        <ul className="qt-add__rows">
          {web.map((row) => (
            <li key={row.id}>
              <button
                type="button"
                className="qt-add__wallet"
                aria-busy={pendingId === row.id || undefined}
                disabled={
                  promptUp || (pendingId !== null && pendingId !== row.id)
                }
                onClick={() => !locked && onChoose(row)}
              >
                <span className="qt-add__wallet-mark" aria-hidden="true">
                  {row.name.charAt(0)}
                </span>
                <span className="qt-add__wallet-text">
                  <span className="qt-add__wallet-name">{row.name}</span>
                  <span className="qt-add__wallet-how">{siteLineOf(row)}</span>
                </span>
                <span className="qt-add__wallet-go">
                  {pendingId === row.id ? <Spinner /> : 'Connect'}
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}

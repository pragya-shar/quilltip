'use client'

import { useEffect, useRef, useState } from 'react'
import { Notice } from '@/system/components/Notice'
import { Spinner } from '@/system/components/Spinner'
import type { SheetBodyProps } from '@/shell/sheets/types'
import { wallet } from '@/lib/stellar/v2/wallet-kit'
import { walletPicker } from '@/lib/stellar/v2/wallet-picker'
import { useSettlingPresses } from '@/hooks/write/useSettlingPresses'
import { settleChosen } from './tips/pickerChoice'
import type { WalletOption } from '@/lib/stellar/v2/wallet'

function siteOf(url: string) {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}

/** Wallets the writer can use here first: installed, then web wallets. */
export function orderWallets(options: WalletOption[]) {
  return {
    usable: [
      ...options.filter((o) => o.access === 'installed'),
      ...options.filter((o) => o.access === 'web'),
    ],
    install: options.filter((o) => o.access === 'not-installed'),
    unavailable: options.filter((o) => o.access === 'unavailable'),
  }
}

/**
 * Choosing the wallet that turns tips on: Quilltip's own list of the
 * wallet kit's options, so it works by keyboard. It opens on the first
 * wallet the writer can use here; wallets to install are links that leave
 * Quilltip; a wallet's own window is its own. Phone wallets (WalletConnect)
 * are not offered here yet. Closing it chooses nothing.
 */
export default function WalletPickerSheet({ close }: SheetBodyProps) {
  const [options, setOptions] = useState<WalletOption[] | null>(null)
  const [pending, setPending] = useState<WalletOption | null>(null)
  const settled = useRef(false)
  const first = useRef<HTMLButtonElement>(null)
  // Opened under the finger that pressed Turn on tips: its second tap never
  // chooses a wallet.
  const settle = useSettlingPresses<HTMLDivElement>(
    options ? 'list' : 'loading'
  )

  // The list arrives after the sheet opened: focus moves to the first
  // wallet the writer can use (never an install link or a row that
  // cannot work here).
  useEffect(() => {
    if (options) first.current?.focus()
  }, [options])

  useEffect(() => {
    let live = true
    wallet
      .listWallets()
      .then((list) => live && setOptions(list))
      .catch((error) => {
        settled.current = true
        walletPicker.reject(error)
        close()
      })
    return () => {
      live = false
    }
  }, [close])

  // Closed without a choice (Escape, Close): nothing is chosen.
  useEffect(
    () => () => {
      if (!settled.current && walletPicker.isOpen()) walletPicker.cancel()
    },
    []
  )

  const choose = async (option: WalletOption) => {
    if (pending) return
    setPending(option)
    try {
      const connection = await wallet.connect({ walletId: option.id })
      settled.current = true
      // Closed while the wallet answered: its connection goes.
      await settleChosen(connection)
    } catch (error) {
      settled.current = true
      walletPicker.reject(error)
    }
    close()
  }

  if (!options)
    return (
      <div className="qt-write-wallets" aria-busy="true" ref={settle}>
        <Spinner />
      </div>
    )

  const { usable, install, unavailable } = orderWallets(options)
  return (
    <div className="qt-write-wallets" ref={settle}>
      <p className="qt-write-wallets__lead">
        Use the wallet that holds your receiving address. It asks you to approve
        one request.
      </p>
      {usable.length ? (
        <ul className="qt-write-wallets__list" aria-label="Wallets you can use">
          {usable.map((option, i) => (
            <li key={option.id}>
              <button
                type="button"
                className="qt-row"
                data-interactive=""
                ref={i === 0 ? first : undefined}
                aria-busy={pending?.id === option.id || undefined}
                onClick={() => void choose(option)}
              >
                <span className="qt-row__main">
                  <span className="qt-row__title">{option.name}</span>
                  <span className="qt-row__subtitle">
                    {pending?.id === option.id
                      ? `Approve the request in ${option.name}.`
                      : option.access === 'web'
                        ? `Opens ${siteOf(option.webUrl ?? option.url)} in a new window`
                        : 'Installed'}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <Notice tone="info">
          No wallet you can use is installed in this browser. Install one below,
          then try again.
        </Notice>
      )}
      {install.length ? (
        <ul className="qt-write-wallets__list" aria-label="Wallets to install">
          {install.map((option) => (
            <li key={option.id}>
              <a
                className="qt-row"
                data-interactive=""
                href={option.url}
                target="_blank"
                rel="noopener noreferrer"
              >
                <span className="qt-row__main">
                  <span className="qt-row__title">Install {option.name}</span>
                  <span className="qt-row__subtitle">
                    Opens {siteOf(option.url)}. Leaves Quilltip.
                  </span>
                </span>
              </a>
            </li>
          ))}
        </ul>
      ) : null}
      {unavailable.length ? (
        <ul className="qt-write-wallets__list" aria-label="Not usable here">
          {unavailable.map((option) => (
            <li key={option.id} className="qt-row">
              <span className="qt-row__main">
                <span className="qt-row__title">{option.name}</span>
                <span className="qt-row__subtitle">
                  {option.unavailableReason ?? 'Cannot be used on this page.'}
                </span>
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}

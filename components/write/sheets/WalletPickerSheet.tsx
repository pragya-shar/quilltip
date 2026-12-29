'use client'

import { useEffect, useRef, useState } from 'react'
import { Button } from '@/system/components/Button'
import { Notice } from '@/system/components/Notice'
import { Spinner } from '@/system/components/Spinner'
import type { SheetBodyProps } from '@/shell/sheets/types'
import { walletPicker } from '@/lib/stellar/v2/wallet-picker'
import { useFreshAction } from '@/hooks/addMoney/useFreshAction'
import { useSettlingPresses } from '@/hooks/write/useSettlingPresses'
import {
  noUsableWallet,
  setNoUsableWallet,
  settleChosen,
} from './tips/pickerChoice'
import type { WalletAdapter, WalletOption } from '@/lib/stellar/v2/wallet'
import { WalletError } from '@/lib/stellar/v2/wallet-errors'

function siteOf(url: string) {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}

/** The wallets shown: only those that work here, installed first, then
 * web wallets; and wallets to install, where one can be (a browser
 * extension cannot be installed on a phone). A wallet that cannot work on
 * this page is not offered at all. */
export function orderWallets(
  options: WalletOption[],
  { canInstallExtensions }: { canInstallExtensions: boolean }
) {
  return {
    usable: [
      ...options.filter((o) => o.access === 'installed'),
      ...options.filter((o) => o.access === 'web'),
    ],
    install: options.filter(
      (o) =>
        o.access === 'not-installed' &&
        (o.kind !== 'extension' || canInstallExtensions)
    ),
  }
}

/** A phone or tablet: browser extensions cannot be installed there. */
const touchOnly = () =>
  typeof window !== 'undefined' &&
  window.matchMedia('(hover: none) and (pointer: coarse)').matches

/** What the picker says when it closes with no wallet to choose. */
const noWallet = () =>
  new WalletError('no-wallet', 'No wallet that works here is in this browser')

/**
 * Choosing the wallet that turns tips on: Quilltip's own list of the
 * wallet kit's options, so it works by keyboard. It opens on the first
 * wallet the writer can use here; wallets to install are links that leave
 * Quilltip; a wallet's own window is its own. Phone wallets (WalletConnect)
 * are not offered here yet. Closing it chooses nothing.
 */
/** What opens the picker hands it: the wallet kit, which the request that
 * opened it has already loaded (this sheet's own code never loads it). */
export type WalletPickerProps = {
  kit: Pick<WalletAdapter, 'listWallets' | 'connect' | 'disconnect'>
}

export default function WalletPickerSheet({
  close,
  props,
}: SheetBodyProps<WalletPickerProps>) {
  const { kit } = props
  const [options, setOptions] = useState<WalletOption[] | null>(null)
  const [pending, setPending] = useState<WalletOption | null>(null)
  const settled = useRef(false)
  const first = useRef<HTMLButtonElement>(null)
  // Opened under the finger that pressed Turn on tips: its second tap never
  // chooses a wallet.
  const settle = useSettlingPresses<HTMLDivElement>(
    options ? 'list' : 'loading'
  )
  const ordered = options
    ? orderWallets(options, { canInstallExtensions: !touchOnly() })
    : null
  // A slow list comes by itself, long after that press: a press that was on
  // its way then opens no wallet. Only the wallets' rows: the install links
  // and Not now are not held.
  const fresh = useFreshAction<HTMLUListElement>(
    ordered ? `wallets|${ordered.usable.map((o) => o.id).join(',')}` : null
  )

  // The list arrives after the sheet opened: focus moves to the first
  // wallet the writer can use (never an install link or a row that
  // cannot work here). Only while the sheet is open and holds focus: a
  // list that arrives after Escape would otherwise take focus into a
  // closing sheet, and focus would drop to the page when it goes.
  useEffect(() => {
    if (!options) return
    const dialog = first.current?.closest('dialog')
    if (
      dialog?.open &&
      dialog.dataset.closing === undefined &&
      dialog.contains(document.activeElement)
    )
      first.current?.focus()
    setNoUsableWallet(
      orderWallets(options, { canInstallExtensions: !touchOnly() }).usable
        .length === 0
    )
  }, [options])

  useEffect(() => {
    let live = true
    kit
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
  }, [close, kit])

  // Closed without a choice (Escape, Close, Not now): nothing is chosen.
  // With no wallet that works here, the step is told so (registerTips
  // reads `noUsableWallet` when this sheet closes).
  useEffect(
    () => () => {
      if (settled.current || !walletPicker.isOpen()) return
      if (noUsableWallet()) walletPicker.reject(noWallet())
      else walletPicker.cancel()
    },
    []
  )

  const choose = async (option: WalletOption) => {
    if (pending) return
    setPending(option)
    try {
      const connection = await kit.connect({ walletId: option.id })
      settled.current = true
      // Closed while the wallet answered: its connection goes.
      await settleChosen(connection, () => kit.disconnect())
    } catch (error) {
      settled.current = true
      walletPicker.reject(error)
    }
    close()
  }

  if (!ordered)
    return (
      <div className="qt-write-wallets" aria-busy="true" ref={settle}>
        <Spinner />
      </div>
    )

  const { usable, install } = ordered
  return (
    <div className="qt-write-wallets" ref={settle}>
      <p className="qt-write-wallets__lead">
        Use the wallet that holds your receiving address. It asks you to approve
        one request.
      </p>
      {usable.length ? (
        <ul
          className="qt-write-wallets__list"
          aria-label="Wallets you can use"
          ref={fresh}
        >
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
          No wallet that can turn tips on works in this browser.
          {install.length ? ' Install one below, then try again.' : ''} Your
          article is published either way.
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
      {usable.length ? null : (
        <Button variant="secondary" block onClick={close}>
          Not now
        </Button>
      )}
    </div>
  )
}

'use client'

import type { RefObject } from 'react'
import { useFreshAction } from '@/hooks/addMoney/useFreshAction'
import type { WalletOption } from '@/lib/stellar/v2/wallet'

/** The site a link leaves for, as the picker names it. */
export function siteOf(url: string) {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}

/**
 * One wallet the writer can use. A slow list comes by itself, long after the
 * press that opened the picker: a press that was on its way then opens no
 * wallet. The hold is the row's own: a row that comes later, or moves to
 * another place in the list, is held, and a row already read in its place
 * is not held again. The install links and Not now are never held.
 */
export function WalletChoice({
  option,
  place,
  waiting,
  choose,
  button,
}: {
  option: WalletOption
  place: number
  waiting: boolean
  choose: (option: WalletOption) => Promise<void>
  button: RefObject<HTMLButtonElement | null> | undefined
}) {
  const fresh = useFreshAction<HTMLLIElement>(`wallet|${option.id}|${place}`)
  return (
    <li ref={fresh}>
      <button
        type="button"
        className="qt-row"
        data-interactive=""
        ref={button}
        aria-busy={waiting || undefined}
        onClick={() => void choose(option)}
      >
        <span className="qt-row__main">
          <span className="qt-row__title">{option.name}</span>
          <span className="qt-row__subtitle">
            {waiting
              ? `Approve the request in ${option.name}.`
              : option.access === 'web'
                ? `Opens ${siteOf(option.webUrl ?? option.url)} in a new window`
                : 'Installed'}
          </span>
        </span>
      </button>
    </li>
  )
}

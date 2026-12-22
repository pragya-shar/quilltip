'use client'

import type { ReactNode } from 'react'
import { AppLink } from '@/system/components/AppLink'
import { sheetStack } from '@/shell/sheetStack'
import { warmSheet } from '@/shell/sheets/preload'
import { ADD_MONEY_SHEET } from '../sheetIds'
import type { AddMoneyProps } from '../sheets/AddMoney'

/**
 * "Add testnet money": a press opens the Add money sheet over what the
 * reader is doing (the shell declares it, so it opens before the balance's
 * code has loaded). The balance and its sheets load only with script, so a
 * press never follows the link: `/pocket` is a plain fallback address (for
 * copying the link or its preview), and nothing prefetches it, as with the
 * other in-app link of the balance.
 */
export function AddMoneyLink({
  children,
  variant = 'secondary',
  practice,
}: {
  children: ReactNode
  /** `quiet`: one line under a writer's earnings, not a call to act. */
  variant?: 'secondary' | 'quiet'
  /** The practice money in the balance, in the dollars the page states. */
  practice?: string
}) {
  return (
    <AppLink
      href="/pocket"
      prefetch={false}
      className="qt-button"
      data-variant={variant}
      data-size="m"
      {...warmSheet(ADD_MONEY_SHEET)}
      onClick={(event) => {
        event.preventDefault()
        sheetStack.open(
          ADD_MONEY_SHEET,
          practice ? ({ practice } satisfies AddMoneyProps) : undefined
        )
      }}
    >
      <span className="qt-button__label">{children}</span>
    </AppLink>
  )
}

'use client'

import type { ReactNode } from 'react'
import { AppLink } from '@/system/components/AppLink'
import { sheetStack } from '@/shell/sheetStack'
import { warmSheet } from '@/shell/sheets/preload'
import { ADD_MONEY_SHEET } from '../sheetIds'

/**
 * "Add testnet money": a press opens the Add money sheet over what the
 * reader is doing (the shell declares it, so it opens before the balance's
 * code has loaded). With no script the balance page is the destination, so
 * the link's own address is `/pocket`.
 */
export function AddMoneyLink({
  children,
  variant = 'secondary',
}: {
  children: ReactNode
  /** `quiet`: one line under a writer's earnings, not a call to act. */
  variant?: 'secondary' | 'quiet'
}) {
  return (
    <AppLink
      href="/pocket"
      className="qt-button"
      data-variant={variant}
      data-size="m"
      {...warmSheet(ADD_MONEY_SHEET)}
      onClick={(event) => {
        event.preventDefault()
        sheetStack.open(ADD_MONEY_SHEET)
      }}
    >
      <span className="qt-button__label">{children}</span>
    </AppLink>
  )
}

'use client'

import type { MouseEvent } from 'react'
import { POCKET } from '@/shell/navigation'
import { warmPocket } from '@/shell/pocket/loadPocket'
import { warmPocketFrame } from '@/shell/pocket/pocketFrame'
import { sheetStack } from '@/shell/sheetStack'
import { AppLink } from '@/system/components/AppLink'
import { Icon } from '@/system/components/Icon'
import { TipIcon } from '@/system/icons'
import type { TipsSummary } from './tipsNotice'

const warm = () => {
  warmPocketFrame()
  warmPocket()
}

/** The writer's tips they have not seen. A press opens Balance over Today,
 * as the Balance item does; with a modifier key it is a plain link. */
export function TipsRow({ tips }: { tips: TipsSummary }) {
  const words = tips.title ? `${tips.label} ${tips.title}` : tips.label
  const open = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    if (sheetStack.open('pocket')) event.preventDefault()
  }
  return (
    <AppLink
      href={POCKET.href}
      // Balance opens over Today; its page is only the link's fallback.
      prefetch={false}
      className="qt-today__row"
      data-row="tips"
      aria-label={`${words}. Open balance`}
      aria-haspopup="dialog"
      onPointerEnter={warm}
      onTouchStart={warm}
      onFocus={warm}
      onClick={open}
    >
      <Icon icon={TipIcon} size={20} />
      {tips.title ? (
        <span className="qt-today__row-stack">
          <span className="qt-today__row-label">{tips.label}</span>
          <span className="qt-today__row-title">{tips.title}</span>
        </span>
      ) : (
        <span className="qt-today__row-label">{tips.label}</span>
      )}
      <span className="qt-today__row-go">Balance</span>
    </AppLink>
  )
}

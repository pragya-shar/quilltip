'use client'

import type { MouseEvent } from 'react'
import { POCKET } from '@/shell/navigation'
import { warmPocket } from '@/shell/pocket/loadPocket'
import { warmPocketFrame } from '@/shell/pocket/pocketFrame'
import { TIPS_TO_YOU, type PocketProps } from '@/shell/pocket/tipsToYou'
import { sheetStack } from '@/shell/sheetStack'
import { AppLink } from '@/system/components/AppLink'
import { Icon } from '@/system/components/Icon'
import { TipIcon } from '@/system/icons'
import type { TipsSummary } from './tipsNotice'

const warm = () => {
  warmPocketFrame()
  warmPocket()
}

/** The writer's tips they have not seen, by the words the newest one was for
 * (the article's title for a tip on the whole article). A press opens Balance over Today,
 * at the tips they received, where a thanks is said; with a modifier key it
 * is a plain link. */
export function TipsRow({ tips }: { tips: TipsSummary }) {
  const open = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    const at: PocketProps = { at: TIPS_TO_YOU, since: Date.now() }
    if (sheetStack.open('pocket', at)) event.preventDefault()
  }
  return (
    <AppLink
      href={`${POCKET.href}#${TIPS_TO_YOU}`}
      // Balance opens over Today; its page is only the link's fallback.
      prefetch={false}
      className="qt-today__row"
      data-row="tips"
      aria-label={`A reader tipped “${tips.passage ?? tips.title}”${
        tips.passage ? ` in “${tips.title}”` : ''
      }. Open balance`}
      aria-haspopup="dialog"
      onPointerEnter={warm}
      onTouchStart={warm}
      onFocus={warm}
      onClick={open}
    >
      <Icon icon={TipIcon} size={20} />
      <span className="qt-today__row-stack">
        <span className="qt-today__row-label">A reader tipped</span>
        <span className="qt-today__row-title">
          “{tips.passage ?? tips.title}”
        </span>
      </span>
      <span className="qt-today__row-go">Balance</span>
    </AppLink>
  )
}

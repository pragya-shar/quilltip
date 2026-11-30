'use client'

import { useEffect } from 'react'
import { useFirstTip, type FirstTipState } from '@/shell/firstTipState'

/**
 * The hand-off when its code did not load: the bar still hears where the
 * first tip stands, and a ready tip that this bar cannot send ends as not
 * sent (the bar says so), never as silence.
 */
export default function FirstTipHandoffFallback({
  articleId,
  onState,
}: {
  articleId: string
  onState: (state: FirstTipState) => void
}) {
  const newcomer = useFirstTip(articleId)
  useEffect(() => onState(newcomer), [newcomer, onState])
  useEffect(() => {
    if (newcomer.phase !== 'ready') return
    const id = newcomer.id
    void import('@/shell/firstTip')
      .then((m) => m.firstTip.dropped(id))
      .catch(() => {})
  }, [newcomer])
  return null
}

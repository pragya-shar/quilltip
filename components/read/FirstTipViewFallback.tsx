'use client'

import type { FirstTipState } from '@/shell/firstTipState'

/**
 * What the bar draws of a first tip when its view's code did not load (a
 * deploy changed the files, say): plain words, so the article stays and the
 * reader is told where the tip stands.
 */
export default function FirstTipViewFallback({
  part,
  newcomer,
}: {
  part: 'opening' | 'note'
  newcomer: FirstTipState
}) {
  if (part === 'opening')
    return newcomer.phase === 'opening' || newcomer.phase === 'ready' ? (
      <p className="qt-read__dock-line" role="status">
        Opening your account
      </p>
    ) : null
  return newcomer.phase === 'refused' && newcomer.notSent ? (
    <p className="qt-read__dock-line" role="status">
      The tip was not sent.
    </p>
  ) : null
}

'use client'

import { useLayoutEffect, useRef } from 'react'
import { rescueFocus } from '@/system/focusRescue'
import { REFILL_FINE, type RefillView } from '@/lib/pocket/practiceRefill'
import { PracticeRefillPress } from './PracticeRefillPress'

/** The press while it is offered, the answer's line, and what the money is. */
export function PracticeRefillOffer({
  view,
  onPress,
}: {
  view: RefillView
  onPress: () => void
}) {
  const box = useRef<HTMLDivElement>(null)
  const line = useRef<HTMLParagraphElement>(null)
  // The offer went with focus on it: focus stays in the section it was in.
  useLayoutEffect(() => {
    const node = box.current
    return () => {
      const section = node?.closest('section') ?? null
      if (section && !section.hasAttribute('tabindex')) section.tabIndex = -1
      rescueFocus(node, section)
    }
  }, [])
  return (
    <div className="qt-pocket__refill" ref={box}>
      {view.button ? (
        <PracticeRefillPress
          busy={view.button === 'busy'}
          to={line}
          onPress={onPress}
        />
      ) : null}
      {/* Always in the page, so a screen reader hears each new answer. */}
      <p className="qt-pocket__fine" role="status" ref={line} tabIndex={-1}>
        {view.line}
      </p>
      <p className="qt-pocket__fine">{REFILL_FINE}</p>
    </div>
  )
}

'use client'

import { useRef } from 'react'
import { useFocusToSection } from './answerFocus'
import { OpenAgainPress } from './OpenAgainPress'

/** The line of `BeforeMoney`, and its press. */
export function BeforeMoneyLine({
  line,
  busy,
  onPress,
}: {
  line: string
  busy: boolean
  onPress: (() => void) | null
}) {
  const box = useRef<HTMLDivElement>(null)
  const said = useRef<HTMLParagraphElement>(null)
  // It went with focus on it, as when the account opens: focus stays in the
  // section it was in.
  useFocusToSection(box)
  return (
    <div className="qt-pocket__refill" ref={box}>
      {/* The same element for each line, so a screen reader hears it change. */}
      <p className="qt-pocket__fine" role="status" ref={said} tabIndex={-1}>
        {line}
      </p>
      {onPress ? (
        <OpenAgainPress busy={busy} to={said} onPress={onPress} />
      ) : null}
    </div>
  )
}

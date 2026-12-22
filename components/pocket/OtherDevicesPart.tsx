'use client'

import { useRef } from 'react'
import { STOP_LINE, STOP_WHY, type StopView } from '@/lib/pocket/stopOthers'
import { useFocusToSection } from './answerFocus'
import { OtherDevicesPress } from './OtherDevicesPress'

/** The line and its press while another device can tip, and the answer. */
export function OtherDevicesPart({
  view,
  onPress,
}: {
  view: StopView
  onPress: () => void
}) {
  const part = useRef<HTMLElement>(null)
  const line = useRef<HTMLParagraphElement>(null)
  useFocusToSection(part)
  return (
    <section
      className="qt-pocket__others"
      aria-label="Other devices"
      ref={part}
    >
      {view.on ? (
        <>
          <p className="qt-pocket__fine">
            {STOP_LINE} {STOP_WHY}
          </p>
          <OtherDevicesPress busy={view.busy} to={line} onPress={onPress} />
        </>
      ) : null}
      {/* Always in the page, so a screen reader hears each new answer. */}
      <p className="qt-pocket__fine" role="status" ref={line} tabIndex={-1}>
        {view.line}
      </p>
    </section>
  )
}

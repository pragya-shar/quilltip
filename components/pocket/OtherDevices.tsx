'use client'

import { useLayoutEffect, useRef, type RefObject } from 'react'
import { Button } from '@/system/components/Button'
import { SELF_CLOSE_HOLD_MS } from '@/system/pressGuard'
import { usePocketSource } from '@/lib/pocket/source'
import {
  STOP_AGAIN_LATER,
  STOP_BUSY,
  STOP_LABEL,
  STOP_LINE,
  type StopView,
} from '@/lib/pocket/stopOthers'
import type { BalanceView } from '@/lib/pocket/types'
import { useStopOthers } from '@/lib/pocket/useStopOthers'
import { useFocusToAnswer, useFocusToSection } from './answerFocus'

const noStop = () => null

/**
 * Quick tips off on the reader's other devices (`lib/pocket/stopOthers.ts`),
 * for a balance of practice money, where the list of devices is not shown:
 * the reader who loses a phone turns its quick tips off from here. One line
 * and one quiet press, only once another device was seen to be able to tip;
 * free, with nothing to approve.
 */
export function OtherDevices({ balance }: { balance: BalanceView }) {
  const source = usePocketSource()
  const stop = (source.useStopKeys ?? noStop)()
  const { view, press } = useStopOthers(balance.otherKeys ?? null, stop)
  return view ? <OtherDevicesPart view={view} onPress={press} /> : null
}

function OtherDevicesPart({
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
    <section className="qt-pocket__others" aria-label="Quick tips" ref={part}>
      {view.on ? (
        <>
          <p className="qt-pocket__fine">
            {STOP_LINE} {STOP_AGAIN_LATER}
          </p>
          <StopPress busy={view.busy} to={line} onPress={onPress} />
        </>
      ) : null}
      {/* Always in the page, so a screen reader hears each new answer. */}
      <p className="qt-pocket__fine" role="status" ref={line} tabIndex={-1}>
        {view.line}
      </p>
    </section>
  )
}

function StopPress({
  busy,
  to,
  onPress,
}: {
  busy: boolean
  to: RefObject<HTMLElement | null>
  onPress: () => void
}) {
  const button = useRef<HTMLButtonElement & HTMLAnchorElement>(null)
  useFocusToAnswer(button, to)
  // The press comes by itself, once this browser's keys are read: a tap
  // meant for what stood there turns nothing off.
  const from = useRef(Infinity)
  useLayoutEffect(() => {
    from.current = performance.now() + SELF_CLOSE_HOLD_MS
  }, [])
  const chosen = () => {
    if (performance.now() >= from.current) onPress()
  }
  return (
    <Button variant="quiet" loading={busy} onClick={chosen} ref={button}>
      {busy ? STOP_BUSY : STOP_LABEL}
    </Button>
  )
}

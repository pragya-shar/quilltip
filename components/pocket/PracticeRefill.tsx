'use client'

import { useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react'
import { Button } from '@/system/components/Button'
import { rescueFocus } from '@/system/focusRescue'
import { usePocketSource } from '@/lib/pocket/source'
import { ADD_MONEY_LATER } from '@/lib/pocket/addMoneyWay'
import type { BalanceView } from '@/lib/pocket/types'
import {
  REFILL_ASKING,
  REFILL_FINE,
  REFILL_LABEL,
  type RefillView,
} from '@/lib/pocket/practiceRefill'
import { usePracticeRefill } from '@/lib/pocket/usePracticeRefill'

const noAsk = () => null

/**
 * Practice money again, on the balance page (`lib/pocket/practiceRefill.ts`):
 * where the server offers a passkey account more of it on this phone, one
 * press that asks Quilltip's practice treasury, and one line for the
 * answer. It says what the money is: Stellar testnet practice money with
 * no cash value, and not the reader's own. Nothing is approved and no tip
 * is sent. With nothing offered and nothing answered, only `otherwise` is
 * drawn: the account's lines, with no word of a refill.
 */
export function PracticeRefill({
  balance,
  passkey,
  otherwise,
}: {
  balance: BalanceView
  passkey: boolean | null
  otherwise: ReactNode
}) {
  const source = usePocketSource()
  const ask = (source.usePracticeAsk ?? noAsk)()
  const { view, press } = usePracticeRefill(balance, passkey, ask)
  if (!view) return <>{otherwise}</>
  return (
    <>
      <Refill view={view} onPress={press} />
      <p className="qt-pocket__fine">{ADD_MONEY_LATER}</p>
    </>
  )
}

function Refill({ view, onPress }: { view: RefillView; onPress: () => void }) {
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
        <RefillPress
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

/** The press. Answered with nothing more to press, its focus goes to the
 * answer. */
function RefillPress({
  busy,
  to,
  onPress,
}: {
  busy: boolean
  to: RefObject<HTMLElement | null>
  onPress: () => void
}) {
  const button = useRef<HTMLButtonElement & HTMLAnchorElement>(null)
  useLayoutEffect(() => {
    const node = button.current
    return () => rescueFocus(node, to.current)
  }, [to])
  return (
    <Button variant="secondary" loading={busy} onClick={onPress} ref={button}>
      {busy ? REFILL_ASKING : REFILL_LABEL}
    </Button>
  )
}

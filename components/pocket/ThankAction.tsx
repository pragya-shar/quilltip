'use client'

import { useState } from 'react'
import { Button } from '@/system/components/Button'
import { VisuallyHidden } from '@/system/components/VisuallyHidden'
import { showToast } from '@/system/toast'
import type { Thanks } from '@/lib/payments/thanks'
import { tipCounts } from '@/lib/payments/tipCounts'
import { usePocketSource } from '@/lib/pocket/source'
import type { ActivityItem } from '@/lib/pocket/types'
import { thanksNotSent } from './copy'
import { rowSpoken } from './rowAmount'

/**
 * The writer's one tap on a tip they received: "Say thanks", then "Thanked"
 * for good. It reads "Thanked" at the press and goes back, with a plain
 * sentence, when the server refuses. The pressed button stays, unavailable,
 * so focus is never lost; a tip thanked earlier is plain text, so a list of
 * them adds no stops. Nothing shows for a tip that does not count, or until
 * the server has said whether the tip was thanked.
 */
export function ThankAction({
  item,
  thanks,
  block = false,
}: {
  item: ActivityItem
  thanks: Thanks | null
  /** The receipt's wide button; else the row's quiet one. */
  block?: boolean
}) {
  const source = usePocketSource()
  const useSayThanks = source.useSayThanks ?? noSay
  const say = useSayThanks()
  const [pressed, setPressed] = useState(false)
  if (!thanks || !tipCounts(item)) return null
  if (thanks.thanked && !pressed)
    return <p className="qt-pocket__thanked">Thanked</p>

  const thank = async () => {
    setPressed(true)
    try {
      // Offline, the client would hold the tap without an answer.
      if (navigator.onLine === false) throw new Error('offline')
      await say(item.id)
    } catch (error) {
      setPressed(false)
      showToast({ title: thanksNotSent(error), tone: 'failure' })
    }
  }
  const words = pressed ? 'Thanked' : 'Say thanks'
  return (
    <>
      <Button
        variant={block ? 'secondary' : 'quiet'}
        block={block}
        className="qt-pocket__thank"
        aria-label={`${words} for the tip of ${rowSpoken(item.amount, '') ?? item.amount.display}`}
        unavailable={pressed}
        onClick={thank}
      >
        {words}
      </Button>
      <span aria-live="polite">
        {pressed ? <VisuallyHidden>Thanked</VisuallyHidden> : null}
      </span>
    </>
  )
}

/** A source where thanks cannot be said: no thanks are known there either,
 * so the action never shows. */
const noSay = () => async () => {
  throw new Error('No thanks here')
}

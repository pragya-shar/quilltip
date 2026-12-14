'use client'

import { useState } from 'react'
import { Button } from '@/system/components/Button'
import { VisuallyHidden } from '@/system/components/VisuallyHidden'
import { showToast } from '@/system/toast'
import { useAccount } from '@/lib/auth/account'
import { NOT_SAVED_YET, useSharedWrite } from '@/lib/convex/useSharedWrite'
import type { Thanks } from '@/lib/payments/thanks'
import { tipCounts } from '@/lib/payments/tipCounts'
import { usePocketSource } from '@/lib/pocket/source'
import type { ActivityItem } from '@/lib/pocket/types'
import { thanksNotSent } from './copy'
import { rowSpoken } from './rowAmount'

/**
 * The writer's one tap on a tip they received: "Say thanks", then "Thanked"
 * for good. It reads "Thanked" at the press, on every button for the tip
 * (`useSharedWrite`), and goes back, with a plain sentence, only when the
 * server refuses. The pressed button stays, unavailable, so focus is never
 * lost; a tip thanked earlier is plain text, so a list of them adds no
 * stops. Nothing shows for a tip that does not count, or until the server
 * has said whether the tip was thanked.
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
  const account = useAccount()
  const { asked, late, said, write } = useSharedWrite(
    account,
    `thanks ${item.id}`
  )
  // Pressed here, and by whom.
  const [mine, setMine] = useState<string | null>(null)
  const pressed = asked !== null || (mine !== null && mine === account)
  if (!thanks || !tipCounts(item)) return null
  if (thanks.thanked && !pressed)
    return <p className="qt-pocket__thanked">Thanked</p>

  const thank = async () => {
    if (pressed || !account) return
    setMine(account)
    const refused = await write(true, () => say(item.id))
    if (!refused) return
    setMine(null)
    showToast({ title: thanksNotSent(refused.error), tone: 'failure' })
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
        {late || said ? (
          <VisuallyHidden>{late ? NOT_SAVED_YET : 'Thanked'}</VisuallyHidden>
        ) : null}
      </span>
    </>
  )
}

/** A source where thanks cannot be said: no thanks are known there either,
 * so the action never shows. */
const noSay = () => async () => {
  throw new Error('No thanks here')
}

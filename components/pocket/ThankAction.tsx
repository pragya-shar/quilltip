'use client'

import { useEffect, useState } from 'react'
import { Button } from '@/system/components/Button'
import { VisuallyHidden } from '@/system/components/VisuallyHidden'
import { showToast } from '@/system/toast'
import { useAccount } from '@/lib/auth/account'
import { useSharedWrite } from '@/lib/convex/useSharedWrite'
import type { Thanks } from '@/lib/payments/thanks'
import { tipCounts } from '@/lib/payments/tipCounts'
import { usePocketSource } from '@/lib/pocket/source'
import type { ActivityItem } from '@/lib/pocket/types'
import { thanksNotSent } from './copy'
import { rowSpoken } from './rowAmount'

/** How long the status region holds its word: long enough to be spoken. */
export const TOLD_MS = 2_000

/**
 * The writer's one tap on a tip they received: "Say thanks", then "Thanked"
 * for good. It reads "Thanked" at the press, on every button for the tip
 * (`useSharedWrite`), and goes back, with a plain sentence, only when the
 * server refuses. What it reads comes from the write that is out and the
 * server's answer, nothing else. The pressed button stays, unavailable, so
 * focus is never lost; a tip thanked earlier is plain text, so a list of
 * them adds no stops. Nothing shows for a tip that does not count, or until
 * the server has said whether the tip was thanked. A screen reader is told
 * once: the status region lets its word go again, so that a person who reads
 * on finds "Thanked" on the button only.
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
  const { asked, said, write } = useSharedWrite(account, `thanks ${item.id}`)
  const [told, setTold] = useState(false)
  useEffect(() => {
    if (!said) return
    const timer = setTimeout(() => setTold(true), TOLD_MS)
    return () => {
      clearTimeout(timer)
      setTold(false)
    }
  }, [said])
  if (!thanks || !tipCounts(item)) return null
  const thanked = asked !== null || thanks.thanked
  // `said`: pressed here. It keeps the button, never what the button reads.
  if (thanks.thanked && asked === null && said === null)
    return <p className="qt-pocket__thanked">Thanked</p>

  const thank = async () => {
    const refused = await write(true, () => say(item.id))
    if (refused)
      showToast({ title: thanksNotSent(refused.error), tone: 'failure' })
  }
  const words = thanked ? 'Thanked' : 'Say thanks'
  return (
    <>
      <Button
        variant={block ? 'secondary' : 'quiet'}
        block={block}
        className="qt-pocket__thank"
        aria-label={`${words} for the tip of ${rowSpoken(item.amount, '') ?? item.amount.display}`}
        unavailable={thanked}
        onClick={thank}
      >
        {words}
      </Button>
      <span aria-live="polite">
        {said && !told ? <VisuallyHidden>Thanked</VisuallyHidden> : null}
      </span>
    </>
  )
}

/** A source where thanks cannot be said: no thanks are known there either,
 * so the action never shows. */
const noSay = () => async () => {
  throw new Error('No thanks here')
}

'use client'

import { Button, type ButtonProps } from '@/system/components/Button'
import { useFreshAction } from '@/hooks/addMoney/useFreshAction'

/**
 * The button of a step that asks the reader's wallet. Such a step comes when
 * its request is ready, at a moment the reader does not choose, and a press
 * can already be on its way: to the sheet's Close, or to the page beside it.
 * So a press made before `asks` could be read does nothing here
 * (`useFreshAction`). Only this button is held: Close, "Not now" and the page
 * beside the sheet work from the first frame, and so do a key and assistive
 * technology.
 */
export function AskButton({
  asks,
  ...button
}: Omit<Extract<ButtonProps, { href?: undefined }>, 'ref'> & {
  /** What the wallet is asked for: the step, its amount and whose wallet it
   * is. With another amount or wallet the button is read again first. Never
   * a figure that moves by itself, as a price or a fee does. */
  asks: string
}) {
  // Busy, it takes no press. It counts as new as it comes back by itself.
  const ref = useFreshAction<HTMLButtonElement & HTMLAnchorElement>(
    button.loading ? null : asks
  )
  // `data-asks`: the end of a long wait holds it longer (`useSettlingPresses`).
  return <Button {...button} data-asks="" ref={ref} />
}

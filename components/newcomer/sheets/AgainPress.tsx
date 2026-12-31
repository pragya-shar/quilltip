'use client'

import { StartPress } from './StartPress'

/**
 * The primary of a view that says what became of the tip, where its press
 * sends again with no prompt between ("Try again: tip $1", "Save and tip
 * $1"). It comes by itself: the tip opens its own sheet for it, or the view
 * changes in the open sheet. So it has the hold of the gift's button that is
 * new in a sheet the reader has seen (rule 3 of StartPress): no click for
 * SELF_CLOSE_HOLD_MS, by pointer or by keyboard, and never the press that
 * began on what stood there before. In the first drawing of a sheet that the
 * reader's own press opened it takes a press at once.
 *
 * Give each one a `key` of its view: two views draw their primaries in the
 * same place, and the second must be a new button, not the first one kept.
 *
 * Not for a button whose press opens the system's prompt (a passkey sign-in):
 * the prompt is the reader's own second step.
 */
export function AgainPress({
  sheetDrawn,
  onPress,
  children,
}: {
  sheetDrawn?: { readonly current: boolean }
  onPress: () => void
  children: string
}) {
  return (
    <StartPress
      gift
      notReady={false}
      sheetDrawn={sheetDrawn}
      loading={false}
      onPress={onPress}
    >
      {children}
    </StartPress>
  )
}

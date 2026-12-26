'use client'

import type { FirstTipState } from '@/shell/firstTipState'
import { savedWords } from '@/shell/savedTipWords'
import { sheetStack } from '@/shell/sheetStack'
import { warmSheet } from '@/shell/sheets/preload'
import { Button } from '@/system/components/Button'

/**
 * In the balance's place while the reader's first tip is saved, not sent,
 * and nothing else is there to tip with: no "$0" and no way to add money,
 * since their practice money comes with that tip. The press shows it.
 */
export function SavedTipSection({
  saved,
}: {
  saved: Extract<FirstTipState, { phase: 'saved' }>
}) {
  return (
    <section
      className="qt-pocket__spend"
      aria-label={savedWords.title}
      data-saved-tip=""
    >
      <div className="qt-pocket__closing">
        <p className="qt-pocket__closing-title">{savedWords.title}</p>
        <p className="qt-pocket__fine">
          {savedWords.tip(saved.about)} {savedWords.practice}
        </p>
      </div>
      <Button
        variant="secondary"
        {...warmSheet('saved-tip')}
        onClick={() => sheetStack.open('saved-tip', { on: null })}
      >
        {savedWords.see}
      </Button>
    </section>
  )
}

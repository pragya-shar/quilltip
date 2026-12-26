'use client'

import '../newcomer.css'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { firstTipState } from '@/shell/firstTipState'
import { dropSavedTip } from '@/shell/savedTip'
import { savedWords } from '@/shell/savedTipWords'
import type { SheetBodyProps } from '@/shell/sheets/types'
import { Button } from '@/system/components/Button'
import { TestnetNote } from '@/system/components/TestnetNote'
import { words } from '../words'

export type SavedTipProps =
  | { /** The article it was opened on; null from the balance. */ on?: unknown }
  | null
  | undefined

/**
 * The reader's saved first tip (declared in shell/sheets/newcomer.ts; the
 * tip bar and the balance open it): what was saved, that it is not sent,
 * when that ends, and the way to drop it. Sent, ended or dropped meanwhile:
 * it closes, and that is said over the page.
 */
export default function SavedTipSheet({
  props,
  close,
}: SheetBodyProps<SavedTipProps>) {
  const saved = useSyncExternalStore(
    firstTipState.subscribe,
    firstTipState.get,
    firstTipState.get
  )
  const [dropping, setDropping] = useState<'no' | 'asked' | 'no-answer'>('no')
  const over = saved.phase !== 'saved'
  useEffect(() => {
    if (over) close()
  }, [over, close])
  // The answer to the press, and the button to press again, in view: at large
  // text the words would push the button out of the sheet's foot.
  const note = useRef<HTMLParagraphElement>(null)
  useEffect(() => {
    if (dropping === 'no-answer')
      note.current?.nextElementSibling?.scrollIntoView({ block: 'nearest' })
  }, [dropping])
  if (over) return null
  // On another article, or none: the way to its own, while that is there.
  const way = props?.on === saved.articleId ? null : saved.path
  return (
    <div className="qt-newcomer" data-view="saved">
      <p className="qt-newcomer__named">{savedWords.tip(saved.about)}</p>
      {saved.passage ? (
        <p className="qt-newcomer__line">
          <span>{saved.passage.text}</span>
        </p>
      ) : null}
      <p className="qt-newcomer__notice" id="qt-newcomer-saved">
        {savedWords.kept(saved.endsAt, saved.elsewhere === true)}{' '}
        {savedWords.tipAgain}
      </p>
      <div className="qt-newcomer__actions">
        <Button
          variant="primary"
          size="l"
          block
          data-autofocus
          aria-describedby="qt-newcomer-saved"
          href={way ?? undefined}
          onClick={close}
        >
          {way ? words.backTo(saved.about.title) : words.keepReading}
        </Button>
        <p ref={note} className="qt-newcomer__note" role="status">
          {dropping === 'no-answer' ? savedWords.dropUnknown : ''}
        </p>
        <Button
          variant="quiet"
          size="l"
          block
          loading={dropping === 'asked'}
          onClick={() => {
            setDropping('asked')
            void dropSavedTip(saved).then((end) =>
              setDropping(end === 'over' ? 'no' : end)
            )
          }}
        >
          {savedWords.drop}
        </Button>
      </div>
      <TestnetNote />
    </div>
  )
}

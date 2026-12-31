'use client'

import './firstTipNote.css'
import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type Dispatch,
  type SetStateAction,
} from 'react'
import { TipControl } from '@/system/components/TipControl'
import { firstTipState, type FirstTipState } from '@/shell/firstTipState'
import { firstTipNotSentElsewhere, firstTipTitle } from '@/shell/firstTipWords'
import { firstTip } from '@/shell/firstTip'
import { savedWords } from '@/shell/savedTipWords'
import { TIP_LOST_WORDS } from '@/system/money/tipNote'
import { followTwin } from './followTwin'
import { KeepReading } from './KeepReading'
import type { ChosenLine } from './LineEngine'
import type { IslandArticle } from './readModel'

/** A first tip the store ended unsent, its account made. */
export const FIRST_TIP_NOT_SENT = 'Your account is ready. The tip was not sent.'
/** Ended while the account was still opening: only the tip is known. */
export const FIRST_TIP_NOT_CHARGED =
  'The tip was not sent. You were not charged.'
/** It was to be saved, and the server says that it is not. Never "not sent"
 * then: a saved tip is not sent either. */
export const FIRST_TIP_NOT_SAVED = 'The tip is not saved. You were not charged.'
/** A signed-in reader's press that its key step ended unsent. */
export const FIRST_TIP_KEY_NOT_SENT = 'Nothing was sent. Tap to tip again.'
/** A press let go for another tip of the same reader: the bar's own words for
 * such a press (`EARLIER_SAID` in ./TipBar). */
export const FIRST_TIP_EARLIER =
  'No new tip was sent. An earlier tip may have gone through. Tap to tip again.'
/** The same ends, said on another article's bar: the tip named. */
export { firstTipNotSentElsewhere }

/** How long the bar has to draw the saved tip's button, and the focus to come
 * to it, before the bar says it. */
const SAY_AFTER_MS = 600

type Props = {
  /** Where the bar draws it: in the control's place while the account opens,
   * or above the bar once the store ended the tip unsent. */
  part: 'opening' | 'note'
  newcomer: FirstTipState
  article: Pick<IslandArticle, 'id' | 'writer'>
  passage: ChosenLine | null
  /** The bar's own phase: a tip of its own ends the note. */
  phase: string
  onSaid: Dispatch<SetStateAction<string>>
}

/**
 * What the tip bar draws of a newcomer's first tip, loaded from the press
 * that started it (the bar renders it only once that press opened the
 * first-tip sheet, so the bar away from an article never loads it):
 * - `opening`: in the control's place, "Sending $1" over the wait's words,
 *   while the account opens and while the ready tip waits for this bar's
 *   balance. It takes no focus by itself: the bar's focus slot brings it here
 *   from the pressed button, or from the sheet that closed over the press, and
 *   it stays when the page turns signed in (followTwin). A reloaded page had
 *   neither.
 * - `note`: the store ended the tip unsent. The account and its practice
 *   money are there, the tip is not: said once, and shown above the usual
 *   button until the next tap or another line.
 */
export default function FirstTipView({
  part,
  newcomer,
  article,
  passage,
  phase,
  onSaid,
}: Props) {
  const { id: articleId, writer } = article
  const box = useRef<HTMLDivElement>(null)
  const drawn = newcomer.phase === 'opening' || newcomer.phase === 'ready'
  useEffect(() => {
    if (part === 'opening' && box.current) return followTwin(box.current)
  }, [part, drawn])

  // The note: from the store's end, until the bar's next tip or another
  // line, then not again for the same end. Any article's bar says it: on
  // another article, the tip is named.
  const store = useSyncExternalStore(
    firstTipState.subscribe,
    firstTipState.get,
    () => firstTipState.get()
  )
  // Said only to the reader it is about: a sign-in as someone else since
  // (another tab) hears nothing of it.
  const ended =
    store.phase === 'refused' && store.notSent && firstTip.endIsForReader()
      ? store
      : null
  const here = ended?.articleId === articleId
  // One that nobody can tell is said on its own article only.
  const endId =
    ended && (here || (ended.about && !ended.lost)) ? ended.id : null
  const words = !ended
    ? FIRST_TIP_NOT_SENT
    : ended.why && ended.about
      ? `${savedWords.notSent(ended.about, !here)} ${ended.why}`
      : here
        ? ended.lost
          ? TIP_LOST_WORDS
          : ended.atKey
            ? FIRST_TIP_KEY_NOT_SENT
            : ended.earlier
              ? FIRST_TIP_EARLIER
              : ended.unsaved
                ? FIRST_TIP_NOT_SAVED
                : ended.unconfirmed
                  ? FIRST_TIP_NOT_CHARGED
                  : FIRST_TIP_NOT_SENT
        : ended.about
          ? firstTipNotSentElsewhere(
              ended.about,
              !!ended.unconfirmed,
              !!ended.unsaved
            )
          : FIRST_TIP_NOT_SENT
  const [seen, setSeen] = useState<{
    id: string
    line: number | null
    over: boolean
  } | null>(null)
  const lineAt = passage?.startOffset ?? null
  const current = seen && seen.id === endId ? seen : null
  useEffect(() => {
    if (part !== 'note' || !endId) return
    if (!current) {
      setSeen({ id: endId, line: lineAt, over: false })
      onSaid(words)
      // Said: the next article bar does not say it again.
      document.documentElement.removeAttribute('data-first-tip-end')
      return
    }
    if (!current.over && (phase !== 'idle' || lineAt !== current.line))
      setSeen({ ...current, over: true })
    // `onSaid` sets the bar's sentence.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [part, endId, phase, lineAt, current])
  // Its words leave the bar's status with it: a screen reader that moves
  // through the bar would meet them beside the next tip. A sentence that came
  // after them stays. So do the words of an end that came while the bar was
  // busy: it had no note, only the status told it.
  const shown =
    part === 'note' && current && !current.over && phase === 'idle'
      ? words
      : null
  useEffect(() => {
    if (!shown) return
    return () => onSaid((now) => (now === shown ? '' : now))
    // `onSaid` sets the bar's sentence.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown])
  // The tip is saved. With the focus in the bar, the new button is read. With
  // the reader elsewhere (a reloaded page asked, or the server had it after
  // the note) it is said once, in the place of what the note said.
  const before = useRef(store.phase)
  useEffect(() => {
    const was = before.current
    before.current = store.phase
    if (part !== 'note' || store.phase !== 'saved') return
    if (was !== 'opening' && was !== 'refused') return
    onSaid('')
    const words = store.articleId === articleId ? 'bar' : 'barElsewhere'
    const late = setTimeout(() => {
      if (!document.activeElement?.closest('.qt-read__dock'))
        onSaid(savedWords[words])
    }, SAY_AFTER_MS)
    return () => {
      clearTimeout(late)
      onSaid('')
    }
    // `onSaid` sets the bar's sentence.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store.phase])

  if (part === 'note') {
    if (!current || current.over) return null
    // The other article's title, where the sentence has it: left out whole
    // in a bar with no room for it (firstTipNote.css).
    const title = !here && firstTipTitle(ended?.about?.title ?? null)
    const named = title ? ` for “${title}”` : ''
    const [before, after] = named ? words.split(named) : [words]
    return (
      <>
        {/* Read by focus, it is not said by the status too. */}
        <div className="qt-read__peek" onFocus={() => onSaid('')}>
          <span className="qt-read__peek-words" data-wraps="">
            {before}
            {named ? (
              <span className="qt-read__peek-title">{named}</span>
            ) : null}
            {after}
          </span>
        </div>
        <KeepReading onPress={() => setSeen({ ...current, over: true })} />
      </>
    )
  }

  if (newcomer.phase !== 'opening' && newcomer.phase !== 'ready') return null
  // "Saving your tip": the whole sentence, with no amount after it.
  const amount =
    newcomer.phase === 'opening' && newcomer.words === savedWords.saving
      ? { cents: 0, display: '' }
      : newcomer.amount
  return (
    <div ref={box} style={{ display: 'contents' }}>
      <TipControl
        state={{
          phase: 'other',
          words:
            newcomer.phase === 'opening' && newcomer.words
              ? newcomer.words
              : 'Sending',
          amount,
          busy: true,
          detail: newcomer.detail,
        }}
        amount={amount}
        amounts={[]}
        onAmountChange={() => {}}
        onTip={() => {}}
        recipient={writer.name}
        recipientFirstName={writer.firstName}
        target={newcomer.passage ? 'passage' : 'article'}
      />
    </div>
  )
}

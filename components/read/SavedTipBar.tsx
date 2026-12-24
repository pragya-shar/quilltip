'use client'

import { useLayoutEffect, useRef } from 'react'
import { TipControl } from '@/system/components/TipControl'
import type { FirstTipState } from '@/shell/firstTipState'
import { openSavedTip } from '@/shell/savedTip'
import { savedWords } from '@/shell/savedTipWords'
import { holdTips } from './holdTips'
import type { IslandArticle } from './readModel'

/** The words name no amount beside them: the sheet does. */
const NO_AMOUNT = { cents: 0, display: '' }

/**
 * In the tip control's place while the reader's first tip is saved: that it
 * was not sent, and until when it is kept. A press opens the saved tip
 * (components/newcomer/sheets/SavedTip.tsx) and sends nothing. On another
 * article the words are the first tip's, never this article's.
 */
export function SavedTipBar({
  saved,
  article: { id, writer },
}: {
  saved: Extract<FirstTipState, { phase: 'saved' }>
  article: Pick<IslandArticle, 'id' | 'writer'>
}) {
  const box = useRef<HTMLDivElement>(null)
  // Once it is sent, or ends, a tip button stands here by itself: a tap
  // meant for this one sends nothing.
  useLayoutEffect(() => {
    const dock = box.current?.closest('.qt-read__dock')
    return () => holdTips(dock)
  }, [])
  const here = saved.articleId === id
  return (
    <div ref={box} style={{ display: 'contents' }} data-saved-tip="">
      <TipControl
        state={{
          phase: 'other',
          words: here ? savedWords.bar : savedWords.barElsewhere,
          amount: NO_AMOUNT,
          busy: false,
          detail: here
            ? savedWords.barUntil(saved.endsAt, Date.now())
            : savedWords.barElsewhereDetail,
        }}
        amount={NO_AMOUNT}
        amounts={[]}
        onAmountChange={() => {}}
        onTip={() => openSavedTip(id)}
        recipient={writer.name}
        recipientFirstName={writer.firstName}
        target={here && saved.passage ? 'passage' : 'article'}
      />
    </div>
  )
}

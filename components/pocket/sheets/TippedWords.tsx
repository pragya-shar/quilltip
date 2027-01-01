'use client'

import '../pocket.css'
import '../words/words.css'
import { useMemo, useState } from 'react'
import { Skeleton } from '@/system/components/Skeleton'
import { TestnetNote } from '@/system/components/TestnetNote'
import type { SheetBodyProps } from '@/shell/sheets/types'
import { useKeptAnswer } from '@/shell/sheets/useKeptAnswer'
import { useAccount } from '@/lib/auth/account'
import { useLiveTippedWords } from '@/lib/pocket/liveTippedWords'
import { usePocketSource } from '@/lib/pocket/source'
import { inShownOrder, wordsByArticle } from '@/lib/pocket/tippedWords'
import { SIGNED_OUT_EARNINGS } from '../copy'
import type { WordsSheetProps } from '../sheetIds'
import { WordsList } from '../words/WordsList'
import { WordsMore } from '../words/WordsMore'

/**
 * The words readers tipped and what each earned, for their writer alone
 * (declared in ../wordsSheet.ts): of one article in the order of its text,
 * or of every article, the one tipped last first. Its figures are the
 * writer's share of tips Quilltip accepted, each state by itself. Nothing is
 * ranked, and no reader is named or counted. It reads a page of tips while it
 * is open, and an older page on each press.
 */
export default function TippedWordsBody({
  props,
}: SheetBodyProps<WordsSheetProps>) {
  const articleId = props?.articleId ?? null
  const source = usePocketSource()
  const useTippedWords = source.useTippedWords ?? useLiveTippedWords
  const live = useTippedWords(articleId)
  const view = useKeptAnswer(live, live.status !== 'loading', articleId ?? '')
  const signedOut = useAccount() === null
  const { entries } = view
  const articles = useMemo(
    () => wordsByArticle(entries, { inOrder: articleId !== null }),
    [entries, articleId]
  )
  const now = articles.map(({ id }) => id)
  const [shown, setShown] = useState(now)
  const order = inShownOrder(shown, now)
  if (order.join() !== shown.join()) setShown(order)
  if (signedOut)
    return (
      <div className="qt-pocket__sheet">
        <p className="qt-pocket__plain">{SIGNED_OUT_EARNINGS}</p>
      </div>
    )
  if (view.status === 'loading')
    return (
      <div
        className="qt-pocket__sheet"
        role="group"
        aria-busy="true"
        aria-label="Loading"
      >
        {[0, 1, 2].map((n) => (
          <div key={n} className="qt-words__loading">
            <Skeleton width="85%" />
            <Skeleton width="60%" />
            <Skeleton width="40%" />
          </div>
        ))}
      </div>
    )
  const more = view.canLoadMore || view.loadingMore
  const newest = more ? entries.length : null
  const byId = new Map(articles.map((article) => [article.id, article]))
  return (
    <div className="qt-pocket__sheet">
      <p className="qt-pocket__plain">
        {entries.length
          ? 'Your share of each tip, in test money, by the words it was for. Only you see this.'
          : more
            ? 'None of your newest tips can be listed here.'
            : 'No tips are listed here yet.'}
      </p>
      {order.map((id) => {
        const { title, lines } = byId.get(id)!
        const list = (
          <WordsList
            lines={lines}
            newest={newest}
            level={articleId ? 3 : 4}
            inOrder={articleId !== null}
          />
        )
        return articleId ? (
          <div key={id}>{list}</div>
        ) : (
          <section key={id} aria-labelledby={`qt-words-${id}`}>
            <h3 className="qt-words__article" id={`qt-words-${id}`} dir="auto">
              {title}
            </h3>
            {list}
          </section>
        )
      })}
      <WordsMore {...view} />
      <div className="qt-pocket__share">
        <p className="qt-pocket__fine">
          Not listed: tips sent straight from a wallet, tips from an earlier
          test period, and tips that did not complete.
        </p>
        <TestnetNote />
      </div>
    </div>
  )
}

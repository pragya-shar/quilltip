'use client'

import { useState } from 'react'
import type { Id } from '@/convex/_generated/dataModel'
import { WORDS_SHEET, WORDS_TITLE } from '@/components/pocket/wordsSheet'
import { api } from '@/lib/convex/api'
import { useSteadyQuery } from '@/lib/convex/useSteadyQuery'
import { sheetStack } from '@/shell/sheetStack'
import { warmSheet } from '@/shell/sheets/preload'
import { Button } from '@/system/components/Button'
import { Heading } from '@/system/components/Heading'
import { LiveBoundary } from './LiveBoundary'
import { PassageRanks } from './PassageRanks'
import './passageHeat.css'

/** The newest tip alone: enough to know whether there is a list to open. */
const NEWEST = { numItems: 1, cursor: null }

/**
 * Under the writer's own article: the way to the words readers tipped in it,
 * and to what each earned. The list itself is read when it is opened. With
 * nothing to open there is no button, and a line says what comes here.
 *
 * Compare passages opens the ten that earned most, below it. They are read
 * only while they are open.
 */
export function PassageHeat({ articleId }: { articleId: Id<'articles'> }) {
  const newest = useSteadyQuery(
    api.activity.tippedWords,
    { articleId, paginationOpts: NEWEST },
    { lasting: 'throw' }
  )
  const [comparing, setComparing] = useState(false)
  const [unread, setUnread] = useState(false)
  if (!newest) return null
  // The newest can be one that did not complete, with others before it.
  const any = newest.page.length > 0 || !newest.isDone
  return (
    <section className="qt-passage-heat" aria-labelledby="passage-tips-heading">
      <Heading id="passage-tips-heading" level={2} variant="section">
        {WORDS_TITLE}
      </Heading>
      <p>
        {any
          ? 'What readers tipped in this article, and what each sentence earned on Stellar testnet. Only you see this.'
          : 'When a reader tips a sentence here from their balance, you find it in this place, with what it earned on Stellar testnet. Tips sent straight from a wallet are not listed.'}
      </p>
      {any ? (
        <Button
          variant="secondary"
          {...warmSheet(WORDS_SHEET)}
          onClick={() => sheetStack.open(WORDS_SHEET, { articleId })}
        >
          See the words
        </Button>
      ) : null}
      <Button
        variant="quiet"
        aria-expanded={comparing}
        aria-controls="passage-ranks"
        onClick={() => {
          setUnread(false)
          setComparing(!comparing)
        }}
      >
        Compare passages
      </Button>
      <div id="passage-ranks" hidden={!comparing}>
        {!comparing ? null : unread ? (
          <p role="status">
            The passages cannot be compared now. Close this and open it again.
          </p>
        ) : (
          <LiveBoundary onError={() => setUnread(true)}>
            <PassageRanks articleId={articleId} />
          </LiveBoundary>
        )}
      </div>
    </section>
  )
}

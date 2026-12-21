'use client'

import type { ReactNode } from 'react'
import { lazyPart } from '@/system/lazyPart'
import type { SharedLine } from './LineEngine'
import { ReaderIsland } from './ReaderIsland'
import { firstTipKit } from './firstTipKit'
import type { IslandArticle } from './readModel'
import type { TipFirstPaint } from './tipFirstPaint'

/** The hairline that fills as the article is read: decoration, so its code
 * loads after the page is interactive and is not in the first load. */
const ReadingProgress = lazyPart(() =>
  import('./ReadingProgress').then((module) => module.ReadingProgress)
).Part

/**
 * The article page's island: the reader's island with a newcomer's first tip
 * for its tip bar. Only the article page renders it, so no other page (the
 * writer page's dock among them) imports the first tip's kit.
 */
export function ArticleIsland(props: {
  article: IslandArticle
  tip: TipFirstPaint
  /** What a signed-out tip is and agrees to (`ColdFine`), as server text. */
  fine?: ReactNode
  /** A shared line's page: the line to choose, or null for none. */
  landing?: SharedLine | null
}) {
  return (
    <>
      <ReadingProgress />
      <ReaderIsland {...props} newcomerKit={firstTipKit} />
    </>
  )
}

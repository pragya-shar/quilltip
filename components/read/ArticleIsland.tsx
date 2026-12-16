'use client'

import type { SharedLine } from './LineEngine'
import { ReaderIsland } from './ReaderIsland'
import { firstTipKit } from './firstTipKit'
import type { IslandArticle } from './readModel'
import type { TipFirstPaint } from './tipFirstPaint'

/**
 * The article page's island: the reader's island with a newcomer's first tip
 * for its tip bar. Only the article page renders it, so no other page (the
 * writer page's dock among them) imports the first tip's kit.
 */
export function ArticleIsland(props: {
  article: IslandArticle
  tip: TipFirstPaint
  /** A shared line's page: the line to choose, or null for none. */
  landing?: SharedLine | null
}) {
  return <ReaderIsland {...props} newcomerKit={firstTipKit} />
}

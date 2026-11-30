'use client'

import type { Id } from '@/convex/_generated/dataModel'
import { AppLink } from '@/system/components/AppLink'
import { ReaderIsland } from '@/components/read/ReaderIsland'
import type { IslandArticle } from '@/components/read/readModel'
import type { TipFirstPaint } from '@/components/read/tipFirstPaint'
import { useOwnPage } from './useOwnPage'

/** The dock's testnet line, the short form, always shown on this page. */
const TESTNET_SHORT = 'Stellar testnet. No cash value.'

/**
 * The dock: the article view's tip bar for the writer's newest article
 * whose tips are on, with no line to choose, so it reads "Tip {first
 * name} $1". "Newest" is said only when it is the newest published one.
 * None in the writer's own view, nor while it is not known whose page
 * this is.
 */
export function WriterDock({
  userId,
  article,
  tip,
  firstName,
  newest,
}: {
  userId: Id<'users'>
  article: IslandArticle
  tip: TipFirstPaint
  firstName: string
  /** The article is the writer's newest published one. */
  newest: boolean
}) {
  if (useOwnPage(userId) !== false) return null
  return (
    // One island per article: a press held for one writer's article is
    // never sent for another's, whatever the router keeps mounted.
    <ReaderIsland
      key={article.id}
      article={article}
      tip={tip}
      lines={false}
      note={
        <>
          Goes to{' '}
          <AppLink
            href={article.href}
            className="qt-link"
            data-variant="inline"
          >
            <bdi>{article.title}</bdi>
          </AppLink>
          {newest ? `, ${firstName}’s newest article.` : '.'}{' '}
          <span className="qt-read__dock-testnet">{TESTNET_SHORT}</span>
        </>
      }
    />
  )
}

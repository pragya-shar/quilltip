'use client'

import type { Id } from '@/convex/_generated/dataModel'
import { TextLink } from '@/system/components/TextLink'
import { ReaderIsland } from '@/components/read/ReaderIsland'
import type { IslandArticle } from '@/components/read/readModel'
import type { TipFirstPaint } from '@/components/read/tipFirstPaint'
import { useOwnPage } from './useOwnPage'

/**
 * The dock: the article view's tip bar for the writer's newest article
 * whose tips are on, with no line to choose, so it reads "Tip {first
 * name} $1". None in the writer's own view.
 */
export function WriterDock({
  userId,
  article,
  tip,
  firstName,
}: {
  userId: Id<'users'>
  article: IslandArticle
  tip: TipFirstPaint
  firstName: string
}) {
  if (useOwnPage(userId) === true) return null
  return (
    <ReaderIsland
      article={article}
      tip={tip}
      lines={false}
      note={
        <>
          Goes to{' '}
          <TextLink href={article.href}>
            <bdi>{article.title}</bdi>
          </TextLink>
          , {firstName}’s newest article.
        </>
      }
    />
  )
}

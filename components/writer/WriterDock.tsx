'use client'

import { useEffect, useLayoutEffect, useState } from 'react'
import type { Id } from '@/convex/_generated/dataModel'
import { AppLink } from '@/system/components/AppLink'
import { showingArticle } from '@/components/read/pageShown'
import { ReaderIsland } from '@/components/read/ReaderIsland'
import type { IslandArticle } from '@/components/read/readModel'
import type { TipFirstPaint } from '@/components/read/tipFirstPaint'
import type { UseFirstTipBar } from '@/components/read/firstTipKit'
import { useOwnPage } from './useOwnPage'

/** The dock's testnet line, the short form, always shown on this page. */
const TESTNET_SHORT = 'Stellar testnet. No cash value.'

type Kit = { useBar: UseFirstTipBar }

/**
 * A newcomer's first tip on this page, as on the article: the same sheet,
 * for the article this dock names. The kit is loaded after the page, so
 * the page's first load carries none of it; the sheet's code loads with
 * the press (or the kit's own preload), as on the article. Undefined while
 * it loads; null with the path off, or when it did not load.
 */
function useFirstTipKit(): Kit | null | undefined {
  const [kit, setKit] = useState<Kit | null | undefined>(
    process.env.NEXT_PUBLIC_FIRST_TIP === 'passkey' ? undefined : null
  )
  useEffect(() => {
    if (process.env.NEXT_PUBLIC_FIRST_TIP !== 'passkey') return
    import('@/components/read/firstTipKit').then(
      (module) => setKit(() => module.firstTipKit as Kit),
      () => setKit(null)
    )
  }, [])
  return kit
}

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
  const kit = useFirstTipKit()
  // Drawn once the first tip's kit is known: the bar's hooks are the kit's,
  // so a bar drawn before it would be drawn again, and a press made on it
  // in between would be lost.
  const drawn = useOwnPage(userId) === false && kit !== undefined
  // A script draws this bar, some time after the page's first paint. The
  // page's clock takes the first bar of a document as painted with it, so
  // it is told here, after the bar's own effect: the bar came up now.
  useLayoutEffect(() => {
    if (drawn) showingArticle()
  }, [drawn])
  if (!drawn) return null
  return (
    // One island per article: a press held for one writer's article is
    // never sent for another's, whatever the router keeps mounted.
    <ReaderIsland
      key={article.id}
      article={article}
      tip={tip}
      lines={false}
      newcomerKit={kit}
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

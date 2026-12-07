'use client'

import { useEffect, useState } from 'react'
import type { Id } from '@/convex/_generated/dataModel'
import { AppLink } from '@/system/components/AppLink'
import { ReaderIsland } from '@/components/read/ReaderIsland'
import type { IslandArticle } from '@/components/read/readModel'
import type { TipFirstPaint } from '@/components/read/tipFirstPaint'
import type { FirstTipBar } from '@/components/read/firstTipKit'
import { useOwnPage } from './useOwnPage'

/** The dock's testnet line, the short form, always shown on this page. */
const TESTNET_SHORT = 'Stellar testnet. No cash value.'

type Kit = { useBar: (signedOut: boolean) => FirstTipBar }

/**
 * A newcomer's first tip on this page, as on the article: the same sheet,
 * for the article this dock names. The kit is loaded after the page, so
 * the page's first load carries none of it; the sheet's code loads with
 * the press (or the kit's own preload), as on the article.
 */
function useFirstTipKit(): Kit | undefined {
  const [kit, setKit] = useState<Kit | undefined>()
  useEffect(() => {
    if (process.env.NEXT_PUBLIC_FIRST_TIP !== 'passkey') return
    let live = true
    import('@/components/read/firstTipKit').then(
      (module) => {
        if (live) setKit(() => module.firstTipKit)
      },
      () => {}
    )
    return () => {
      live = false
    }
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
  if (useOwnPage(userId) !== false) return null
  return (
    // One island per article: a press held for one writer's article is
    // never sent for another's, whatever the router keeps mounted. Drawn
    // again once the first tip's kit arrives (its bar's hooks are the
    // kit's), before a reader can press.
    <ReaderIsland
      key={kit ? `${article.id}:first-tip` : article.id}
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

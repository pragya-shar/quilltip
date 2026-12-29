'use client'

import { useEffect, useState, useSyncExternalStore } from 'react'
import type { Id } from '@/convex/_generated/dataModel'
import { AppLink } from '@/system/components/AppLink'
import { Button } from '@/system/components/Button'
import { Dock } from '@/shell/Dock'
import { useBalanceReading } from '@/shell/balance'
import { ReaderIsland } from '@/components/read/ReaderIsland'
import type { IslandArticle } from '@/components/read/readModel'
import type { TipFirstPaint } from '@/components/read/tipFirstPaint'
import type { UseFirstTipBar } from '@/components/read/firstTipKit'
import type { KeptOffer, Offer } from './KeptOffer'
import { tipWaitsFor } from './pressedTip'
import { useOwnPage } from './useOwnPage'

/** The dock's testnet line, the short form, always shown on this page. */
const TESTNET_SHORT = 'Stellar testnet. No cash value.'

/** How long the dock waits for its code. Then it draws the bar without the
 * first tip, so a load that never ends leaves no page without one. */
export const KIT_WAIT_MS = 3_000

/** Looked at again on each draw: nothing tells of a change in it. */
const never = () => () => {}

type Kit = { useBar: UseFirstTipBar }

/**
 * The dock's code (./dockCode), loaded after the page, so the page's first
 * load carries none of it. `kit`: a newcomer's first tip on this page, as on
 * the article: the same sheet, for the article this dock names. Undefined
 * while it loads; null with the path off, or when it did not load in time.
 * The first answer stands, so the bar is drawn once. `Kept` takes back the
 * offer a sign-in left, also when it comes late: no bar is drawn again.
 */
function useDockCode() {
  const [kit, setKit] = useState<Kit | null | undefined>(
    process.env.NEXT_PUBLIC_FIRST_TIP === 'passkey' ? undefined : null
  )
  const [Kept, setKept] = useState<typeof KeptOffer>()
  useEffect(() => {
    const answer = (next: Kit | null) =>
      setKit((now) => (now === undefined ? next : now))
    const limit = setTimeout(answer, KIT_WAIT_MS, null)
    import('./dockCode').then(
      (code) => {
        answer(code.firstTipKit ?? null)
        setKept(() => code.KeptOffer)
      },
      () => answer(null)
    )
    return () => clearTimeout(limit)
  }, [])
  return { kit, Kept }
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
  const { kit, Kept } = useDockCode()
  const [offer, setOffer] = useState<Offer | null>(null)
  // Drawn once the first tip's kit is known: the bar's hooks are the kit's,
  // so a bar drawn before it would be drawn again, and a press made on it
  // in between would be lost.
  const drawn = useOwnPage(userId) === false && kit !== undefined
  // A tip pressed here before this sign-in, and not the code that offers it
  // again: no tip button then, because it would not know the amount that was
  // pressed. The way on is the article, until that code comes.
  const signedIn = useBalanceReading().auth === 'signed-in'
  const waits = useSyncExternalStore(never, tipWaitsFor, () => null)
  // Remembered for this writer's page: another tab that signs in as somebody
  // else drops the tip, and that is said here.
  const [last, setLast] = useState<{ writer: string; account: string }>()
  if (waits && (last?.account !== waits || last.writer !== userId))
    setLast({ writer: userId, account: waits })
  const waited = last?.writer === userId ? last.account : null
  const unknown = signedIn && !Kept && !!waited
  return (
    <>
      {Kept ? (
        <Kept
          userId={userId}
          articleId={article.id}
          waited={waited}
          onOffer={setOffer}
        />
      ) : null}
      {drawn && unknown ? (
        <Dock className="qt-read__dock">
          <Button variant="primary" block href={article.href}>
            Open the article to tip
          </Button>
        </Dock>
      ) : drawn ? (
        // One island per article: a press held for one writer's article is
        // never sent for another's, whatever the router keeps mounted.
        <ReaderIsland
          key={article.id}
          article={article}
          tip={tip}
          lines={false}
          newcomerKit={kit}
          ceiling={offer?.cents}
          goneNote={offer?.gone}
          note={
            <>
              {offer?.said}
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
      ) : null}
    </>
  )
}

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
import {
  CHECK_FAILED,
  anyPressed,
  tipWaitsFor,
  waitingArticle,
} from './pressedTip'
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
 * tip a sign-in left, also when it comes late: no bar is drawn again.
 * `late`: the code did not come in time, or not at all.
 */
function useDockCode(wanted: boolean) {
  const [kit, setKit] = useState<Kit | null | undefined>(
    process.env.NEXT_PUBLIC_FIRST_TIP === 'passkey' ? undefined : null
  )
  const [Kept, setKept] = useState<typeof KeptOffer>()
  const [late, setLate] = useState(false)
  useEffect(() => {
    if (!wanted && !anyPressed()) return
    const answer = (next: Kit | null) =>
      setKit((now) => (now === undefined ? next : now))
    const without = () => {
      answer(null)
      setLate(true)
    }
    const limit = setTimeout(without, KIT_WAIT_MS)
    import('./dockCode').then((code) => {
      clearTimeout(limit)
      answer(code.firstTipKit ?? null)
      setKept(() => code.KeptOffer)
    }, without)
    return () => clearTimeout(limit)
  }, [wanted])
  return { kit, Kept, late }
}

/**
 * The dock: the article view's tip bar for the writer's newest article
 * whose tips are on, with no line to choose, so it reads "Tip {first
 * name} $1". "Newest" is said only when it is the newest published one.
 * None in the writer's own view, nor while it is not known whose page
 * this is.
 *
 * A tip pressed here before a sign-in keeps its own article
 * (`KeptOffer`): the dock tips that one, also with a newer one out, and
 * draws no tip button until it is known whether it can.
 */
export function WriterDock({
  userId,
  article,
  tip,
  firstName,
  newest,
}: {
  userId: Id<'users'>
} & (
  | {
      article: IslandArticle
      tip: TipFirstPaint
      firstName: string
      /** The article is the writer's newest published one. */
      newest: boolean
    }
  /** Nothing to tip here now, but for what was pressed before a sign-in. */
  | { article: null; tip?: never; firstName?: never; newest?: never }
)) {
  const { kit, Kept, late } = useDockCode(!!article)
  // Undefined until the code that takes a tip back has looked.
  const [offer, setOffer] = useState<Offer | null>()
  // Drawn once the first tip's kit is known: the bar's hooks are the kit's,
  // so a bar drawn before it would be drawn again, and a press made on it
  // in between would be lost.
  const drawn = useOwnPage(userId) === false && kit !== undefined
  const signedOut = useBalanceReading().auth === 'signed-out'
  const waits = useSyncExternalStore(never, tipWaitsFor, () => null)
  // Remembered for this writer's page: another tab that signs in as somebody
  // else drops the tip, and that is said here.
  const [last, setLast] = useState<{ writer: string; account: string }>()
  if (waits && (last?.account !== waits || last.writer !== userId))
    setLast({ writer: userId, account: waits })
  const waited = last?.writer === userId ? last.account : null
  // A tip waits, and not the code that asks about its article: no tip button
  // then, because it would name another article or a larger amount.
  const unknown = !signedOut && !!waited && offer === undefined
  // Never one writer's article on another's page, not for a moment.
  const pressed =
    offer?.pressed?.article.writer.id === userId ? offer.pressed : undefined
  const shown = pressed?.article ?? article
  const paint = pressed?.tip ?? tip
  return (
    <>
      {Kept ? (
        <Kept userId={userId} waited={waited} onOffer={setOffer} />
      ) : null}
      {!drawn ? null : unknown ? (
        late ? (
          <Dock className="qt-read__dock">
            {article && waitingArticle() === article.id ? (
              <Button variant="primary" block href={article.href}>
                Open the article to tip
              </Button>
            ) : (
              // The tip waits on in this tab: a new load asks again.
              <>
                <p className="qt-read__dock-line" role="status">
                  {CHECK_FAILED}
                </p>
                <Button
                  variant="secondary"
                  block
                  onClick={() => window.location.reload()}
                >
                  Try again
                </Button>
              </>
            )}
          </Dock>
        ) : null
      ) : offer?.instead && !pressed ? (
        offer.instead
      ) : shown && paint ? (
        // One island per article: a press held for one writer's article is
        // never sent for another's, whatever the router keeps mounted.
        <ReaderIsland
          key={shown.id}
          article={shown}
          tip={paint}
          lines={false}
          newcomerKit={kit}
          ceiling={pressed?.cents}
          goneNote={offer?.instead}
          note={
            <>
              {offer?.said}
              Goes to{' '}
              <AppLink
                href={shown.href}
                className="qt-link"
                data-variant="inline"
              >
                <bdi>{shown.title}</bdi>
              </AppLink>
              {newest && shown.id === article.id
                ? `, ${firstName}’s newest article.`
                : '.'}{' '}
              <span className="qt-read__dock-testnet">{TESTNET_SHORT}</span>
            </>
          }
        />
      ) : null}
    </>
  )
}

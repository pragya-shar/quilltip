'use client'

import type { UseFirstTipBar } from './firstTipKit'
import type { Id } from '@/convex/_generated/dataModel'
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type ReactNode,
} from 'react'
import { Button } from '@/system/components/Button'
import { useBalanceReading } from '@/shell/balance'
import type { KeptLine } from '@/hooks/read/useKeptLines'
import { EmptyState } from '@/system/components/EmptyState'
import { showToast } from '@/system/toast'
import { lazyPart, preloadWhenIdle } from '@/system/lazyPart'
import type { PassageActions } from '@/hooks/passages/usePassageActions'
import { useTippedLines } from '@/hooks/read/tippedLines'
import {
  statusAfter,
  type ArticleViewStatus,
} from '@/hooks/read/useArticleView'
import type { ChosenLine, LineEngineApi, SharedLine } from './LineEngine'
import { LineActsPart } from './lineActsPart'
import { LiveBoundary } from './LiveBoundary'
import { ArticleViewRead, KeptLinesRead } from './LiveReads'
import type { LiveTipProps, LiveTipValue } from './LiveTip'
import { loadLiveTip } from './liveTipLoader'
import type { PaintedSpan } from './paintPassages'
import { READ_BODY_ID } from './readIds'
import type { IslandArticle } from './readModel'
import { TipBar, type SentTip } from './TipBar'
import type { TipFirstPaint } from './tipFirstPaint'
import { useBarLine } from './useBarLine'
import { useHeldTip } from './useHeldTip'

/**
 * The lines (choosing, marks, the tick, anchors, the place, resumed
 * intents): loaded after the page is interactive, never before the text.
 */
const LineEngine = lazyPart(() =>
  import('./LineEngine').then((module) => module.LineEngine)
).Part

const body = () => document.getElementById(READ_BODY_ID)

/**
 * Everything on the article that needs a script, attached beside the
 * server text: the tip bar and the receipt, the kept lines, and a quiet
 * note if the article changed since the page was rendered. The lines
 * themselves (`LineEngine`) load after the page is interactive.
 */
export function ReaderIsland({
  article,
  tip,
  lines = true,
  note,
  fine,
  landing,
  newcomerKit,
}: {
  article: IslandArticle
  /** The tip bar's first paint, from the server. */
  tip: TipFirstPaint
  /** False on a page without the article's text (the writer page): no
   * lines to choose, keep or mark, so the bar tips the whole article. */
  lines?: boolean
  /** One fine line under the tip bar's row. */
  note?: ReactNode
  /** What a signed-out tip is and agrees to (`ColdFine`). */
  fine?: ReactNode
  /** A shared line's page: the line to choose once the lines load, or
   * null to open at the top with nothing chosen. */
  landing?: SharedLine | null
  /** A newcomer's first tip for the tip bar: the article view passes it;
   * no other page imports it. */
  newcomerKit?: { useBar: UseFirstTipBar } | null
}) {
  // Lines tipped on this visit, marked from the press, and the reader's
  // earlier tips on this article, from the money layer's read.
  const [tippedHere, setTipped] = useState<PaintedSpan[]>([])
  const tippedBefore = useTippedLines(article.id)
  const signedIn = useBalanceReading().auth === 'signed-in'
  // The reader's kept lines, read live; a failed read keeps none marked.
  const [keptOnServer, setKeptOnServer] = useState<KeptLine[] | undefined>()
  const [kept, setKept] = useState<
    (PaintedSpan & { id: Id<'highlights'>; text: string })[]
  >([])
  // Kept lines come back from the server on every open; a Keep or a
  // removal here shows at once and is confirmed when the server answers.
  useEffect(() => {
    if (keptOnServer) setKept(keptOnServer)
  }, [keptOnServer])

  // The chosen line, as the engine reports it.
  const [passage, setPassage] = useState<ChosenLine | null>(null)
  // The bar's target: the chosen line, or the line a tip is in flight for.
  const { barLine, onHoldLine } = useBarLine(passage)
  // Keep and Share are there by the time a reader chooses a line: asked
  // for once the page is idle, at the first sign of a choice (a press or a
  // selection starting in the text), and with each new chosen line, by
  // pointer or by keys, so a load that failed comes back with the next line.
  useEffect(() => (lines ? preloadWhenIdle(LineActsPart) : undefined), [lines])
  useEffect(() => {
    if (passage) LineActsPart.preload()
  }, [passage])
  useEffect(() => {
    const text = lines ? body() : null
    if (!text) return
    const ask = () => LineActsPart.preload()
    text.addEventListener('pointerdown', ask, { passive: true })
    text.addEventListener('selectstart', ask)
    return () => {
      text.removeEventListener('pointerdown', ask)
      text.removeEventListener('selectstart', ask)
    }
  }, [lines])
  const engine = useRef<LineEngineApi>(null)
  const clear = useCallback(() => engine.current?.clear(), [])
  const holdBand = useCallback(
    (span: PaintedSpan, options?: { ms?: number }) =>
      engine.current?.holdBand(span, options) ?? null,
    []
  )
  // While a tip is held, queued or sending, no line can be chosen or let go.
  const [locked, setLocked] = useState(false)
  // Keep's mutations come with the chosen line's actions (`LineActsPart`),
  // set once their code is here.
  const [actions, setActions] = useState<PassageActions | null>(null)

  // The text never waits for this: a note only if the article moved on.
  // A failed read is `unknown`: the text stays, tipping closes. The read is
  // asked again on its own, and tipping opens when it answers (#663).
  const [status, setStatus] = useState<ArticleViewStatus>('server')
  const onStatus = useCallback(
    (next: ArticleViewStatus) => setStatus((now) => statusAfter(now, next)),
    []
  )
  const serverVersion = useMemo(
    () => ({ _id: article.id, ...article.version }),
    [article.id, article.version]
  )
  const statusUnknown = useCallback(() => setStatus('unknown'), [])
  const keptUnread = useCallback(() => setKeptOnServer(undefined), [])
  const said = useRef(false)
  useEffect(() => {
    // Away from the article (the writer page), its edits are not news.
    if (said.current || status !== 'changed' || !lines) return
    said.current = true
    showToast({
      title: 'This article was updated.',
      tone: 'info',
      action: { label: 'Reload', onAction: () => window.location.reload() },
    })
  }, [status, lines])
  // Unpublished or deleted since the page was rendered: its text leaves the
  // page at once (a cached server copy can be up to a minute old).
  const gone = status === 'gone'
  useEffect(() => {
    if (!gone || !lines) return
    body()?.replaceChildren()
    for (const node of document.querySelectorAll<HTMLElement>(
      '.qt-read__article, .qt-read__next'
    ))
      node.hidden = true
  }, [gone, lines])

  // The tip bar's money layer loads after the page (never in its first
  // load); until it reports, the bar draws the server's first paint and
  // takes a press to hand over once it is ready.
  const [Live, setLive] = useState<ComponentType<LiveTipProps> | null>(null)
  const [live, setLiveValue] = useState<LiveTipValue | null>(null)
  const [liveFailed, setLiveFailed] = useState(false)
  // A new boundary for each load, so Try again draws the code afresh.
  const [liveRun, setLiveRun] = useState(0)
  // A tip on its way when the code throws stays "checking" (useHeldTip).
  const held = useHeldTip(setLiveValue)
  const onLive = held.onLive
  const heldPhase = held.phase
  const liveThrew = useCallback(() => {
    held.threw()
    setLiveValue(null)
    setLive(null)
    setLiveFailed(true)
  }, [held])
  const loadLive = useCallback(() => {
    setLiveFailed(false)
    setLiveRun((run) => run + 1)
    loadLiveTip().then(
      (module) => setLive(() => module.LiveTip),
      () => setLiveFailed(true)
    )
  }, [])
  useEffect(() => {
    if (tip.control) loadLive()
  }, [tip.control, loadLive])

  const [arrivalArmed, setArrivalArmed] = useState(false)
  const arrivalDone = useCallback(() => setArrivalArmed(false), [])
  const [resumeCeiling, setResumeCeiling] = useState<number | null>(null)

  const onSent = useCallback(
    (sent: SentTip) => {
      const span = sent.passage
      if (span) {
        setTipped((list) => [
          ...list,
          { startOffset: span.startOffset, endOffset: span.endOffset },
        ])
        requestAnimationFrame(() => engine.current?.keepInView(span))
      }
      clear()
    },
    [clear]
  )

  // The receipt covers more than the bar did: the line it is for comes up
  // above it.
  const onReceipt = useCallback((line: ChosenLine | null) => {
    if (line) engine.current?.keepInView(line)
  }, [])

  // Keep is a toggle on the chosen line (KeepButton). A kept line keeps
  // its highlight id, so letting it go removes that highlight.
  const [keepPending, setKeepPending] = useState(false)
  // Kept only where the kept text is the chosen line's: after an edit, a
  // kept row at these offsets may name another sentence.
  const keptHere = passage
    ? kept.find(
        (k) =>
          k.startOffset === passage.startOffset &&
          k.endOffset === passage.endOffset &&
          k.text === passage.text
      )
    : undefined
  // A press is carried out with Keep's mutations, once, when they are here
  // (they come with the chosen line's actions): at once, or after their code
  // arrives (a press as the row is drawn, a keep resumed after sign-in).
  // Saving shows until it is done.
  const [waiting, setWaiting] = useState<{
    run: (mutations: PassageActions) => Promise<unknown>
  } | null>(null)
  const press = useCallback(
    (run: (mutations: PassageActions) => Promise<unknown>) => {
      setKeepPending(true)
      setWaiting({ run })
      LineActsPart.preload()
    },
    []
  )
  useEffect(() => {
    if (!waiting || !actions) return
    setWaiting(null)
    void waiting.run(actions).finally(() => setKeepPending(false))
  }, [waiting, actions])
  // Their code did not come after its retries: a waiting press is said to
  // have failed, once, and forgotten, so it never lands on a later line.
  const partStatus = LineActsPart.useStatus()
  useEffect(() => {
    if (partStatus !== 'failed' || !waiting) return
    setWaiting(null)
    setKeepPending(false)
    showToast({ title: 'That did not save. Try again.', tone: 'failure' })
  }, [partStatus, waiting])
  // With a line chosen and nothing waiting, the reader is told once per
  // failed load; the row keeps its room, empty.
  useEffect(() => {
    if (partStatus === 'failed' && barLine && !waiting)
      showToast({
        title:
          'Keep and Share did not load. Choose the line again to try again.',
        tone: 'failure',
      })
    // Once per failure: not again for each line or press while it lasts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [partStatus])
  const keepLine = useCallback(
    async (mutations: PassageActions, line: ChosenLine) => {
      const id = await mutations.keep(article.id, line)
      if (id !== null)
        setKept((list) => [
          ...list,
          {
            startOffset: line.startOffset,
            endOffset: line.endOffset,
            text: line.text,
            id,
          },
        ])
    },
    [article.id]
  )
  const onKeepChange = (next: boolean) => {
    if (next && passage) press((mutations) => keepLine(mutations, passage))
    else if (!next && keptHere)
      press(async (mutations) => {
        if (await mutations.remove(keptHere.id))
          setKept((list) => list.filter((k) => k !== keptHere))
      })
  }
  // A keep resumed after sign-in: kept for the line the engine chose again.
  const onResumedKeep = useCallback(
    (line: ChosenLine) => press((mutations) => keepLine(mutations, line)),
    [press, keepLine]
  )

  // Gone from the writer page's dock: no bar, and no message about an
  // article the reader is not on.
  if (gone && !lines) return null
  if (gone)
    return (
      <EmptyState
        title="This article is not here"
        body="It may have been unpublished or moved."
        action={
          <Button variant="primary" href="/">
            Go to Today
          </Button>
        }
      />
    )

  const liveReads = (
    <>
      <LiveBoundary
        retry
        onError={statusUnknown}
        answered={status !== 'unknown'}
      >
        <ArticleViewRead
          username={article.writer.username}
          slug={article.slug}
          server={serverVersion}
          onStatus={onStatus}
        />
      </LiveBoundary>
      <LiveBoundary
        retry
        onError={keptUnread}
        answered={keptOnServer !== undefined}
      >
        <KeptLinesRead
          articleId={article.id}
          signedIn={signedIn && lines}
          onLines={setKeptOnServer}
        />
      </LiveBoundary>
    </>
  )

  return (
    <>
      {liveReads}
      {lines ? (
        <LineEngine
          article={article}
          locked={locked}
          kept={kept}
          keptOnServer={keptOnServer}
          tippedHere={tippedHere}
          tippedBefore={tippedBefore.lines}
          onPassage={setPassage}
          onKeep={onResumedKeep}
          onResumeCeiling={setResumeCeiling}
          onArrival={setArrivalArmed}
          landing={landing}
          api={engine}
        />
      ) : null}
      {/* An id that is not a document id gets no tip control. */}
      {tip.control && Live ? (
        <LiveBoundary key={liveRun} onError={liveThrew}>
          <Live article={article} passage={barLine} onLive={onLive} />
        </LiveBoundary>
      ) : null}
      {tip.control ? (
        <TipBar
          article={article}
          firstPaint={tip}
          live={live}
          liveFailed={liveFailed}
          heldPhase={heldPhase}
          onRetryLive={loadLive}
          passage={barLine}
          selectionMatches={(line, press) =>
            engine.current?.selectionMatches(line, press) ?? true
          }
          kept={Boolean(keptHere)}
          keepPending={keepPending}
          onKeepChange={onKeepChange}
          onLockChange={setLocked}
          onHoldLine={onHoldLine}
          onSent={onSent}
          onReceipt={onReceipt}
          arrivalArmed={arrivalArmed}
          onArrivalDone={arrivalDone}
          resumeCeiling={resumeCeiling}
          holdBand={holdBand}
          note={note}
          fine={fine}
          startOpen={!!landing}
          onKeepActions={setActions}
          away={!lines}
          newcomerKit={newcomerKit}
          closed={status === 'unknown'}
        />
      ) : null}
    </>
  )
}

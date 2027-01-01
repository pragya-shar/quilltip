'use client'

import type { UseFirstTipBar } from './firstTipKit'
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
import { showToast } from '@/system/toast'
import { lazyPart, preloadWhenIdle } from '@/system/lazyPart'
import { type TippedLine, useTippedLines } from '@/hooks/read/tippedLines'
import {
  statusAfter,
  type ArticleViewStatus,
} from '@/hooks/read/useArticleView'
import type { ChosenLine, LineEngineApi, SharedLine } from './LineEngine'
import type { KeptRow } from './LineActs'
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
  const [tippedHere, setTipped] = useState<TippedLine[]>([])
  const tippedBefore = useTippedLines(article.id)
  const signedIn = useBalanceReading().auth === 'signed-in'
  // The reader's kept lines, read live; a failed read keeps none marked.
  const [keptOnServer, setKeptOnServer] = useState<KeptLine[] | undefined>()
  const [kept, setKept] = useState<KeptRow[]>([])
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
          {
            text: span.text,
            startOffset: span.startOffset,
            endOffset: span.endOffset,
          },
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

  // Keep is a toggle on the chosen line, carried out in its part
  // (`LineActs`), which the island hands its Keep state: a save under way,
  // and a keep resumed after sign-in, waiting for a part drawn for its line
  // (also through a failed load, so Try again still keeps the line); it
  // ends when carried out or when the page is left.
  const [keepPending, setKeepPending] = useState(false)
  const [resumed, setResumed] = useState<{
    line: ChosenLine
    forAccount: string
  } | null>(null)
  const onResumedKeep = useCallback(
    (line: ChosenLine, forAccount: string) => setResumed({ line, forAccount }),
    []
  )
  // Their code did not come after its retries: with a line chosen, the
  // reader is told once per failed load (the row keeps its room, empty);
  // choosing a line again, or Try again, asks again.
  const partStatus = LineActsPart.useStatus()
  useEffect(() => {
    if (partStatus !== 'failed' || !barLine) return
    showToast({
      title: 'This did not load.',
      tone: 'failure',
      action: { label: 'Try again', onAction: LineActsPart.preload },
    })
    // Once per failure: not again for each line while it lasts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [partStatus])

  // Gone from the writer page's dock: no bar, and no message about an
  // article the reader is not on.
  if (gone && !lines) return null
  // What `EmptyState` (system/components/EmptyState.tsx) draws for this
  // title, body and action, written out: this is the only place of the
  // article page that would load that component, and the page's first load
  // has no room for it (scripts/read/island-gone-notice.test.ts holds the
  // two to one HTML).
  if (gone)
    return (
      <div className="qt-empty">
        <p className="qt-empty__title">This article is not here</p>
        <p className="qt-empty__body">It may have been unpublished or moved.</p>
        <div className="qt-empty__action">
          <Button variant="primary" href="/">
            Go to Today
          </Button>
        </div>
      </div>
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
          tippedBefore={live?.tippedLines ?? tippedBefore.lines}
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
          <Live
            article={article}
            passage={barLine}
            unpriced={!tip.offer}
            onLive={onLive}
          />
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
          keep={{
            kept,
            setKept,
            pending: keepPending,
            setPending: setKeepPending,
            resumed,
            setResumed,
          }}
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
          away={!lines}
          newcomerKit={newcomerKit}
          closed={status === 'unknown'}
        />
      ) : null}
    </>
  )
}

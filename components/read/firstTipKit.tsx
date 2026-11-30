'use client'

import dynamic from 'next/dynamic'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { SignInIntent } from '@/lib/auth/intent'
import type { Money } from '@/lib/payments/types'
import { holdPressedLook } from '@/shell/sheets/pressedOpener'
import type { FirstTipState } from '@/shell/firstTipState'
import type { TipController } from '@/hooks/read/payments'
import type { ChosenLine } from './LineEngine'
import type { IslandArticle } from './readModel'

/** A build with the first-tip path on (NEXT_PUBLIC_FIRST_TIP=passkey). */
const FIRST_TIP = process.env.NEXT_PUBLIC_FIRST_TIP === 'passkey'

/**
 * A part's plain fall-back when its code does not load (`import(…).catch`):
 * a failed chunk never reaches the route's error page, so the article stays.
 */
export const fallbackTo =
  <C,>(fallback: unknown) =>
  (): { default: C } => ({ default: fallback as C })

type Handoff = typeof import('./FirstTipHandoff').default
type View = typeof import('./FirstTipView').default

/** The first tip's bar code, once a press loaded it. The bar draws the
 * hand-off and the view only after that (`on`). */
let bar: typeof import('@/shell/firstTipBar') | undefined

/**
 * The hand-off and the view when their code did not load (a deploy changed
 * the files, say): plain words from the store, so the article stays and the
 * reader is told where the tip stands. A ready tip that this bar cannot send
 * ends as not sent, never as silence.
 */
export function FirstTipStandIn({
  part,
  articleId,
  onState,
}: {
  part?: 'opening' | 'note'
  articleId: string
  onState?: (state: FirstTipState) => void
}) {
  const now = bar!.useFirstTip(articleId)
  useEffect(() => {
    if (!onState) return
    onState(now)
    if (now.phase === 'ready') bar!.dropFirstTip(now.id)
  }, [now, onState])
  const words =
    part === 'opening'
      ? (now.phase === 'opening' || now.phase === 'ready') &&
        'Opening your account'
      : part &&
        now.phase === 'refused' &&
        now.notSent &&
        'The tip was not sent.'
  return words ? (
    <p className="qt-read__dock-line" role="status">
      {words}
    </p>
  ) : null
}

// Loaded once a first-tip press opened the sheet; never with the path off.
const FirstTipHandoff = FIRST_TIP
  ? dynamic(
      () =>
        import('./FirstTipHandoff').catch(fallbackTo<Handoff>(FirstTipStandIn)),
      { ssr: false }
    )
  : () => null
const FirstTipView = FIRST_TIP
  ? dynamic(
      () => import('./FirstTipView').catch(fallbackTo<View>(FirstTipStandIn)),
      { ssr: false }
    )
  : () => null

const IDLE: FirstTipState = { phase: 'idle' }

/** A line's place in the article, the same for the store's copy of it. */
const placeOf = (line: { startOffset: number; endOffset: number }) =>
  `${line.startOffset}-${line.endOffset}`

/**
 * A newcomer's first tip, as the tip bar uses it. The bar passes its own
 * values in order (short to minify), so the page carries as little of the
 * first tip as it can.
 */
export type FirstTipBar = {
  /** A first tip is under way here: the bar is busy, and holds its line. */
  held: boolean
  /** The line to hold and hand over: the store's tip's own while held. */
  line: (shown: ChosenLine | null) => ChosenLine | null
  /** While the bar sends a handed first tip: its words, kept until Sent. */
  sending: (state: { phase: string; amount?: Money }) => {
    phase: 'other'
    words: string
    amount: Money
    busy: boolean
    detail?: string
  } | null
  /** From the tap: the press drawn as pressed (and busy, for assistive
   * technology) until it is answered. */
  hold: (opener: Element | null) => () => void
  /** For a signed-out reader: the first tip's code, before any press. */
  preload: () => void
  /** True when the first-tip sheet takes this press (it answers it). */
  open: (
    intent: SignInIntent,
    passage: ChosenLine | null,
    title: string,
    toSignIn: () => void,
    release: () => void
  ) => boolean
  /** In the control's place while the account opens (`opening`), or the
   * unsent note above the usual button (`note`). */
  view: (
    part: 'opening' | 'note',
    article: IslandArticle,
    passage: ChosenLine | null,
    phase: string,
    onSaid: (words: string) => void,
    peek: boolean
  ) => ReactNode
  /** The hand-off of a ready tip to the bar's controller. */
  handoff: (
    article: IslandArticle,
    passage: ChosenLine | null,
    phase: string,
    checking: boolean,
    ready: boolean,
    tip: Pick<TipController, 'target' | 'amount' | 'setAmount'>,
    sendable: boolean,
    send: (line: ChosenLine | null) => void,
    onHanded: () => void,
    onSaid: (words: string) => void
  ) => ReactNode
}

/** The bar's half of a first tip. The article page passes it to the bar
 * (components/read/ArticleIsland.tsx); no other page imports it. */
function useFirstTipBar(): FirstTipBar {
  // The store's state, reported by the hand-off (mounted from the press).
  const [newcomer, setNewcomer] = useState(IDLE)
  const [on, setOn] = useState(false)
  /** The lines first-tip presses were made on, by their place: the line
   * held and handed over is the one the store's tip names, whatever the
   * page draws meanwhile and whatever was pressed since. */
  const lines = useRef(new Map<string, ChosenLine>())
  const held =
    newcomer.phase === 'opening' ||
    newcomer.phase === 'ready' ||
    newcomer.phase === 'handed'
  const tipLine =
    'passage' in newcomer && newcomer.passage
      ? lines.current.get(placeOf(newcomer.passage))
      : undefined
  const own = (shown: ChosenLine | null) => (held && tipLine ? tipLine : shown)
  return {
    held,
    line: own,
    sending: (state) =>
      newcomer.phase === 'handed' &&
      newcomer.detail &&
      state.amount &&
      (state.phase === 'holding' || state.phase === 'sending')
        ? {
            phase: 'other',
            words: 'Sending',
            amount: state.amount,
            busy: true,
            detail: newcomer.detail,
          }
        : null,
    hold: (opener) => {
      const release = holdPressedLook(opener)
      opener?.setAttribute('aria-busy', 'true')
      return () => {
        release()
        opener?.removeAttribute('aria-busy')
      }
    },
    preload: () => {
      void import('@/shell/firstTipBar').catch(() => {})
    },
    open(intent, passage, title, toSignIn, release) {
      if (passage) lines.current.set(placeOf(passage), passage)
      void import('@/shell/firstTipBar')
        .then((m) =>
          (bar = m).openFirstTip(intent, {
            anchor: passage?.anchor ?? null,
            articleTitle: title,
          })
        )
        .then((opened) => {
          if (opened) setOn(true)
          else toSignIn()
        }, toSignIn)
        // The sheet (or sign-in, when the first tip's code did not load)
        // has answered the press.
        .finally(release)
      return true
    },
    view: (part, article, passage, phase, onSaid, peek) =>
      on &&
      (part === 'note'
        ? !peek
        : // And while the ready tip waits for this bar's balance (up to
          // the store's READY_WAIT_MS): never a still button, no words.
          newcomer.phase === 'opening' || newcomer.phase === 'ready') ? (
        <FirstTipView
          part={part}
          newcomer={newcomer}
          article={article}
          passage={passage}
          phase={phase}
          onSaid={onSaid}
        />
      ) : null,
    handoff: (
      article,
      passage,
      phase,
      checking,
      ready,
      tip,
      sendable,
      send,
      onHanded,
      onSaid
    ) => {
      if (!on) return null
      return (
        <FirstTipHandoff
          article={article}
          onState={setNewcomer}
          ready={ready}
          passage={own(passage)}
          tip={tip}
          sendable={sendable}
          send={send}
          onHanded={onHanded}
          phase={phase}
          checking={checking}
          onSaid={onSaid}
        />
      )
    },
  }
}

/** The first-tip kit, for the article's tip bar; undefined with the path
 * off, so a build with it off carries none of this module's code. */
export const firstTipKit: { useBar: () => FirstTipBar } | undefined = FIRST_TIP
  ? { useBar: useFirstTipBar }
  : undefined

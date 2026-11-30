'use client'

import dynamic from 'next/dynamic'
import { useRef, useState, type ComponentType, type ReactNode } from 'react'
import type { SignInIntent } from '@/lib/auth/intent'
import type { Money } from '@/lib/payments/types'
import { paymentsStore } from '@/lib/payments/store'
import { holdPressedLook } from '@/shell/sheets/pressedOpener'
import type { FirstTipState } from '@/shell/firstTipState'
import type { ChosenLine } from './LineEngine'
import { targetsShown } from './targetsShown'
import FirstTipHandoffFallback from './FirstTipHandoffFallback'
import FirstTipViewFallback from './FirstTipViewFallback'

/** A build with the first-tip path on (NEXT_PUBLIC_FIRST_TIP=passkey). */
const FIRST_TIP = process.env.NEXT_PUBLIC_FIRST_TIP === 'passkey'

/**
 * A part's plain fall-back when its code does not load (`import(…).catch`):
 * a failed chunk never reaches the route's error page, so the article stays.
 */
export const fallbackTo =
  <P,>(fallback: ComponentType<P>) =>
  (): { default: ComponentType<P> } => ({ default: fallback })

// Loaded once a first-tip press opened the sheet; never with the path off.
const FirstTipHandoff = FIRST_TIP
  ? dynamic(
      () =>
        import('./FirstTipHandoff').catch(
          fallbackTo(FirstTipHandoffFallback as never)
        ),
      { ssr: false }
    )
  : () => null
const FirstTipView = FIRST_TIP
  ? dynamic(
      () =>
        import('./FirstTipView').catch(
          fallbackTo(FirstTipViewFallback as never)
        ),
      { ssr: false }
    )
  : () => null

const IDLE: FirstTipState = { phase: 'idle' }

/** A line's place in the article, the same for the store's copy of it. */
const placeOf = (line: { startOffset: number; endOffset: number }) =>
  `${line.startOffset}-${line.endOffset}`

/** What the bar passes the kit to draw a view. */
export type FirstTipViewDraw = {
  articleId: string
  writer: { name: string; firstName: string }
  /** The line the page shows now. */
  passage: ChosenLine | null
  phase: string
  onSaid: (words: string) => void
  peek: boolean
}

/** What the bar passes the kit to hand a ready tip over. */
export type FirstTipDraw = FirstTipViewDraw & {
  checking: boolean
  /** The bar's controller can send for a signed-in reader now. */
  ready: boolean
  target: unknown
  amountCents: number | null
  setAmount: (cents: number) => void
  /** The bar could send now (any line). */
  sendable: boolean
  send: (line: ChosenLine | null) => void
  onHanded: () => void
}

/** A newcomer's first tip, as the tip bar uses it. */
export type FirstTipBar = {
  /** A first tip is under way here: the bar is busy, and holds its line. */
  held: boolean
  /** The line to hold and hand over: the press's own while held. */
  line: (shown: ChosenLine | null) => ChosenLine | null
  /** While the bar sends a handed first tip: its words, kept until Sent. */
  sending: (state: { phase: string; amount?: Money }) => {
    phase: 'other'
    words: string
    amount: Money
    busy: boolean
    detail?: string
  } | null
  /** From the tap: the press drawn as pressed until it is answered. */
  hold: (opener: Element | null) => () => void
  /** True when the first-tip sheet takes this press (it answers it). */
  open: (
    intent: SignInIntent,
    passage: ChosenLine | null,
    toSignIn: () => void,
    release: () => void
  ) => boolean
  /** In the control's place while the account opens, or null. */
  opening: (draw: FirstTipViewDraw) => ReactNode
  /** The hand-off to the bar's controller. */
  handoff: (draw: FirstTipDraw) => ReactNode
  /** The unsent note above the usual button. */
  note: (draw: FirstTipViewDraw) => ReactNode
}

/** The bar's half of a first tip. The article view passes it to the bar;
 * no other page imports it. */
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
  const view = (part: 'opening' | 'note', draw: FirstTipViewDraw) => (
    <FirstTipView
      part={part}
      newcomer={newcomer}
      articleId={draw.articleId}
      writer={draw.writer}
      passage={draw.passage}
      phase={draw.phase}
      onSaid={draw.onSaid}
    />
  )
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
    hold: holdPressedLook,
    open(intent, passage, toSignIn, release) {
      if (passage) lines.current.set(placeOf(passage), passage)
      void import('@/shell/firstTipBar')
        .then((m) =>
          m.openFirstTip(intent, { anchor: passage?.anchor ?? null })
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
    // And while the ready tip waits for this bar's balance (up to the
    // store's READY_WAIT_MS): never a still button with no words.
    opening: (draw) =>
      on && (newcomer.phase === 'opening' || newcomer.phase === 'ready')
        ? view('opening', draw)
        : null,
    handoff: (draw) => {
      if (!on) return null
      const shown = own(draw.passage)
      return (
        <FirstTipHandoff
          articleId={draw.articleId}
          onState={setNewcomer}
          ready={draw.ready}
          passage={shown}
          amountCents={draw.amountCents}
          setAmount={draw.setAmount}
          sendable={
            (draw.target
              ? targetsShown(draw.target as never, draw.articleId, shown)
              : shown === null) && draw.sendable
          }
          send={draw.send}
          onHanded={draw.onHanded}
          phase={draw.phase}
          checking={draw.checking}
          onSaid={draw.onSaid}
          sessionUser={() => {
            paymentsStore.readSession()
            return paymentsStore.get().session?.split('|')[0] ?? null
          }}
        />
      )
    },
    note: (draw) => (on && !draw.peek ? view('note', draw) : null),
  }
}

/** The first-tip kit, for the article's tip bar; undefined with the path
 * off, so a build with it off carries none of this module's code. */
export const firstTipKit: { useBar: () => FirstTipBar } | undefined = FIRST_TIP
  ? { useBar: useFirstTipBar }
  : undefined

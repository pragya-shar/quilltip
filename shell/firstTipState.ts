import { useSyncExternalStore } from 'react'
import type { IntentAmount, IntentPassage } from '@/lib/auth/intent'
import type { FirstTipRequest } from '@/lib/payments/types'

/**
 * The first tip's state and its switch, with no logic: what every page may
 * read in its first load (the balance item, the tip bar). The rules that
 * change it (timers, hand-off, refusals) live in ./firstTip, which loads
 * only once a first tip starts.
 */
/** What a bar on another article says of this tip: its amount as the
 * button said it, its writer, and its article's title when known. */
export type FirstTipAbout = {
  amount: string
  writer: string
  title: string | null
}

export type FirstTipState =
  | { phase: 'idle' }
  | {
      phase: 'opening'
      id: string
      articleId: string
      passage: IntentPassage | null
      amount: IntentAmount
      /** The words under "Sending $1". */
      detail: string
      /** The button's word instead of "Sending": a reloaded page that
       * cannot yet read what became of a held first tip says "Checking". */
      words?: string
      /** The request its gift ask names it by, from before that ask leaves:
       * the server may list the tip before it answers. */
      requestId?: string
      about?: FirstTipAbout
    }
  | {
      phase: 'ready'
      id: string
      articleId: string
      passage: IntentPassage | null
      amount: IntentAmount
      /** One sentence the bar shows with the Sent result, once. */
      note?: string
      /** The wait's words, kept under "Sending $1" until Sent. */
      detail?: string
      /** The user the new account signed in as: the bar sends only from
       * that user's session. */
      account?: string | null
      about?: FirstTipAbout
      /** XLM's price in USD when the reader pressed: the bar's send is
       * judged against it, never against the price when the account is
       * ready. */
      priceUsd?: number
      /** When the reader pressed, by the wall clock: no bar takes it from
       * FIRST_TIP_FOR_MS on, however long the phone slept meanwhile. */
      pressedAt: number
      /** That moment on the page's clock, and the reader's tip number as the
       * page knew it then (`PressFacts`). Left out: not known. A first tip
       * from the sheet has no number (components/newcomer/firstPress.ts). */
      steady?: number | null
      seenRevision?: string | null
      /** The request the gift ask sent for this tip, with the server's
       * prepare when it made one: the bar sends under it only if its tip
       * is the same. */
      first?: FirstTipRequest
    }
  /** The bar took it and its controller is sending: still not accepted,
   * so no figure moves yet. Settled by the bar on acceptance or refusal
   * (`firstTip.settled`), or after HANDED_LIMIT_MS at the latest. */
  | {
      phase: 'handed'
      id: string
      articleId: string
      /** The request the bar sends it under (`first`), until its phase shows. */
      requestId?: string
      detail?: string
      about?: FirstTipAbout
    }
  /** Signed while the network costs too much for a first gift, and kept by
   * Quilltip until it is cheaper (shell/savedTip.ts). Not sent and not
   * accepted, so it is not under way: nothing waits for it here, and it
   * stays over reloads until the server ends it. */
  | {
      phase: 'saved'
      /** The request it was saved under. */
      id: string
      /** Whose tip it is: no other reader ever sees it. */
      reader: string
      articleId: string
      /** The article's address, for the way back to it; null when it is not
       * there to open. */
      path: string | null
      passage: IntentPassage | null
      amount: IntentAmount
      about: FirstTipAbout
      /** The moment it ends if it was not sent by then. */
      endsAt: number
      /** Saved in another browser: signing out of this one keeps it. */
      elsewhere?: true
    }
  /** Nothing was sent. `notSent`: the store ended it (no bar took it in
   * time, or the bar's session was another user's), not the sheet: the bar
   * says so, on this article, until the next press. */
  | {
      phase: 'refused'
      id: string
      articleId: string
      notSent?: true
      /** Ended at this phone's key step for a signed-in reader's press (no
       * answer): said as nothing sent, with the button back for the next
       * tap. */
      atKey?: true
      /** The press was let go because another tip of this reader may have come
       * since it was made: said as no new tip, never as no tip at all. */
      earlier?: true
      /** Said as "You were not charged.", never "Your account is ready.":
       * ended while the account was still opening (whether it opened is
       * not known), or by tipping going off before the tip was taken. */
      unconfirmed?: true
      /** The page stopped waiting for the account or its gift, and the sheet
       * says so: the bar offers the tip again, signed in
       * (`GIFT_UNASKED_ATTR`). */
      again?: true
      /** The ask to save it had no answer, so it may be saved: the next page
       * asks the server before it says anything of it. */
      unanswered?: true
      /** The page was reloaded while its tip was being saved, and the server
       * says that it is not saved: said so, never as "not sent", which a
       * saved tip is too. */
      unsaved?: true
      /** The same, and the server's data may lack the tip: nobody can tell
       * whether it was sent, and the words say only that. */
      lost?: true
      /** A saved tip that ended: why, in one sentence. */
      why?: string
      about?: FirstTipAbout
    }

type Listener = () => void

export const IDLE: FirstTipState = { phase: 'idle' }
let state: FirstTipState = IDLE
const listeners = new Set<Listener>()

/**
 * Switched on by the build (`NEXT_PUBLIC_FIRST_TIP=passkey`); a page or a
 * fixture may switch it on or off before any press.
 */
let enabled = process.env.NEXT_PUBLIC_FIRST_TIP === 'passkey'

export const firstTipState = {
  get: (): FirstTipState => state,
  subscribe(listener: Listener) {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  },
  enabled: () => enabled,
  setEnabled(on: boolean) {
    enabled = on
  },
  /** Only ./firstTip calls this. */
  write(next: FirstTipState) {
    state = next
    listeners.forEach((listener) => listener())
  },
}

/** Whether figures must wait: a first tip is on its way, not accepted. */
export function firstTipUnderWay(): boolean {
  const phase = state.phase
  return phase === 'opening' || phase === 'ready' || phase === 'handed'
}

/** A first tip is saved, not sent: no figure is on its way for it. */
export const firstTipSaved = () => state.phase === 'saved'

/** The first tip as this article's bar should show it. A saved one is shown
 * on every article: no other tip can be sent before it. */
export function useFirstTip(articleId: string): FirstTipState {
  const current = useSyncExternalStore(
    firstTipState.subscribe,
    firstTipState.get,
    () => IDLE
  )
  return 'articleId' in current &&
    (current.articleId === articleId || current.phase === 'saved')
    ? current
    : IDLE
}

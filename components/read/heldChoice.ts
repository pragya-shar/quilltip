import { useCallback, useEffect, useState } from 'react'
import {
  PAID,
  pendingForChoice,
  type PresentChoice,
  type RecentOutcome,
} from './pendingElsewhere'
import {
  EARLIER_CHECKING,
  EARLIER_FAILED,
  EARLIER_SENT,
  OWN_CHECKING,
  OWN_FAILED,
} from './refusalWords'

/** How long the button reads Sent for an earlier tip that was just
 * accepted: as long as for the bar's own tip (TipBar's `SENT_HOLD_MS`). */
export const EARLIER_SENT_MS = 3000

/** The request ids this page has used itself, for any control: a request
 * of this page is never called an earlier tip. */
const usedHere = new Set<string>()

/**
 * Notes the ids this page used: the controller's present request, and
 * every id of a tip on its way here that has one of them (a fresh prepare
 * gives a tip a new id; the outbox keeps the ones before).
 */
export function noteOwnIds(
  present: string | null,
  onWay: readonly (readonly string[])[]
) {
  if (present) usedHere.add(present)
  for (const ids of onWay)
    if (ids.some((id) => usedHere.has(id)))
      for (const id of ids) usedHere.add(id)
}

export const usedByThisPage = (requestId: string) => usedHere.has(requestId)

/** The request ids whose Sent this page has shown itself (the controller's
 * `sent` phase): a read that still lists one as open, or ends it later,
 * shows nothing more for it. */
const sentHere = new Set<string>()

export function noteSentHere(requestId: string | null) {
  if (requestId) sentHere.add(requestId)
}

export const sentByThisPage = (requestId: string) => sentHere.has(requestId)

type Holder = {
  priorSession?: true
  requestId: string
  own: boolean
  choice: string
  session: string | null
}

/** How the request that held the present choice ended. */
export type HoldEnd = {
  requestId: string
  outcome: 'sent' | 'failed'
  own: boolean
  /** The button still reads Sent (for EARLIER_SENT_MS). */
  face: boolean
  choice: string
  session: string | null
}

export type HoldTrack = { holder: Holder | null; end: HoldEnd | null }

export const NO_HOLD: HoldTrack = { holder: null, end: null }

export type HoldInput = {
  recent: readonly RecentOutcome[] | undefined
  choice: PresentChoice
  /** The controller is idle: the only phase whose button an earlier tip
   * holds. Any other phase is the bar's own (a press, its tip, a stop). */
  idle: boolean
  /** The signed-in pair: another account ends both. */
  session: string | null
  own: (requestId: string) => boolean
  /** A request whose end this page has shown already, or one its bar is
   * about to send itself: it neither holds the choice nor ends here. */
  shown?: (requestId: string) => boolean
}

const keyOf = ({ articleId, line, amountCents }: PresentChoice) =>
  amountCents === null
    ? null
    : `${articleId}|${amountCents}|${
        line ? `${line.startOffset}:${line.endOffset}:${line.text}` : ''
      }`

/**
 * The next step of the hold, from the last one and this render's facts.
 * Returns the same object when nothing changed.
 *
 * - The request that holds the present choice is remembered, for that
 *   choice and that account.
 * - When it no longer holds, the answer says how it ended: accepted or
 *   settled is `sent`; failed is `failed`, for a request of this page too.
 *   Gone from the answer, a read that failed or another account: no end at
 *   all. A request whose Sent this page has shown neither holds nor ends.
 * - An end stands for its choice, its account and until a press. Another
 *   amount or line, another account or a phase that is not idle ends it.
 */
export function followHold(track: HoldTrack, input: HoldInput): HoldTrack {
  const choice = keyOf(input.choice)
  const { session, idle, recent } = input
  let { holder, end } = track
  if (end && (end.choice !== choice || end.session !== session || !idle))
    end = null
  // Not idle: the bar shows its own phase; the hold waits for idle again.
  if (!idle)
    return end === track.end ? track : { holder: track.holder, end: null }
  const shown = input.shown ?? (() => false)
  if (
    holder &&
    (holder.choice !== choice ||
      holder.session !== session ||
      shown(holder.requestId))
  )
    holder = null
  const now = pendingForChoice(
    recent?.filter((each) => !shown(each.requestId)),
    input.choice,
    input.own
  )
  if (holder && now?.requestId !== holder.requestId) {
    const row = recent?.find((each) => each.requestId === holder!.requestId)
    const outcome = !row
      ? null
      : PAID.has(row.state)
        ? 'sent'
        : row.state === 'failed'
          ? 'failed'
          : null
    if (outcome)
      end = {
        requestId: holder.requestId,
        outcome,
        own: holder.own,
        face: outcome === 'sent',
        choice: holder.choice,
        session,
      }
    holder = null
  }
  if (now && choice !== null) {
    if (
      holder?.requestId !== now.requestId ||
      holder.own !== now.own ||
      holder.priorSession !== now.priorSession
    )
      holder = { ...now, choice, session }
    // A hold again: an end shown before is over.
    end = null
  }
  // A replacement can be accepted between two subscription updates,
  // even after the old id was shown as failed. Pending rows already
  // hold the button above. Follow only verified links in this answer.
  if (end?.outcome === 'failed' && recent) {
    const byId = (id: string) => recent.find((row) => row.requestId === id)
    let row = byId(end.requestId)
    // Same four-hop limit as the waiting tab. A missing or conflicting
    // result cannot confirm either success or failure.
    let remaining = 4
    while (row?.state === 'failed' && row.replacedByRequestId) {
      const id = row.replacedByRequestId
      if (remaining === 0 || shown(id)) {
        end = null
        break
      }
      remaining--
      row = byId(id)
      if (row?.state === 'failed') continue
      end =
        row && PAID.has(row.state)
          ? {
              ...end,
              requestId: id,
              own: end.own || input.own(id),
              outcome: 'sent',
              face: true,
            }
          : null
      break
    }
  }
  return holder === track.holder && end === track.end ? track : { holder, end }
}

/**
 * The hold of the present choice and how it ended, followed in the render
 * itself: a change in the answer changes the button in the same render,
 * with no wait on a clock. Only Sent's face ends by time. `endRead`: the
 * reader moved on from the end (Keep reading), which then says no more.
 */
export function useHeldChoice(
  input: HoldInput
): HoldTrack & { endRead: () => void } {
  const [track, setTrack] = useState(NO_HOLD)
  const next = followHold(track, input)
  if (next !== track) setTrack(next)
  const end = next.end
  useEffect(() => {
    if (!end?.face) return
    const over = setTimeout(
      () =>
        setTrack((now) =>
          now.end === end ? { ...now, end: { ...end, face: false } } : now
        ),
      EARLIER_SENT_MS
    )
    return () => clearTimeout(over)
  }, [end])
  const endRead = useCallback(
    () => setTrack((now) => (now.end ? { ...now, end: null } : now)),
    []
  )
  return { ...next, endRead }
}

/**
 * What the bar shows for the hold: the button's face (`checking`, `sent`,
 * or null for the usual button), what the status says while it checks,
 * and the sentence of its end. `ownSent`: the bar's own Sent sentence for
 * the present amount, for a request of this page that was accepted.
 */
export function heldShown(
  { holder, end }: HoldTrack,
  ownSent: string | null
): {
  face: 'checking' | 'sent' | null
  said: string | null
  end: string | null
} {
  return {
    face: holder ? 'checking' : end?.face ? 'sent' : null,
    said: holder?.priorSession
      ? 'Quilltip is still checking an earlier try at this tip. This can take up to six minutes. If it did not go through, you can tip again then.'
      : holder
        ? holder.own
          ? OWN_CHECKING
          : EARLIER_CHECKING
        : null,
    end: !end
      ? null
      : end.outcome === 'failed'
        ? end.own
          ? OWN_FAILED
          : EARLIER_FAILED
        : end.own && ownSent
          ? ownSent
          : EARLIER_SENT,
  }
}

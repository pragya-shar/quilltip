/**
 * What this page does with one press between its button and the server's
 * answers (`scripts/payments/press-rule.test.ts`): one rule for each signed-in
 * session, used by the queue that sends (lib/payments/send-queue.ts) and by the
 * engine. It holds the parts together, and decides nothing that they do not:
 *
 * - the ids and names of a press (`pressUnder.ts`), from what its button
 *   offered (`tipOffers.ts`) or this browser left (`leftTips.ts`);
 * - the number that its prepare is compared by (`tipNumber.ts`);
 * - whether it is still a tip once the server has answered (`crossedPress.ts`).
 *
 * A server of an earlier release does not compare tips, and refuses what it
 * does not know. The page then prepares nothing (`fields` is null), and makes
 * every other call without the new arguments. That is asked at each call: the
 * server can change between two.
 */
import {
  crossed,
  type OtherTips,
  type Press,
  type RevisionStep,
  type TipRevision,
} from './crossedPress'
import { clocksNow } from './firstTipRequest'
import {
  leftTips,
  type LeftChoice,
  type LeftRequest,
  type LeftTip,
} from './leftTips'
import { pressedOn, type OutboxEntry, type TipPress } from './outbox'
import { pageLoad } from './pageLoad'
import { goesOnAfter, pressUnder } from './pressUnder'
import { OUTCOME_LOST } from './reconcile'
import type { JobStatus } from './tip-machine'
import { tipNumber } from './tipNumber'
import { tipOffers, type GoesOn } from './tipOffers'
import type { FirstTipRequest, RequestClocks } from './types'

/** What a prepare says of its press. */
export type PressFields = {
  /** The number that its page knew as it went down; null: none. */
  seenRevision: TipRevision | null
  pressId: string
  /** The presses whose tip this one may take over: sent when empty as well. */
  leftPressId: string[]
  /** The first press of the tip that it goes on with. */
  firstPressId?: string
}

/** The tip was accepted before: nothing is prepared, and nothing is signed. */
export type AcceptedBefore = {
  accepted: true
  /** The id that it was accepted under. */
  requestId: string
  receipt: { receiptId: string }
  revision: RevisionStep | null
}

/** `false`: something of this tip can still be accepted, or was. */
export type ReleaseAnswer = boolean | 'another-press'
/** Closes what stands under one id, for the press that has it. */
export type Release = (args: {
  requestId: string
  pressId?: string
  leftPressId?: string[]
}) => Promise<ReleaseAnswer>

/** A tip that a button offers once more, and that was accepted meanwhile. */
export type ToldTip = { choice: LeftChoice; ids: readonly string[] }

/** Both ids of one tip, the newest first: each is closed only after the answer
 * for the one before it. An end of the first is the end of both. */
export async function releaseEach(
  { requestId, replaces }: { requestId: string; replaces?: string },
  release: (requestId: string) => Promise<ReleaseAnswer>
): Promise<ReleaseAnswer> {
  const answer = await release(requestId)
  if (answer !== false || replaces === undefined) return answer
  return release(replaces)
}

/** The fields of a tip that a later press asks for again. */
const choiceOf = (entry: OutboxEntry): LeftChoice => ({
  articleId: entry.articleId,
  amountCents: entry.amountCents,
  highlight: entry.passage,
})

/** What the next press of this tip goes on with. Null: a press of an earlier
 * release, which names itself nowhere. */
const goesOnFrom = (entry: OutboxEntry): GoesOn | null => {
  const { press, requestId, replacesRequestId } = entry
  return press
    ? goesOnAfter(
        press.id,
        {
          requestId,
          replacesRequestId,
          leftPressId: press.names,
          firstPressId: press.first,
        },
        // Another load's steady clock says nothing here.
        pressedOn(entry, pageLoad.mark())
          ? press.madeAt
          : { steady: null, wall: press.madeAt.wall }
      )
    : null
}

/** The entry for `leftTips` of a tip that this browser never sent. */
export const leftRequestOf = (entry: OutboxEntry): LeftRequest => ({
  ...choiceOf(entry),
  ...(goesOnFrom(entry) ?? {
    requestId: entry.requestId,
    // An earlier release wrote only when the tip was pressed.
    madeAt: { steady: null, wall: entry.createdAt },
  }),
})

export type PressRule = ReturnType<typeof createPressRule>
/** The ids that a press asks under, and what it carries. */
export type Begun = Pick<OutboxEntry, 'requestId' | 'replacesRequestId'> & {
  press: TipPress
  /** When its tip was first asked for. Null: this press is the first, and no
   * server can have prepared it before. */
  madeAt: RequestClocks | null
}

/**
 * A press on a button: the ids it asks under, and what it carries. `down`: both
 * clocks as the finger went down; `seen`: the number that the page knew then.
 * `id`: of a press that was given one before this code was here. With no
 * session (`pair` null) nothing is known of an earlier one.
 */
export function beginPress(
  pair: string | null,
  choice: LeftChoice,
  {
    down,
    seen,
    waited,
    id = crypto.randomUUID(),
  }: Pick<Press, 'down' | 'seen' | 'waited'> & { id?: string }
): Begun {
  const offered = tipOffers.at(pair, choice, down.steady ?? -Infinity)
  const left = leftTips.find(pair, choice, down)
  const goesOn = offered ?? left
  const under = pressUnder({
    press: id,
    goesOn,
    more: left?.names,
    text: tipNumber.text(pair),
    uuid: crypto.randomUUID(),
  })
  return {
    requestId: under.requestId,
    ...(under.replacesRequestId === undefined
      ? {}
      : { replacesRequestId: under.replacesRequestId }),
    madeAt: goesOn?.madeAt ?? null,
    press: {
      ...{ id, seen, waited, down },
      names: under.leftPressId,
      ...(under.firstPressId === undefined
        ? {}
        : { first: under.firstPressId }),
      madeAt: goesOn?.madeAt ?? clocksNow(),
    },
  }
}

export function createPressRule(o: {
  /** `<userId>|<sessionId>`. */
  pair: string
  /** The server says that it compares tips. */
  comparesTips(): boolean
  /** Says on its button that this tip was sent. False: no button shows it now.
   * The tip then stays on offer, and the next press there hears of it from the
   * server, never as a second one. */
  told?(tip: ToldTip): boolean
}) {
  const { pair } = o
  /** The step in the answer that decided each press. For this page load only:
   * no other one sends its tip. */
  const steps = new Map<string, RevisionStep>()
  const recordStep = (answer: OtherTips) => {
    const { stoppedRevision, revision, sameSavedTip } = answer
    if (stoppedRevision) {
      if (sameSavedTip && !revision) tipNumber.stepped(pair, stoppedRevision)
    } else if (revision) tipNumber.stepped(pair, revision)
  }

  /** One left tip is closed on the server, under all its names. */
  const closes = async (left: LeftTip, pressId: string, release: Release) => {
    const answer = await releaseEach(left, (requestId) =>
      release({ requestId, pressId, leftPressId: [...left.names] })
    )
    if (answer !== true) return false
    leftTips.closed(pair, left.requestId, left.names[0])
    return true
  }

  const rule = {
    /** A press of this session on a button (`beginPress`). */
    begin: (
      choice: LeftChoice,
      press: Parameters<typeof beginPress>[2]
    ): Begun => beginPress(pair, choice, press),

    /** The press of a first tip: its gift ask went out before, under these ids
     * and in this name. */
    asked(
      first: FirstTipRequest,
      { down, seen, waited }: Pick<Press, 'down' | 'seen' | 'waited'>
    ): Begun {
      const { requestId, replaces, madeAt, press } = first
      return {
        requestId,
        ...(replaces === undefined ? {} : { replacesRequestId: replaces }),
        madeAt,
        press: {
          // An ask of an earlier release named no press.
          ...(press ?? { id: crypto.randomUUID(), names: [] }),
          ...{ seen, waited, down, madeAt },
        },
      }
    },

    /** A new press on a tip that this page kept for its reader. */
    again(
      entry: OutboxEntry,
      { down, seen, waited }: Pick<Press, 'down' | 'seen' | 'waited'>
    ): TipPress {
      const goesOn = goesOnFrom(entry) ?? {
        names: [],
        first: entry.originId ?? entry.replacesRequestId ?? entry.requestId,
        madeAt: { steady: null, wall: entry.createdAt },
      }
      return {
        ...{ id: crypto.randomUUID(), seen, waited, down },
        ...{ names: goesOn.names, first: goesOn.first },
        madeAt: goesOn.madeAt,
      }
    },

    /** What this prepare says of its press, now. Null: this server does not
     * compare tips, so nothing is prepared. */
    fields({ id, seen, names, first }: TipPress): PressFields | null {
      if (!o.comparesTips()) return null
      return {
        // It waited behind this page's own tips: their steps are known to it.
        seenRevision: tipNumber.after(pair, seen),
        pressId: id,
        leftPressId: [...names],
        ...(first === undefined ? {} : { firstPressId: first }),
      }
    },
    /** What a submit says of its press, now. */
    signs: ({ press }: OutboxEntry): { pressId?: string } =>
      press && o.comparesTips() ? { pressId: press.id } : {},
    /** What a release says of the press whose tip it closes, now. */
    names: ({
      press,
    }: OutboxEntry): { pressId?: string; leftPressId?: string[] } =>
      press && o.comparesTips()
        ? { pressId: press.id, leftPressId: [...press.names] }
        : {},

    /** An id for the same press once more: it begins with the number that the
     * last answer brought. */
    newId(): string {
      const text = tipNumber.text(pair)
      if (text === null) throw new Error('No tip number is known here')
      return `${text}-${crypto.randomUUID()}`
    },

    /**
     * The server has prepared the tip. Answers whether the press still is one.
     * `received`: both clocks as the answer came. A press that waited is stopped
     * by any other tip that can still be accepted. One of those that this
     * browser asked for and never sent is closed first, when nothing else stops
     * the press, and left out only once the server says that it is closed.
     */
    async isTip(
      press: TipPress,
      answer: OtherTips,
      received: RequestClocks,
      release: Release
    ): Promise<boolean> {
      const { revision, otherOpen } = answer
      recordStep(answer)
      const { seen, waited, down } = press
      const step = steps.get(press.id) ?? null
      const stops = (open: OtherTips['otherOpen']) =>
        crossed(
          { seen, waited, down, step },
          { ...answer, otherOpen: open },
          received
        )
      if (stops(otherOpen)) {
        if (!otherOpen || stops([])) return false
        for (const id of otherOpen) {
          const left = leftTips.under(pair, id)
          if (!left || !(await closes(left, press.id, release))) return false
        }
      }
      if (revision) steps.set(press.id, revision)
      return true
    },
    /** A prepare that nobody waits for any more has changed the number too. */
    late: recordStep,
    /** The server refused a prepare and said the present number. */
    refused(sent: PressFields, present: TipRevision | undefined) {
      if (present !== undefined)
        tipNumber.refused(pair, sent.seenRevision, present)
    },

    /** This press ends with nothing signed that could still be accepted. Kept
     * for the next one before the server is asked to close it. */
    leaves(entry: OutboxEntry) {
      leftTips.leave(pair, leftRequestOf(entry))
    },
    /** The server says that what this press had is closed. */
    closed({ requestId, press }: OutboxEntry) {
      leftTips.closed(pair, requestId, press?.id)
    },
    /** Its entry stays in the outbox after all, so it is no left one. */
    stays({ requestId, press }: OutboxEntry) {
      leftTips.closed(pair, requestId, press?.id)
    },
    /** Its button says that no tip was sent, and offers it again. */
    offers(entry: OutboxEntry) {
      const goesOn = goesOnFrom(entry)
      if (goesOn) tipOffers.keep(pair, choiceOf(entry), goesOn)
    },
    /** Its button says that this tip was taken and will not be paid: the next
     * press there is a tip of its own. */
    ends(entry: OutboxEntry) {
      leftTips.take(entry.requestId)
      tipOffers.end(pair, choiceOf(entry))
    },
    /**
     * A tip was accepted, under one of these ids. Nothing goes on with it any
     * more, here or in another tab, and each button that still offered it says
     * so. `entry`: the press that heard it. `step`: how it changed the number.
     */
    accepted(
      ids: readonly string[],
      { entry, step }: { entry?: OutboxEntry; step?: RevisionStep | null } = {}
    ) {
      if (step) tipNumber.stepped(pair, step)
      const press = entry?.press
      const asked = entry ? [entry.requestId, entry.replacesRequestId] : []
      const all = [...ids, ...asked].filter((id) => id !== undefined)
      const firsts = leftTips.mark(
        all,
        press ? [press.first ?? press.id] : [],
        // It took the entry of the tip that it went on with.
        entry && press?.first
          ? { session: pair, tip: leftRequestOf(entry) }
          : undefined
      )
      for (const tip of tipOffers.of(pair, { ids: all, firsts }))
        if (o.told?.(tip)) tipOffers.end(pair, tip.choice)
    },
    /** The server said how a tip ended that this page asked about, under all
     * the ids it has had. */
    concluded(entry: OutboxEntry, ids: readonly string[], job: JobStatus) {
      if (job.status === 'sent' || job.status === 'found')
        rule.accepted(ids, { entry })
      else if (job.status !== 'failed') return
      else if (job.code === 'TAB_NOT_ACCEPTED') rule.ends(entry)
      else {
        // Like a press that heard no answer: the next one goes on with it.
        if (job.code === OUTCOME_LOST)
          leftTips.leave(pair, leftRequestOf(entry), true)
        rule.offers(entry)
      }
    },
  }
  return rule
}

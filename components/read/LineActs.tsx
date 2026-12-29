'use client'

import { useEffect, useRef, type Dispatch, type SetStateAction } from 'react'
import type { Id } from '@/convex/_generated/dataModel'
import { KeepButton } from '@/system/components/KeepButton'
import { useBoundAccount } from '@/hooks/auth/useBoundAccount'
import { usePassageActions } from '@/hooks/passages/usePassageActions'
import type { ChosenLine } from './LineEngine'
import type { PaintedSpan } from './paintPassages'
import type { IslandArticle } from './readModel'
import { ShareLineButton } from './ShareLineButton'

/** A line the reader kept on this article, with its highlight's id. */
export type KeptRow = PaintedSpan & { id: Id<'highlights'>; text: string }

/** The same sentence at the same place: after an edit, a row at these
 * offsets may name another sentence. */
const sameLine = (a: KeptRow | ChosenLine, b: ChosenLine) =>
  a.startOffset === b.startOffset &&
  a.endOffset === b.endOffset &&
  a.text === b.text

/**
 * The island's Keep state, handed through the bar to the chosen line's
 * Keep: the kept lines, a save under way, and a keep resumed after
 * sign-in, each with its setter. Keep's mutations are set up and carried
 * out here, in the part, so a press can only happen where they are.
 */
export type LineKeep = {
  kept: KeptRow[]
  setKept: Dispatch<SetStateAction<KeptRow[]>>
  pending: boolean
  setPending: (pending: boolean) => void
  /** A keep resumed after sign-in, for the line the engine chose again and the
   * account that signed in: waiting until a part is drawn for that line, then
   * carried out once with `forAccount`. */
  resumed: { line: ChosenLine; forAccount: string } | null
  setResumed: (line: null) => void
}

/**
 * A chosen line's actions in the tip bar's first row: Keep, then Share.
 * Loaded as one part (`lineActsPart.ts`), never with the page: the bar
 * keeps the row's room until it is here.
 */
export function LineActs({
  article,
  line,
  share,
  keep: { kept, setKept, pending, setPending, resumed, setResumed },
  signIn,
}: {
  article: IslandArticle
  line: ChosenLine
  /** Share beside Keep: on the article, not on a bar away from it. */
  share: boolean
  keep: LineKeep
  /** Signed out: Keep signs in first, carrying the line. */
  signIn: (() => void) | null
}) {
  // Keep is a toggle: its pressed state confirms; only failures are said.
  const actions = usePassageActions({ quiet: true })
  const boundAccount = useBoundAccount()
  // Kept only where the kept text is the line's.
  const here = kept.find((k) => sameLine(k, line))
  // Saving shows until the server answers, also if the line is let go or
  // chosen again meanwhile (the island holds it).
  const run = (save: Promise<unknown>) => {
    setPending(true)
    void save.finally(() => setPending(false))
  }
  const keepLine = (
    at: ChosenLine,
    options?: { forAccount?: string; quietOnWrongAccount?: boolean }
  ) =>
    run(
      actions.keep(article.id, at, options).then((id) => {
        if (id !== null)
          setKept((list) => [
            ...list,
            {
              startOffset: at.startOffset,
              endOffset: at.endOffset,
              text: at.text,
              id,
            },
          ])
      })
    )
  // A keep resumed after sign-in waits for a part drawn for its own line
  // (another line drawn first, chosen by the reader or held by a tip, leaves
  // it waiting), and is carried out there once: it never lands on a line
  // not asked for. It also waits for a save already under way, which holds
  // the one saving state. On its line it shows as saving until then.
  const waits = resumed !== null && sameLine(resumed.line, line)
  const took = useRef<ChosenLine | null>(null)
  useEffect(() => {
    if (!resumed || !waits || pending || took.current === resumed.line) return
    took.current = resumed.line
    setResumed(null)
    keepLine(resumed.line, {
      forAccount: resumed.forAccount,
      quietOnWrongAccount: true,
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resumed, waits, pending])
  return (
    <>
      <KeepButton
        kept={Boolean(here)}
        pending={pending || waits}
        onChange={(next) => {
          // Signed out: sign in first, carrying the line; nothing is kept
          // by signing in alone.
          if (signIn) signIn()
          else if (next)
            keepLine(line, {
              forAccount: boundAccount ?? undefined,
              quietOnWrongAccount: false,
            })
          else if (here)
            run(
              actions.remove(here.id).then((gone) => {
                if (gone) setKept((list) => list.filter((k) => k !== here))
              })
            )
        }}
      />
      {share ? <ShareLineButton article={article} line={line} /> : null}
    </>
  )
}

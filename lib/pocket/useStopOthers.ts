'use client'

import { useCallback, useEffect, useReducer, useRef } from 'react'
import type { OtherKeys } from '@/lib/payments/types'
import {
  STOP_START,
  stillLive,
  stopNext,
  stopView,
  type StopEvent,
  type StopKeys,
  type StopState,
  type StopView,
} from './stopOthers'

/** What is known of one reader's other devices, and what was pressed. */
type Kept = {
  stop: StopKeys | null
  keys: OtherKeys | null
  state: StopState
}
type Step = { stop: StopKeys; keys: OtherKeys; event: StopEvent }

const sameReader = (kept: Kept, stop: StopKeys | null, keys: OtherKeys) =>
  kept.stop === stop && kept.keys?.readerAddress === keys.readerAddress

function keep(kept: Kept, { stop, keys, event }: Step): Kept {
  const same = sameReader(kept, stop, keys)
  // An answer for a reader who is not here any more changes nothing.
  if (event.type === 'answer' && !same) return kept
  const state = stopNext(same ? kept.state : STOP_START, event)
  const now = event.type === 'read' ? keys : same ? kept.keys : keys
  return same && state === kept.state && now === kept.keys
    ? kept
    : { stop, keys: now, state }
}

/**
 * One surface's press that turns quick tips off on the reader's other
 * devices (`stopOthers.ts`): what to draw (null: nothing) and the press.
 * `keys` null: this browser's own keys are being read, as they are after
 * each change of the balance's keys; what was known stays drawn meanwhile.
 * One press asks once for each key; nothing here asks again by itself.
 */
export function useStopOthers(
  keys: OtherKeys | null,
  stop: StopKeys | null
): { view: StopView | null; press: () => void } {
  const [kept, dispatch] = useReducer(keep, {
    stop,
    keys: null,
    state: STOP_START,
  })
  const known = keys ?? (kept.stop === stop ? kept.keys : null)
  // The state as this reading leaves it, drawn at once and kept below.
  const state =
    stop && known
      ? stopNext(sameReader(kept, stop, known) ? kept.state : STOP_START, {
          type: 'read',
          live: known.keyIds,
        })
      : STOP_START
  useEffect(() => {
    if (stop && keys)
      dispatch({ stop, keys, event: { type: 'read', live: keys.keyIds } })
  }, [stop, keys, kept])

  // The press under way, so two presses in one frame ask once.
  const open = useRef<StopKeys | null>(null)
  const press = useCallback(() => {
    if (!stop || !known || open.current === stop) return
    const live = stillLive(state, known.keyIds)
    if (live.length === 0) return
    const asked = { readerAddress: known.readerAddress, keyIds: live }
    open.current = stop
    dispatch({ stop, keys: known, event: { type: 'press' } })
    void stop(asked)
      .catch(() => ({ stopped: [], why: 'no-answer' as const }))
      .then((answer) => {
        if (open.current === stop) open.current = null
        dispatch({ stop, keys: known, event: { type: 'answer', answer } })
      })
  }, [stop, known, state])

  return {
    view: stop && known ? stopView(state, known.keyIds) : null,
    press,
  }
}

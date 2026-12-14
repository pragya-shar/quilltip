'use client'

import { useCallback, useState, useSyncExternalStore } from 'react'
import { accountNow } from '@/lib/auth/account'

/**
 * One write rule for a tap that shows at once (Thanks, Follow). The write is
 * kept once per account and target, so every control for that target shows
 * the same state. Nothing goes back on a timer: the Convex client keeps a
 * write and sends it again when it is connected, so only the server's answer
 * says what happened. Past `LATE_MS` the controls say it is not saved yet.
 */
export const LATE_MS = 8_000
export const NOT_SAVED_YET = 'Not saved yet. Quilltip keeps trying.'

type Write = {
  /** What the last tap asked for. */
  on: boolean
  /** No answer for `LATE_MS`. */
  late: boolean
  turn: number
}

const writes = new Map<string, Write>()
const listeners = new Set<() => void>()
let turns = 0

function put(name: string, write: Write | null) {
  if (write) writes.set(name, write)
  else writes.delete(name)
  for (const listener of listeners) listener()
}
function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/**
 * Sends one write under `name`. Two taps send two writes in their order, and
 * only the last one's outcome counts: `null` for an earlier one. Offline,
 * nothing is sent and it is refused at once.
 */
async function send(
  name: string,
  on: boolean,
  write: () => Promise<unknown>
): Promise<{ late: boolean; refused: { error: unknown } | null } | null> {
  if (navigator.onLine === false)
    return { late: false, refused: { error: new Error('offline') } }
  const turn = ++turns
  put(name, { on, late: false, turn })
  const timer = setTimeout(() => {
    if (writes.get(name)?.turn === turn) put(name, { on, late: true, turn })
  }, LATE_MS)
  let refused: { error: unknown } | null = null
  try {
    await write()
  } catch (error) {
    refused = { error }
  }
  clearTimeout(timer)
  const last = writes.get(name)
  if (last?.turn !== turn) return null
  put(name, null)
  return { late: last.late, refused }
}

/** The write a control shares with every other for `target`, by `account`. */
export function useSharedWrite(
  account: string | null | undefined,
  target: string
) {
  const name = account ? `${account} ${target}` : null
  const held = useSyncExternalStore(
    subscribe,
    () => (name ? (writes.get(name) ?? null) : null),
    () => null
  )
  // What this control's status region says of its own last tap.
  const [said, setSaid] = useState<boolean | null>(null)
  const write = useCallback(
    /** Resolves with the refusal to tell the person, or null. */
    async (on: boolean, ask: () => Promise<unknown>) => {
      if (!name) return null
      setSaid(on)
      const outcome = await send(name, on, ask)
      // A later tap speaks for itself; another account hears nothing.
      if (!outcome || accountNow() !== account) return null
      if (outcome.late || outcome.refused) setSaid(null)
      return outcome.refused
    },
    [name, account]
  )
  return {
    /** What the write that is out asked for; null when none is. */
    asked: held ? held.on : null,
    late: held?.late ?? false,
    said,
    write,
  }
}

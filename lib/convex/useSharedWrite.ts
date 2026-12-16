'use client'

import { useCallback, useState, useSyncExternalStore } from 'react'
import { accountNow } from '@/lib/auth/account'
import { paymentsStore } from '@/lib/payments/store'
import { dismissToast, showToast, toastStore } from '@/system/toast'

/**
 * One write rule for a tap that shows at once (Thanks, Follow). The write is
 * kept once per account and target, so every control for that target shows
 * the same state. Nothing goes back on a timer: the Convex client keeps a
 * write and sends it again when it is connected, so only the server's answer
 * says what happened. Past `LATE_MS` one toast, for all of them, says that it
 * is still saving; the toast is what a screen reader hears too.
 */
export const LATE_MS = 8_000
export const STILL_SAVING = 'Still saving. Quilltip keeps trying.'

type Write = {
  /** What the last tap asked for. */
  on: boolean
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

/** The writes with no answer past `LATE_MS`, by turn, and whose they are. */
const late = new Map<number, string>()
/** The toast that speaks for them, and whose it is. */
let saving: { toast: number; account: string } | null = null

function sayLate(turn: number, account: string) {
  late.set(turn, account)
  if (toastStore.get().some((item) => item.id === saving?.toast)) return
  saving = { toast: showToast({ title: STILL_SAVING }), account }
}
/** Takes the toast away once no write of its account is late, or the account
 * signed in is no longer its own. */
function endLate() {
  if (!saving) return
  const { toast, account } = saving
  if (accountNow() === account && [...late.values()].includes(account)) return
  saving = null
  dismissToast(toast)
}
paymentsStore.subscribe(endLate)

/**
 * Sends one write under `name`. Two taps send two writes in their order, and
 * only the last one's outcome counts: `null` for an earlier one. Offline,
 * nothing is sent and it is refused at once.
 */
async function send(
  account: string,
  name: string,
  on: boolean,
  write: () => Promise<unknown>
): Promise<{ refused: { error: unknown } | null } | null> {
  if (navigator.onLine === false)
    return { refused: { error: new Error('offline') } }
  const turn = ++turns
  put(name, { on, turn })
  const timer = setTimeout(() => {
    if (writes.get(name)?.turn === turn && accountNow() === account)
      sayLate(turn, account)
  }, LATE_MS)
  let refused: { error: unknown } | null = null
  try {
    await write()
  } catch (error) {
    refused = { error }
  }
  clearTimeout(timer)
  late.delete(turn)
  endLate()
  if (writes.get(name)?.turn !== turn) return null
  put(name, null)
  return { refused }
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
  // What this control's status region says of its own last tap, for the
  // account that made it.
  const [said, setSaid] = useState<{ name: string; on: boolean } | null>(null)
  const write = useCallback(
    /** Resolves with the refusal to tell the person, or null. */
    async (on: boolean, ask: () => Promise<unknown>) => {
      if (!name || !account) return null
      setSaid({ name, on })
      const outcome = await send(account, name, on, ask)
      // A later tap speaks for itself.
      if (!outcome) return null
      if (outcome.refused) setSaid(null)
      // Another account hears nothing of it.
      return accountNow() === account ? outcome.refused : null
    },
    [name, account]
  )
  return {
    /** What the write that is out asked for; null when none is. */
    asked: held ? held.on : null,
    said: said?.name === name ? said.on : null,
    write,
  }
}

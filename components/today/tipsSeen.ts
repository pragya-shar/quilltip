import { rowsMemoryOf, writeRowsMemory } from './rowsMemory'

/**
 * The newest tip each writer saw in Balance on this device, kept here only:
 * the server is never told. It is the tip's own time, not this device's
 * clock. By account id, the one written last at the end.
 */
export const TIPS_SEEN_KEY = 'quilltip:tips-seen:v1'
/** Accounts kept; past it the oldest goes. */
export const TIPS_SEEN_ACCOUNTS = 5

const listeners = new Set<() => void>()

export function onTipsSeen(listener: () => void) {
  listeners.add(listener)
  window.addEventListener('storage', listener)
  return () => {
    listeners.delete(listener)
    window.removeEventListener('storage', listener)
  }
}

const keep = (seen: Map<string, number>) =>
  localStorage.setItem(
    TIPS_SEEN_KEY,
    JSON.stringify(Object.fromEntries([...seen].slice(-TIPS_SEEN_ACCOUNTS)))
  )

function readSeen(): Map<string, number> {
  const stored = JSON.parse(localStorage.getItem(TIPS_SEEN_KEY) ?? 'null') as {
    [account: string]: unknown
  } | null
  // Before it was kept per account: one record, taken over as it is.
  if (typeof stored?.account === 'string') {
    const seen = new Map<string, number>()
    if (typeof stored.at === 'number') seen.set(stored.account, stored.at)
    keep(seen)
    return seen
  }
  return new Map(
    Object.entries(stored ?? {}).filter(
      (entry): entry is [string, number] => typeof entry[1] === 'number'
    )
  )
}

export function tipsSeenAt(account: string | null | undefined): number | null {
  if (!account) return null
  try {
    return readSeen().get(account) ?? null
  } catch {
    return null
  }
}

/** Balance showed this writer's tips, the newest at `at`. Today's row for
 * them is over, so the next visit holds no space for it. */
export function noteTipsSeen(account: string, at: number) {
  if (at <= (tipsSeenAt(account) ?? -1)) return
  try {
    let seen = new Map<string, number>()
    try {
      seen = readSeen()
    } catch {
      // Not ours, or broken: started again.
    }
    seen.delete(account)
    seen.set(account, at)
    keep(seen)
    writeRowsMemory(localStorage, {
      ...rowsMemoryOf(localStorage, account),
      tips: false,
    })
  } catch {
    // Storage blocked: the row stays until the tips are thanked.
  }
  for (const listener of listeners) listener()
}

import { rowsMemoryOf, writeRowsMemory } from './rowsMemory'
import { TIPS_SEEN_ACCOUNTS } from './tipsSeen'

/**
 * The newest thanks each reader was shown on Today on this device, kept here
 * only: the server is never told. It is the thanks's own time, not this
 * device's clock. By account id, the one written last at the end, as
 * `tipsSeen.ts` keeps a writer's tips.
 */
export const THANKS_SEEN_KEY = 'quilltip:thanks-seen:v1'

const listeners = new Set<() => void>()

export function onThanksSeen(listener: () => void) {
  listeners.add(listener)
  window.addEventListener('storage', listener)
  return () => {
    listeners.delete(listener)
    window.removeEventListener('storage', listener)
  }
}

function readSeen(): Map<string, number> {
  const stored = JSON.parse(
    localStorage.getItem(THANKS_SEEN_KEY) ?? 'null'
  ) as { [account: string]: unknown } | null
  return new Map(
    Object.entries(stored ?? {}).filter(
      (entry): entry is [string, number] => typeof entry[1] === 'number'
    )
  )
}

export function thanksSeenAt(
  account: string | null | undefined
): number | null {
  if (!account) return null
  try {
    return readSeen().get(account) ?? null
  } catch {
    return null
  }
}

/** The reader was shown the thanks said at `at`: Today's row, a tip in the
 * balance, or its receipt. Today's row stays for this visit and is over after
 * it, so the next visit holds no space for it. A thanks said later still
 * waits: the balance's dot and that space stay for it. */
export function noteThanksSeen(account: string, at: number) {
  if (at <= (thanksSeenAt(account) ?? -1)) return
  try {
    let seen = new Map<string, number>()
    try {
      seen = readSeen()
    } catch {
      // Not ours, or broken: started again.
    }
    seen.delete(account)
    seen.set(account, at)
    localStorage.setItem(
      THANKS_SEEN_KEY,
      JSON.stringify(Object.fromEntries([...seen].slice(-TIPS_SEEN_ACCOUNTS)))
    )
    const memory = rowsMemoryOf(localStorage, account)
    if (memory.thanks && memory.thanks.at <= at)
      writeRowsMemory(localStorage, { ...memory, thanks: false })
  } catch {
    // Storage blocked: the row shows again at the next load.
  }
  for (const listener of listeners) listener()
}

import { readRowsMemory, writeRowsMemory } from './rowsMemory'

/**
 * The newest tip this writer saw in Balance on this device, kept here only:
 * the server is never told. It is the tip's own time, not this device's
 * clock. One account at a time: another account has seen nothing.
 */
export const TIPS_SEEN_KEY = 'quilltip:tips-seen:v1'

const listeners = new Set<() => void>()

export function onTipsSeen(listener: () => void) {
  listeners.add(listener)
  window.addEventListener('storage', listener)
  return () => {
    listeners.delete(listener)
    window.removeEventListener('storage', listener)
  }
}

/** `owner` is the payments store's pair, `<userId>|<sessionId>`. */
export function tipsSeenAt(owner: string | null): number | null {
  if (!owner) return null
  try {
    const seen = JSON.parse(localStorage.getItem(TIPS_SEEN_KEY) ?? 'null') as {
      account?: unknown
      at?: unknown
    } | null
    if (seen?.account !== owner.split('|')[0]) return null
    return typeof seen?.at === 'number' ? seen.at : null
  } catch {
    return null
  }
}

/** Balance showed this writer's tips, the newest at `at`. Today's row for
 * them is over, so the next visit holds no space for it. */
export function noteTipsSeen(owner: string | null, at: number | undefined) {
  if (!owner || at === undefined) return
  if (at <= (tipsSeenAt(owner) ?? -1)) return
  try {
    localStorage.setItem(
      TIPS_SEEN_KEY,
      JSON.stringify({ account: owner.split('|')[0], at })
    )
    writeRowsMemory(localStorage, {
      ...readRowsMemory(localStorage),
      tips: false,
    })
  } catch {
    // Storage blocked: the row stays until the tips are thanked.
  }
  for (const listener of listeners) listener()
}

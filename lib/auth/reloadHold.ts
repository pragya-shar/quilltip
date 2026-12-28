/**
 * Allows an active draft editor to defer an automatic account-boundary reload
 * until the writer stops typing and the latest words are stored on this
 * device. Security retirement (closing the old connection, refusing session
 * writes, and swapping to a retired client) always runs immediately.
 */
type HoldReload = (
  proceed: () => void,
  options?: { anotherAccount?: boolean }
) => boolean

let holder: HoldReload | null = null

export function registerReloadHold(fn: HoldReload): () => void {
  holder = fn
  return () => {
    if (holder === fn) holder = null
  }
}

export function deferReload(
  proceed: () => void,
  options?: { anotherAccount?: boolean }
): boolean {
  return Boolean(holder && holder(proceed, options))
}

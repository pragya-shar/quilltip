/**
 * Whether the open draft's latest words are stored, for a notice that may
 * say "Your draft is saved" before a reload (shell/sheets/SheetLoadBoundary).
 * The write desk registers its check while a draft is open; anywhere else
 * the answer is null and nothing is claimed.
 */
type Check = () => Promise<boolean>

let check: Check | null = null

/** Registers the open draft's check; returns its removal. */
export function watchDraftSafety(next: Check): () => void {
  check = next
  return () => {
    if (check === next) check = null
  }
}

/** True only when the open draft's latest words were stored just now;
 * false when they were not, or the check took over 2 s; null with no
 * draft open. */
export async function draftSaved(): Promise<boolean | null> {
  const current = check
  if (!current) return null
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      current(),
      new Promise<boolean>((done) => {
        timer = setTimeout(() => done(false), 2_000)
      }),
    ])
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

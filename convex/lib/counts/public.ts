/**
 * What the public may learn from the running tip figures, applied when the
 * daily copy is written (`convex/counts.ts`), so public reads hold nothing
 * else.
 *
 * - A figure names one thing (`label`): `readers` when every counted tip is
 *   from a known signed-in reader, the count then being those readers;
 *   otherwise `tips`, the count being tips.
 * - Contributors are the distinct known readers, plus one for all tips
 *   whose tipper is not known (they may be one person).
 * - A line is public only from `MIN_CONTRIBUTORS` contributors; below that
 *   its public count is 0 and it is not listed.
 * - No cents are public. An article carries its count always, and a total
 *   in whole dollars (rounded down) only from `MIN_CONTRIBUTORS`
 *   contributors.
 *
 * So the change between two daily copies never isolates one person's tip:
 * a day's change shows a count and at most whole dollars of a figure that
 * already has two contributors.
 */
export const MIN_CONTRIBUTORS = 2

export type CountLabel = 'tips' | 'readers'

type Running = {
  tipCount: number
  tipCents: number
  distinctTippers: number
  unidentifiedTipCount: number
}

export function contributorsOf(f: Running): number {
  return f.distinctTippers + (f.unidentifiedTipCount > 0 ? 1 : 0)
}

function labelAndCount(f: Running): { label: CountLabel; count: number } {
  return f.unidentifiedTipCount === 0 && f.distinctTippers > 0
    ? { label: 'readers', count: f.distinctTippers }
    : { label: 'tips', count: f.tipCount }
}

/** A line's public figure: its count, or 0 below the contributor floor. */
export function publicLineOf(f: Running): { label: CountLabel; count: number } {
  const { label, count } = labelAndCount(f)
  return { label, count: contributorsOf(f) >= MIN_CONTRIBUTORS ? count : 0 }
}

/** An article's public figure: its count, and whole dollars from the floor. */
export function publicArticleOf(f: Running): {
  label: CountLabel
  count: number
  dollars: number | null
} {
  return {
    ...labelAndCount(f),
    dollars:
      contributorsOf(f) >= MIN_CONTRIBUTORS
        ? Math.floor(f.tipCents / 100)
        : null,
  }
}

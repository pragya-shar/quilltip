/** The draft the "Your draft" row opens. */
export type DraftSummary = {
  id: string
  title: string
  words: number
}

/** The "Your draft" row's draft: `undefined` while `today.latestDraft` has
 * not answered, `null` when there is none. */
export function draftToShow(
  latest: DraftSummary | null | undefined
): DraftSummary | null | undefined {
  return (
    latest && {
      id: latest.id,
      title: latest.title || 'Untitled draft',
      words: latest.words,
    }
  )
}

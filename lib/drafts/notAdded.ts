/** A draft that a press on the desk did not add, and why. */
export type NotAdded = {
  title: string
  /** `kept`: the account did not take it. `changed`: its words are others
   * than the desk showed at the press. `gone`: not on this device now. */
  why: 'kept' | 'changed' | 'gone'
}

const WHY = {
  kept: 'It is still on this device.',
  changed: 'It has changed on this device since this page listed it.',
  gone: 'It is not on this device any more.',
} as const satisfies Record<NotAdded['why'], string>

/** What the desk says after a press that did not add every draft. */
export function notAddedText(drafts: readonly NotAdded[]): string | null {
  const [first, ...rest] = drafts
  if (!first) return null
  if (!rest.length)
    return `“${first.title}” was not added to your account. ${WHY[first.why]}`
  return `${drafts.length} drafts were not added to your account. They have changed since this page listed them, or are not on this device any more.`
}

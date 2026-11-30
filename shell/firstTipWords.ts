import type { FirstTipAbout } from './firstTipState'

/**
 * A first tip's end said away from its article: on another article's bar,
 * and in the shell's notice on a page with no article bar. Loaded with the
 * first tip's code, never in a page's first load.
 */

/** A title longer than this would take a button to two lines, or a note to
 * several, at 390 px: the words without it. */
const TITLE_MAX = 32

const named = (title: string | null) =>
  title && title.length <= TITLE_MAX ? title : null

/** The end of a first tip the store let go unsent, with what is known. */
export function firstTipNotSentElsewhere(
  { amount, writer, title }: FirstTipAbout,
  unconfirmed: boolean
) {
  const shown = named(title)
  const tip = shown
    ? `Your first tip of ${amount} to ${writer} for “${shown}” was not sent.`
    : `Your first tip of ${amount} to ${writer} was not sent.`
  return unconfirmed
    ? `${tip} You were not charged.`
    : `Your account is ready. ${tip}`
}

/** The way to the first tip's article. */
export function goToFirstTipArticle(title: string | null) {
  const shown = named(title)
  return shown ? `Go to “${shown}”` : 'Go to that article'
}

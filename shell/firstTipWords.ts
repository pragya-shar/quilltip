import type { FirstTipAbout } from './firstTipState'

/**
 * A first tip's end said away from its article: on another article's bar,
 * and in the shell's notice on a page with no article bar. Loaded with the
 * first tip's code, never in a page's first load.
 */

/** A title longer than this would take a button to two lines, or a note to
 * several, at 390 px: the words without it. */
const TITLE_MAX = 32

/** One title rule for every first-tip sentence: the title when it fits,
 * else none (never cut). */
export const firstTipTitle = (title: string | null) =>
  title && title.length <= TITLE_MAX ? title : null
const named = firstTipTitle

/** The end of a first tip the store let go unsent, with what is known.
 * `unsaved`: it was to be saved, and is not. Never "not sent" then: a saved
 * tip is not sent either. */
export function firstTipNotSentElsewhere(
  { amount, writer, title }: FirstTipAbout,
  unconfirmed: boolean,
  unsaved = false
) {
  const shown = named(title)
  const end = unsaved ? 'is not saved' : 'was not sent'
  const tip = shown
    ? `Your first tip of ${amount} to ${writer} for “${shown}” ${end}.`
    : `Your first tip of ${amount} to ${writer} ${end}.`
  return unconfirmed
    ? `${tip} You were not charged.`
    : `Your account is ready. ${tip}`
}

/** The same end in the shell's notice, which leaves after a few seconds:
 * a short title ("your first tip" is unique, so no writer or title) and a
 * quiet second line. */
export function firstTipEndNotice(
  { amount }: Pick<FirstTipAbout, 'amount'>,
  unconfirmed: boolean
) {
  return {
    title: `Your first tip of ${amount} was not sent.`,
    description: unconfirmed
      ? 'You were not charged.'
      : 'Your account is ready.',
  }
}

/** The way to the first tip's article. */
export function goToFirstTipArticle(title: string | null) {
  const shown = named(title)
  return shown ? `Go to “${shown}”` : 'Go to that article'
}

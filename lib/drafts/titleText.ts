/**
 * A title as it is kept: without the bidirectional embedding, override and
 * isolate characters, which can make a title read differently from the
 * letters it holds wherever it is shown (a list, a card, a tab). Applied as
 * the writer types and again by the account when a draft is saved.
 */
const DIRECTION_CONTROLS = /[‪-‮⁦-⁩]/g

export function cleanTitle(title: string): string {
  return title.replace(DIRECTION_CONTROLS, '')
}

/**
 * The dot between two facts on one line ("7 min · Nov 26"). A screen reader
 * hears `said` in its place (a comma, or ", published "). Those words come
 * from the stylesheet, so they are never part of text a reader copies.
 */
export function MetaDot({ said = ', ' }: { said?: string }) {
  return (
    <>
      <span aria-hidden="true"> · </span>
      <span className="qt-visually-hidden qt-said" data-said={said} />
    </>
  )
}

/** This reader's earlier tips on the article with no outcome yet, as the
 * bar says them: short, so the row keeps one line on a phone in a wide font.
 * At twice the text size "earlier" is not drawn (read.css), and is still
 * read out. Passed by `LiveTip` (the only source of such tips), so the
 * page's first load carries none of it. */
export const earlierWords = (count: number) => (
  <>
    Checking {count} <span>earlier </span>
    {count === 1 ? 'tip' : 'tips'}
  </>
)

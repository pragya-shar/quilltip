/** This reader's earlier tips on the article with no outcome yet, as the
 * bar says them. Passed by `LiveTip` (the only source of such tips), so the
 * page's first load carries none of it. */
export const earlierWords = (count: number) =>
  count === 1
    ? 'Your earlier tip is still being checked'
    : `${count} earlier tips are still being checked`

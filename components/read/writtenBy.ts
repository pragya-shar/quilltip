/**
 * The name to give as the author of an article: never who is paid, where the
 * two differ (`credit`, in readModel.ts). A file of its own, so an island
 * does not load the article model for it.
 */
export const writtenBy = (article: {
  writer: { name: string }
  credit?: { by: string } | null
}): string => article.credit?.by ?? article.writer.name

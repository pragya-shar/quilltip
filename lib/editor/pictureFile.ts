/**
 * The picture file a paste or a drop brings, if it should be added as a
 * picture. A drop: the first image file. A paste: an image file only when
 * the clipboard holds no text, because copying from a page or a document
 * also puts a picture of it there, and the words are what was meant.
 */
export function pictureFile(
  data: Pick<DataTransfer, 'types' | 'files'> | null | undefined,
  kind: 'paste' | 'drop'
): File | null {
  if (!data) return null
  if (kind === 'paste') {
    const types = [...data.types]
    if (types.includes('text/html') || types.includes('text/plain')) return null
  }
  return [...data.files].find((f) => f.type.startsWith('image/')) ?? null
}

/* eslint-disable no-restricted-syntax, @next/next/no-img-element -- the draft's cover, under the reading image rule (lib/tiptap/sanitizeReadingDoc safeImageSrc), as components/read/CoverImage draws it */

/**
 * The draft's cover on the Publish sheet, 72 px: `src` is its address
 * already checked by the reading image rule, or null when the article page
 * would not draw it (an empty square then; the row still lets the writer
 * remove it). No referrer.
 */
export function CoverThumb({ src }: { src: string | null }) {
  return src ? (
    <img
      className="qt-write-publish__cover-image"
      src={src}
      alt=""
      width={72}
      height={72}
      referrerPolicy="no-referrer"
    />
  ) : (
    <span className="qt-write-publish__cover-image" aria-hidden="true" />
  )
}

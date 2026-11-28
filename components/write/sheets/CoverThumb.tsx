/* eslint-disable no-restricted-syntax, @next/next/no-img-element -- the draft's cover, under the reading image rule below, as components/read/CoverImage draws it */
import {
  deploymentSources,
  safeImageSrc,
} from '@/lib/tiptap/sanitizeReadingDoc'

/**
 * The draft's cover on the Publish sheet, 72 px. Drawn only under the
 * reading image rule (`safeImageSrc`), as the article page draws it; an
 * address outside it shows an empty square (the row still lets the writer
 * remove it). No referrer.
 */
export function CoverThumb({ src }: { src: string }) {
  const image = safeImageSrc(src, deploymentSources())
  return image ? (
    <img
      className="qt-write-publish__cover-image"
      src={image}
      alt=""
      width={72}
      height={72}
      referrerPolicy="no-referrer"
    />
  ) : (
    <span className="qt-write-publish__cover-image" aria-hidden="true" />
  )
}

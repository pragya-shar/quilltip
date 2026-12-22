/* eslint-disable no-restricted-syntax, @next/next/no-img-element -- the article's cover, under the reading image rule below; next/image adds a proxy route the rule would have to cover too */
import {
  deploymentSources,
  safeImageSrc,
} from '@/lib/tiptap/sanitizeReadingDoc'

/** A phone held upright, whatever its pixel density. */
const PHONE = '(max-width: 480px)'

/**
 * An article's cover. The address is the writer's, so it is drawn only
 * under the reading image rule (`safeImageSrc`: this deployment's storage
 * or the site's own image paths, no query); anything else draws nothing.
 * Eager, because it can be the largest paint, and it sends no referrer.
 *
 * `small`: the cover's smaller copy, under the same rule. A phone takes it
 * in the cover's place, and every wider screen the cover, by the page alone:
 * no script has a part in it.
 */
export function CoverImage({
  src,
  small,
}: {
  src: string | null
  small?: string | null
}) {
  const sources = deploymentSources()
  const image = safeImageSrc(src, sources)
  if (!image) return null
  const copy = safeImageSrc(small, sources)
  const cover = (
    <img
      src={image}
      alt=""
      fetchPriority="high"
      // The image host learns nothing about the page it is shown on.
      referrerPolicy="no-referrer"
    />
  )
  if (!copy || copy === image)
    return <figure className="qt-read__cover">{cover}</figure>
  return (
    <figure className="qt-read__cover">
      {/* React asks for an eager image from the page's head, but not for
       * one in a picture: each screen's own file is asked for here. */}
      {[
        { href: copy, media: PHONE },
        { href: image, media: `not all and ${PHONE}` },
      ].map((file) => (
        <link
          key={file.media}
          rel="preload"
          as="image"
          {...file}
          fetchPriority="high"
          referrerPolicy="no-referrer"
        />
      ))}
      <picture>
        <source media={PHONE} srcSet={copy} />
        {cover}
      </picture>
    </figure>
  )
}

'use client'

/* eslint-disable no-restricted-syntax, @next/next/no-img-element -- the article's cover, under the reading image rule CoverImage applies; next/image adds a proxy route the rule would have to cover too */

/**
 * The cover's file. The page the server sends asks for it at once. In a page
 * that scripts make (an article opened inside the app) the image exists
 * before the picture around it, and WebKit asks for `src` then, so a phone
 * took the full cover and its smaller copy. There the image gets its address
 * once it is in the page, and asks for one file.
 */
export function CoverFile({ src }: { src: string }) {
  return (
    <img
      src={typeof document === 'undefined' ? src : undefined}
      alt=""
      fetchPriority="high"
      // The image host learns nothing about the page it is shown on.
      referrerPolicy="no-referrer"
      // The server's image has its address, and keeps it.
      suppressHydrationWarning
      ref={(image) => {
        if (image && image.getAttribute('src') !== src) image.src = src
      }}
    />
  )
}

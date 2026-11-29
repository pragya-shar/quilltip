import type { ReactNode } from 'react'
import { Heading } from '@/system/components/Heading'
import { TextLink } from '@/system/components/TextLink'
import { READING_PLACE_KEY } from '@/components/today/readingPlace'
import { reserveScript } from '@/components/today/rowsMemory'

/** Marks <html> when this browser has a reading place to show (the test
 * Today's rows use, which is the Shelf's `readingNow`). */
const PLACES_SCRIPT = reserveScript(READING_PLACE_KEY)

/**
 * The Shelf's server page: the heading and what a reader with no script is
 * told, around the sections (`children`), which are drawn in the browser.
 */
export function ShelfFrame({
  children,
  nonce,
}: {
  children: ReactNode
  /** The CSP nonce for the inline pre-paint script. */
  nonce?: string
}) {
  return (
    <div className="qt-page qt-shelf" data-width="read">
      {/* Before the sections are parsed: mark a browser with a reading
          place, so the empty Shelf drawn for a first visitor never shows
          to it. It never runs with scripts off. */}
      <script
        nonce={nonce}
        dangerouslySetInnerHTML={{ __html: PLACES_SCRIPT }}
      />
      <Heading level={1} variant="title">
        Shelf
      </Heading>
      <noscript>
        <p className="qt-shelf__noscript">
          Your shelf lives in this browser and on your account, and needs
          JavaScript to show. Reading does not.{' '}
          <TextLink href="/">Go to Today</TextLink>
        </p>
      </noscript>
      {children}
    </div>
  )
}

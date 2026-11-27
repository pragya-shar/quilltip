import type { ReactNode } from 'react'
import { Heading } from '@/system/components/Heading'
import { TextLink } from '@/system/components/TextLink'

/**
 * The Shelf's server page: the heading and what a reader with no script is
 * told, around the sections (`children`), which are drawn in the browser.
 */
export function ShelfFrame({ children }: { children: ReactNode }) {
  return (
    <div className="qt-page qt-shelf" data-width="read">
      <Heading level={1} variant="title">
        Shelf
      </Heading>
      <noscript>
        <p className="qt-shelf__noscript">
          Your shelf is kept in this browser and on your account, and showing it
          needs JavaScript. Articles still open and read without it.
        </p>
        <p className="qt-shelf__noscript">
          <TextLink href="/">Find something to read</TextLink>
        </p>
      </noscript>
      {children}
    </div>
  )
}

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
          Your shelf lives in this browser and on your account, and needs
          JavaScript to show. Reading does not.{' '}
          <TextLink href="/">Go to Today</TextLink>
        </p>
      </noscript>
      {children}
    </div>
  )
}

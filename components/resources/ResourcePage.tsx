import Link from 'next/link'
import { prefetchFor } from '@/lib/routing/legacyRoutes'
import type { ReactNode } from 'react'
import { Heading } from '@/system/components/Heading'
import { Prose } from '@/system/components/Prose'

import { ResourceAnchor, type ResourceLink } from './ResourceAnchor'

/**
 * A resource page (Help & Support, Contact, the policies): server HTML on
 * the reading typography, complete with no script. The text comes from the
 * page as written; this frame only lays it out.
 */
export function ResourcePage({
  title,
  eyebrow,
  intro,
  navigationTitle,
  links,
  children,
  footer,
}: {
  title: string
  /** A line above the title ("Last updated: May 19, 2026"). */
  eyebrow?: string
  intro?: string
  navigationTitle?: string
  links?: ResourceLink[]
  children: ReactNode
  footer?: ReactNode
}) {
  return (
    <div className="qt-page qt-resource" data-width="read">
      <article aria-labelledby="resource-title">
        {eyebrow ? <p className="qt-resource__eyebrow">{eyebrow}</p> : null}
        <Heading level={1} variant="display" id="resource-title">
          {title}
        </Heading>
        {intro ? <p className="qt-resource__intro">{intro}</p> : null}
        {links && links.length > 0 ? (
          <nav className="qt-resource__links" aria-label={navigationTitle}>
            <Heading level={2} variant="section">
              {navigationTitle}
            </Heading>
            <ul>
              {links.map((link) => (
                <li key={link.href}>
                  <ResourceAnchor link={link} />
                </li>
              ))}
            </ul>
          </nav>
        ) : null}
        <Prose className="qt-resource__body">{children}</Prose>
        <footer className="qt-resource__footer">
          {footer}
          <p>
            <Link href="/" prefetch={prefetchFor('/')}>
              Back to Today
            </Link>
          </p>
        </footer>
      </article>
    </div>
  )
}

import type { Metadata } from 'next'
import '@/components/resources/resources.css'
import { ResourceAnchor } from '@/components/resources/ResourceAnchor'
import { ResourcePage } from '@/components/resources/ResourcePage'
import {
  supportIntro,
  supportResourceLinks,
  supportSections,
} from '@/lib/copy/support-page'
import { SITE_NAME } from '@/lib/seo/siteMetadata'

const TITLE = 'Help & Support'
const DESCRIPTION =
  'Get help using Quilltip on Stellar testnet. Wallet setup, practice tipping, and support channels.'

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: '/support' },
  openGraph: {
    type: 'website',
    url: '/support',
    siteName: SITE_NAME,
    title: TITLE,
    description: DESCRIPTION,
  },
  twitter: { card: 'summary', title: TITLE, description: DESCRIPTION },
}

/** Help & Support: the same text as before, on the reading typography. */
export default function SupportPage() {
  return (
    <ResourcePage
      title="Help & Support"
      intro={supportIntro}
      navigationTitle="Quick links"
      links={supportResourceLinks}
    >
      {supportSections.map((section) => (
        <section
          key={section.id}
          id={section.id}
          aria-labelledby={`${section.id}-title`}
        >
          <h2 id={`${section.id}-title`}>{section.title}</h2>
          {section.paragraphs.map((paragraph, index) => (
            <p key={`${section.id}-${index}`}>{paragraph}</p>
          ))}
          {section.link ? (
            <p className="qt-resource__action">
              <ResourceAnchor link={section.link} />
            </p>
          ) : null}
        </section>
      ))}
    </ResourcePage>
  )
}

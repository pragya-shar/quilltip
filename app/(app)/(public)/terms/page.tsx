import type { Metadata } from 'next'
import { AppLink } from '@/system/components/AppLink'
import '@/components/resources/resources.css'
import { LegalSections } from '@/components/resources/LegalSections'
import { ResourcePage } from '@/components/resources/ResourcePage'
import { termsLastUpdated, termsSections } from '@/lib/copy/legal-terms'
import { SITE_NAME } from '@/lib/seo/siteMetadata'

const TITLE = 'Terms of Service'
const DESCRIPTION =
  'Terms of Service for Quilltip, the decentralized publishing platform for writers and readers on Stellar testnet.'

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: '/terms' },
  openGraph: {
    type: 'website',
    url: '/terms',
    siteName: SITE_NAME,
    title: TITLE,
    description: DESCRIPTION,
  },
  twitter: { card: 'summary', title: TITLE, description: DESCRIPTION },
}

/** The Terms of Service, word for word, on the reading typography. */
export default function TermsPage() {
  return (
    <ResourcePage
      title="Terms of Service"
      eyebrow={`Last updated: ${termsLastUpdated}`}
      footer={
        <p>
          See also: <AppLink href="/privacy">Privacy Policy</AppLink>
        </p>
      }
    >
      <LegalSections sections={termsSections} />
    </ResourcePage>
  )
}

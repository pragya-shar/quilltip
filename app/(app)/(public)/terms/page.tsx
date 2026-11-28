import type { Metadata } from 'next'
import Link from 'next/link'
import { prefetchFor } from '@/lib/routing/legacyRoutes'
import '@/components/resources/resources.css'
import { LegalSections } from '@/components/resources/LegalSections'
import { ResourcePage } from '@/components/resources/ResourcePage'
import { termsLastUpdated, termsSections } from '@/lib/copy/legal-terms'

export const metadata: Metadata = {
  title: 'Terms of Service',
  description:
    'Terms of Service for Quilltip, the decentralized publishing platform for writers and readers on Stellar testnet.',
  alternates: { canonical: '/terms' },
}

/** The Terms of Service, word for word, on the reading typography. */
export default function TermsPage() {
  return (
    <ResourcePage
      title="Terms of Service"
      eyebrow={`Last updated: ${termsLastUpdated}`}
      footer={
        <p>
          See also:{' '}
          <Link href="/privacy" prefetch={prefetchFor('/privacy')}>
            Privacy Policy
          </Link>
        </p>
      }
    >
      <LegalSections sections={termsSections} />
    </ResourcePage>
  )
}

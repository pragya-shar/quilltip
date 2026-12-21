import type { Metadata } from 'next'
import { AppLink } from '@/system/components/AppLink'
import '@/components/resources/resources.css'
import { AnalyticsChoice } from '@/components/resources/AnalyticsChoice'
import { LegalSections } from '@/components/resources/LegalSections'
import { ResourcePage } from '@/components/resources/ResourcePage'
import {
  analyticsPrivacyRegionLabel,
  analyticsServerKey,
} from '@/lib/analytics/config'
import {
  analyticsPrivacyParagraph,
  privacyLastUpdated,
  privacySections,
} from '@/lib/copy/legal-privacy'
import { SITE_NAME } from '@/lib/seo/siteMetadata'

const TITLE = 'Privacy Policy'
const DESCRIPTION =
  'Privacy Policy for Quilltip, describing how we collect, use, and protect your information.'

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: '/privacy' },
  openGraph: {
    type: 'website',
    url: '/privacy',
    siteName: SITE_NAME,
    title: TITLE,
    description: DESCRIPTION,
  },
  twitter: { card: 'summary', title: TITLE, description: DESCRIPTION },
}

/** The Privacy Policy, word for word, on the reading typography. */
export default function PrivacyPage() {
  const analyticsEnabled = analyticsServerKey() !== null
  const regionLabel = analyticsPrivacyRegionLabel()
  return (
    <ResourcePage
      title="Privacy Policy"
      eyebrow={`Last updated: ${privacyLastUpdated}`}
      footer={
        <p>
          See also: <AppLink href="/terms">Terms of Service</AppLink>
        </p>
      }
    >
      <LegalSections sections={privacySections} />
      <section id="analytics" aria-labelledby="analytics-title">
        <h2 id="analytics-title">Optional product analytics</h2>
        <p>
          {analyticsPrivacyParagraph({
            enabled: analyticsEnabled,
            regionLabel,
          })}
        </p>
        <AnalyticsChoice enabled={analyticsEnabled} />
      </section>
    </ResourcePage>
  )
}

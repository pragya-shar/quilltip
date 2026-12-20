import type { Metadata } from 'next'
import { AppLink } from '@/system/components/AppLink'
import '@/components/resources/resources.css'
import { AnalyticsChoice } from '@/components/resources/AnalyticsChoice'
import { LegalSections } from '@/components/resources/LegalSections'
import { ResourcePage } from '@/components/resources/ResourcePage'
import { analyticsServerKey } from '@/lib/analytics/config'
import { privacyLastUpdated, privacySections } from '@/lib/copy/legal-privacy'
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
          When product analytics is turned on for this site, we ask before
          recording anything. If you allow it, we count page views and a few
          actions, such as joining the waitlist or sending feedback. We also
          record how quickly each page loads and whether it shifts while
          loading, as a rating and a range for each measure, to check the site’s
          speed. A page view records the page path without search terms or other
          query details, so a visit to a public article records that article’s
          link. Events go through Quilltip’s own server to PostHog, hosted in
          the EU, so your IP address is not shared with them. We never include
          what you write, your name, your email address or your wallet address.
          Do Not Track and Global Privacy Control are treated as a refusal.
        </p>
        <AnalyticsChoice enabled={analyticsServerKey() !== null} />
      </section>
    </ResourcePage>
  )
}

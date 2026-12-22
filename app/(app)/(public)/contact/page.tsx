import type { Metadata } from 'next'
import '@/components/resources/resources.css'
import { ResourceAnchor } from '@/components/resources/ResourceAnchor'
import { VolunteerSignup } from '@/components/resources/VolunteerSignup'
import { ResourcePage } from '@/components/resources/ResourcePage'
import {
  contactChannels,
  contactIntro,
  contactNotes,
} from '@/lib/copy/contact-page'
import { SITE_NAME } from '@/lib/seo/siteMetadata'

const TITLE = 'Contact'
const DESCRIPTION =
  'Contact Quilltip for legal, privacy, and security questions about the Stellar testnet platform.'

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: '/contact' },
  openGraph: {
    type: 'website',
    url: '/contact',
    siteName: SITE_NAME,
    title: TITLE,
    description: DESCRIPTION,
  },
  twitter: { card: 'summary', title: TITLE, description: DESCRIPTION },
}

/** Contact: the same text as before, on the reading typography. */
export default function ContactPage() {
  return (
    <ResourcePage
      title="Contact"
      intro={contactIntro}
      navigationTitle="On this page"
      links={[
        ...contactChannels.map((channel) => ({
          label: channel.title,
          href: `#${channel.id}`,
        })),
        { label: 'Volunteer for a study', href: '#volunteer' },
        { label: 'Important notes', href: '#notes' },
      ]}
    >
      {contactChannels.map((channel) => (
        <section
          key={channel.id}
          id={channel.id}
          aria-labelledby={`${channel.id}-title`}
        >
          <h2 id={`${channel.id}-title`}>{channel.title}</h2>
          <p>{channel.description}</p>
          <p className="qt-resource__action">
            <ResourceAnchor
              link={{ label: channel.email, href: `mailto:${channel.email}` }}
            />
          </p>
        </section>
      ))}
      <VolunteerSignup />
      <section id="notes" aria-labelledby="notes-title">
        <h2 id="notes-title">Important notes</h2>
        {contactNotes.map((note, index) => (
          <p key={`note-${index}`}>{note}</p>
        ))}
      </section>
    </ResourcePage>
  )
}

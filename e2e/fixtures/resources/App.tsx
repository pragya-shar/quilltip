import { ConvexProvider, type ConvexReactClient } from 'convex/react'
import { getFunctionName, type FunctionReference } from 'convex/server'
import { ConvexError } from 'convex/values'
import { AppShell } from '../../../shell/AppShell'
import { SheetHost } from '../../../shell/SheetHost'
import { ToastRegion } from '../../../system/components/ToastRegion'
import SupportPage from '../../../app/(app)/(public)/support/page'
import ContactPage from '../../../app/(app)/(public)/contact/page'
import PrivacyPage from '../../../app/(app)/(public)/privacy/page'
import TermsPage from '../../../app/(app)/(public)/terms/page'

/** The readers' addresses that a case may use. */
const READERS = [
  'pilot@example.test',
  'slow@example.test',
  'refused@example.test',
  'busy@example.test',
]
/** Refused at its first try, taken at its second. */
let refusals = 0

// Exercise the real form with no live contacts or backend writes.
const client = {
  async mutation(
    ref: FunctionReference<'mutation'>,
    args: Record<string, unknown>
  ) {
    if (
      getFunctionName(ref) !== 'waitlist:volunteer' ||
      args.consent !== 'pilot-contact-v1' ||
      args.website !== '' ||
      args.device !== 'iphone' ||
      !(
        (args.role === 'reader' && READERS.includes(String(args.email))) ||
        (args.role === 'writer' && args.email === 'writer@example.test')
      )
    )
      throw new Error('Fixture refused this signup')
    if (args.email === 'busy@example.test')
      throw new ConvexError(
        'Please try again in a minute or volunteer by email at support@quilltip.me.'
      )
    const refused = args.email === 'refused@example.test' && refusals++ === 0
    if (refused || args.email === 'slow@example.test')
      await new Promise((resolve) => setTimeout(resolve, 20_000))
    if (refused) throw new Error('Fixture refused this signup once')
    return { ok: true }
  },
} as unknown as ConvexReactClient

const PAGES: Record<string, () => React.ReactNode> = {
  '/support': () => <SupportPage />,
  '/contact': () => (
    <ConvexProvider client={client}>
      <ContactPage />
    </ConvexProvider>
  ),
  '/privacy': () => <PrivacyPage />,
  '/terms': () => <TermsPage />,
}

/** A resource page (the real route component) in the real shell. */
export function FixtureApp({ path }: { path: string }) {
  const Page = PAGES[path] ?? PAGES['/support']!
  return (
    <AppShell
      beside={
        <>
          <SheetHost />
          <ToastRegion />
        </>
      }
    >
      <Page />
    </AppShell>
  )
}

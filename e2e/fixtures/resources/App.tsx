import { AppShell } from '../../../shell/AppShell'
import { SheetHost } from '../../../shell/SheetHost'
import { ToastRegion } from '../../../system/components/ToastRegion'
import SupportPage from '../../../app/(app)/(public)/support/page'
import ContactPage from '../../../app/(app)/(public)/contact/page'
import PrivacyPage from '../../../app/(app)/(public)/privacy/page'
import TermsPage from '../../../app/(app)/(public)/terms/page'

const PAGES: Record<string, () => React.ReactNode> = {
  '/support': () => <SupportPage />,
  '/contact': () => <ContactPage />,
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

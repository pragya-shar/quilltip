import type { Metadata } from 'next'
import '@/components/you/you.css'
import { Heading } from '@/system/components/Heading'
import { TextLink } from '@/system/components/TextLink'
import { PushedHeader } from '@/shell/PushedHeader'
import { PushedScreen } from '@/shell/PushedScreen'
import { analyticsServerKey } from '@/lib/analytics/config'
import { YouView } from '@/components/you/YouView'

/** With no script nothing here can load: hide the waiting profile. */
const NO_SCRIPT_STYLE = '.qt-you{display:none}'

export const metadata: Metadata = {
  title: 'You',
  robots: { index: false, follow: false },
}

/**
 * You: your profile and your account, a pushed screen. Everything here is
 * the signed-in person's own and is drawn in the browser; with no script
 * the page says so.
 */
export default function YouRoute() {
  const analyticsEnabled = analyticsServerKey() !== null
  return (
    <PushedScreen>
      <PushedHeader fallbackHref="/" backLabel="Back to Today" />
      <div className="qt-page qt-you-page" data-width="read">
        <Heading level={1} variant="title" className="qt-visually-hidden">
          You
        </Heading>
        <noscript>
          <style>{NO_SCRIPT_STYLE}</style>
          <p className="qt-you__plain qt-you__noscript">
            Your profile and account settings need JavaScript. Reading does not.{' '}
            <TextLink href="/">Go to Today</TextLink>
          </p>
        </noscript>
        <YouView analyticsEnabled={analyticsEnabled} />
      </div>
    </PushedScreen>
  )
}

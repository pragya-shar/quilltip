import type { Metadata, Viewport } from 'next'
import { headers } from 'next/headers'
import '@/system/system.css'
import '@/shell/shell.css'
import {
  readingFace,
  readingFaceStyle,
  readingFaceUpgradeData,
  readingItalicFace,
} from '@/system/fonts'
import { ToastRegion } from '@/system/components/ToastRegion'
import { AppProviders } from '@/shell/AppProviders'
import { AppShell } from '@/shell/AppShell'
import { DeferredPaymentsShell } from '@/shell/DeferredPaymentsShell'
import { PaymentsSlot } from '@/shell/PaymentsSlot'
import { SheetHost } from '@/shell/SheetHost'
import { PRE_PAINT_SCRIPT } from '@/shell/prePaint'
import { EARLY_TIP_SCRIPT } from '@/shell/earlyTipScript'
import { READING_INPUT_SCRIPT } from '@/components/read/readingInput'
import { analyticsServerKey } from '@/lib/analytics/config'
import { NONCE_HEADER } from '@/lib/security/contentSecurityPolicy'
import { pageOrigin, SITE_NAME } from '@/lib/seo/siteMetadata'

export const metadata: Metadata = {
  metadataBase: new URL(pageOrigin()),
  title: { default: SITE_NAME, template: `%s · ${SITE_NAME}` },
}

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  // Content may run under the notch and home indicator; the shell pads it
  // with the safe-area tokens.
  viewportFit: 'cover',
  // Android Chrome shrinks the layout for the on-screen keyboard, so fixed
  // controls stay above it.
  interactiveWidget: 'resizes-content',
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#f8fafc' },
    { media: '(prefers-color-scheme: dark)', color: '#0a0e11' },
  ],
}

/**
 * The application's root layout, beside app/(legacy)'s. It loads only the
 * design system's CSS and the reading face, and composes its own providers.
 * No loading.tsx or Suspense sits above page content in this group's root
 * or public segment: reading arrives in the first response and works with
 * no script. Loading boundaries belong in app/(app)/(signed-in)/.
 */
export default async function AppRootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  // Reading the request renders every page per request, so Next.js adds the
  // CSP nonce from proxy.ts to its own scripts; the theme script gets it too.
  const nonce = (await headers()).get(NONCE_HEADER) ?? undefined
  // Only load the late analytics consent boundary when analytics is enabled at
  // build time AND validly configured on the server; checking the literal
  // public flag here lets the build eliminate the loader completely when off.
  const afterMain =
    process.env.NEXT_PUBLIC_ANALYTICS_ENABLED === 'true' &&
    analyticsServerKey() !== null
      ? await import('@/shell/DeferredAnalyticsShell').then(
          ({ DeferredAnalyticsShell }) => <DeferredAnalyticsShell />
        )
      : undefined
  return (
    <html
      lang="en"
      className={`${readingFace.variable} ${readingItalicFace.variable}`}
      style={readingFaceStyle}
      data-reading-faces={readingFaceUpgradeData}
      suppressHydrationWarning
    >
      <head>
        {/* Before paint: the stored theme, and whether a session token
            is held (shell/prePaint.ts); a tip pressed before the scripts
            run (shell/earlyTip.ts). */}
        <script
          nonce={nonce}
          dangerouslySetInnerHTML={{
            __html: PRE_PAINT_SCRIPT + READING_INPUT_SCRIPT + EARLY_TIP_SCRIPT,
          }}
        />
      </head>
      <body>
        <AppProviders>
          <AppShell
            afterMain={afterMain}
            beside={
              <>
                <SheetHost />
                <ToastRegion />
                <PaymentsSlot>
                  <DeferredPaymentsShell />
                </PaymentsSlot>
              </>
            }
          >
            {children}
          </AppShell>
        </AppProviders>
      </body>
    </html>
  )
}

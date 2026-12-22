import type { NextConfig } from 'next'
import bundleAnalyzer from '@next/bundle-analyzer'
import { assertPreviewBackend } from './lib/deploy/previewBackend'
import { legacyRouteTree } from './lib/routing/legacyRouteTree'
import {
  legacyArticlePageServes,
  legacyWriterPageServes,
} from './lib/routing/legacyWriterPage'
import { signInPathFromRoutes } from './lib/routing/signInPath'
import { walletConnectProjectId } from './lib/stellar/v2/walletconnect-gate'
import { StrKey } from '@stellar/stellar-sdk'
import {
  checkFirstTipToken,
  checkTokenSetting,
} from './lib/payments/tokenSetting'

assertPreviewBackend(process.env)

// WalletConnect is on with a Reown project ID and off without one
// (lib/stellar/v2/walletconnect-gate.ts). A malformed ID stops the build,
// the dev server and `next start`.
walletConnectProjectId(process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID)

// The token a balance tip moves is the network's native one, committed per
// network (lib/payments/tokenSetting.ts). An override that is set but is not
// a contract id stops the build, the dev server and `next start`.
checkTokenSetting(
  { NEXT_PUBLIC_TOKEN_CONTRACT_ID: process.env.NEXT_PUBLIC_TOKEN_CONTRACT_ID },
  (id) => StrKey.isValidContract(id)
)
// The first tip is priced in XLM: its switch is on only with the network's
// native token, or the build, the dev server and `next start` stop.
checkFirstTipToken({
  NEXT_PUBLIC_FIRST_TIP: process.env.NEXT_PUBLIC_FIRST_TIP,
  NEXT_PUBLIC_TOKEN_CONTRACT_ID: process.env.NEXT_PUBLIC_TOKEN_CONTRACT_ID,
  NEXT_PUBLIC_NETWORK_PASSPHRASE: process.env.NEXT_PUBLIC_NETWORK_PASSPHRASE,
  NEXT_PUBLIC_STELLAR_NETWORK: process.env.NEXT_PUBLIC_STELLAR_NETWORK,
})

const withBundleAnalyzer = bundleAnalyzer({
  enabled: process.env.ANALYZE === 'true',
  openAnalyzer: false,
})

/** A link preview card loads Next's image renderer through Node. */
const CARD_FILES = [
  './node_modules/next/og.js',
  './node_modules/next/dist/server/og/image-response.js',
  './node_modules/next/dist/compiled/@vercel/og/index.node.js',
  './node_modules/next/dist/compiled/@vercel/og/resvg.wasm',
  './node_modules/next/dist/compiled/@vercel/og/yoga.wasm',
  './node_modules/next/dist/compiled/@vercel/og/Geist-Regular.ttf',
  './node_modules/next/dist/compiled/@vercel/og/package.json',
]

const nextConfig: NextConfig = {
  agentRules: false,
  // Two root layouts: the application shell, app/(app), and the pages it
  // replaces, app/(legacy). A URL that matches neither renders
  // app/global-not-found.tsx.
  experimental: {
    globalNotFound: true,
    // Turbopack merges a chunk smaller than this (unminified bytes) into
    // others rather than serve it as one more file. With the default
    // (50 KB), removing a few legacy pages split the code every page shares
    // into one more file: +0.9 KB gzip on every route. At 80 KB every
    // measured route's first load is smaller, the in-app moves fetch no
    // more, and the build's client JS grows by about 8% (later-loaded
    // files a few KB larger). An experimental Turbopack option, measured on
    // Next.js 16.4.6 (figures in the pull request that set it): measure
    // again at a Next.js upgrade.
    turbopackChunking: { minChunkSize: 80_000 },
  },
  // Vercel builds with immutable asset paths (`/_next/static/immutable/`).
  // QUILLTIP_IMMUTABLE_ASSETS=1 makes a local build match, for measurements
  // such as scripts/perf/tap-to-visible.ts. Off for every other build.
  ...(process.env.QUILLTIP_IMMUTABLE_ASSETS === '1' && {
    supportsImmutableAssets: true,
  }),
  // The paths the legacy pages still serve, so the shell's links to them
  // never prefetch (lib/routing/legacyRoutes.ts); where the shell's "Sign in"
  // goes, the shell's sign-in page once it is in the route tree
  // (lib/routing/signInPath.ts); and whether the legacy writer page still
  // serves /{handle}, so the proxy sends its font preloads only then, and
  // whether the legacy writer and article pages still serve their paths, so
  // the proxy answers an outage there and leaves the shell's pages their own
  // (lib/routing/legacyWriterPage.ts).
  env: {
    // Always a build constant, '' when unset: a build with the first tip off
    // folds its branches away instead of reading the value at run time.
    NEXT_PUBLIC_FIRST_TIP: process.env.NEXT_PUBLIC_FIRST_TIP ?? '',
    // Always a build constant, '' when unset: a build with analytics off folds
    // the shell loader branch away instead of reading the value at run time.
    NEXT_PUBLIC_ANALYTICS_ENABLED:
      process.env.NEXT_PUBLIC_ANALYTICS_ENABLED ?? '',
    NEXT_PUBLIC_LEGACY_ROUTES: JSON.stringify(legacyRouteTree()),
    NEXT_PUBLIC_SIGN_IN_PATH: signInPathFromRoutes(),
    QUILLTIP_LEGACY_WRITER_PAGE: legacyWriterPageServes() ? '1' : '0',
    QUILLTIP_LEGACY_ARTICLE_PAGE: legacyArticlePageServes() ? '1' : '0',
  },
  // Put page metadata in <head> for every client, not only Next's built-in bot
  // list, so all crawlers and link previews see article titles and tags. Pages
  // that set metadata already await the same data, so nothing is delayed.
  // Today and the Shelf read the article route's client-reference manifest
  // on the server (shell/articleRouteFiles.ts), so it ships with them.
  outputFileTracingIncludes: {
    '/': [
      '.next/server/app/(app)/(public)/[[]username]/[[]slug]/page_client-reference-manifest.js',
    ],
    '/shelf': [
      '.next/server/app/(app)/(public)/[[]username]/[[]slug]/page_client-reference-manifest.js',
    ],
    '/p/*/card': CARD_FILES,
    '/*/*/card': CARD_FILES,
  },
  htmlLimitedBots: /.*/,
  // Playwright's default base URL is http://127.0.0.1:3100. `next dev` serves
  // its client bundles only to allowed hosts, so without this a page opened on
  // 127.0.0.1 never hydrates. Development server only.
  allowedDevOrigins: ['127.0.0.1'],
  // Pages render per request (proxy.ts adds a CSP nonce). React would then
  // send font preloads as Link response headers, so fonts start before the
  // HTML is parsed and compete with the render-blocking stylesheets. Keep
  // preloads in the HTML, where the browser fetches stylesheets first, as it
  // did when these pages were prerendered.
  reactMaxHeadersLength: 0,
  turbopack: {
    resolveAlias: {
      '@ngneat/elf-devtools': './lib/stubs/elf-devtools.ts',
    },
  },
  // The image resizer (/_next/image) is off: no page uses it (images render
  // as plain <img> under the reading image rule), and a resizer that is on
  // converts any image on an allowed host for any visitor. With
  // `unoptimized` Next answers the route 404; the empty pattern lists leave
  // the host's resizer, if it reads them, no remote image and none of the
  // site's files (Next adds only its own /_next/static/media). Pages and
  // articles still load images from lib/security/imageSources.ts (img-src and
  // the renderers). scripts/article-content/image-resizer-off.test.ts.
  images: {
    unoptimized: true,
    remotePatterns: [],
    localPatterns: [],
  },
}

export default withBundleAnalyzer(nextConfig)

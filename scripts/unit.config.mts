import { defineConfig } from 'vitest/config'

// Plain unit tests for lib/ helpers and tooling that need no Convex runtime.
export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    environment: 'node',
    include: [
      'scripts/network/*.test.ts',
      'scripts/profile/*.test.ts',
      // Protected-route auth gate (lib/auth/sessionConfirmation).
      'scripts/auth/*.test.ts',
      // The sign-in suite's runner: start-up and stop (scripts/auth-e2e/run.ts).
      'scripts/auth-e2e/*.test.ts',
      'scripts/health/*.test.ts',
      'scripts/wallet/*.test.ts',
      'scripts/stellar/*.test.ts',
      // v2 tip flow state, basket and amount rules (lib/tip/v2).
      'scripts/tip-flow/*.test.ts',
      // The other scripts/chain suites run in the edge runtime (test:chain).
      'scripts/chain/canonical-article.test.ts',
      'scripts/pr-hygiene/*.test.ts',
      'scripts/brand/*.test.ts',
      // The CI fixture shards against the fixture suite list.
      'scripts/ci/*.test.ts',
      'scripts/contracts/*.test.ts',
      'scripts/perf/*.test.ts',
      'scripts/payments/*.test.ts',
      'scripts/nft/*.test.ts',
      // The article storage status panel (components/articles/ArweaveStatus).
      'scripts/storage/*.test.ts',
      // Browser tab modules over fake-indexeddb and Node WebCrypto.
      'scripts/tab/*.test.ts',
      // Tab screens: flows and state models (lib/tab-ui).
      'scripts/tab-ui/*.test.ts',
      // Dialog focus: where focus returns on close (components/ui).
      'scripts/ui/*.test.ts',
      // Article content: links, embeds and images in the readers (happy-dom).
      'scripts/article-content/*.test.{ts,tsx}',
      // Convex default-runtime code bundled as Convex bundles it.
      'scripts/convex-runtime/*.test.ts',
      // Browse ranking (#818): the pure ranking and the comparison script.
      'scripts/ranking/*.test.ts',
    ],
  },
})

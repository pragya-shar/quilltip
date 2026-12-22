import { defineConfig } from 'vitest/config'

// The tab suites again, without a global Buffer (the Convex default runtime
// has none): prepare, sign, accept and settle must not rely on it.
export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    environment: 'edge-runtime',
    // Several jobs share a developer's machine, so a case may wait there for
    // its turn. On CI a case that hangs or becomes slow still fails at 5 s.
    testTimeout: process.env.CI ? 5_000 : 30_000,
    include: [
      'scripts/chain/tab-encoding.test.ts',
      'scripts/chain/tab-ledger.test.ts',
      'scripts/chain/tab-settler.test.ts',
    ],
    setupFiles: [
      'scripts/lib/edge-runtime-uint8array.ts',
      'scripts/chain/no-buffer-global.ts',
    ],
    server: { deps: { inline: ['convex-test'] } },
  },
})

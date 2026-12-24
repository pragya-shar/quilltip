import { defineConfig } from 'vitest/config'

/**
 * A saved first tip on the local network: the gift, the tip and its payout,
 * with the Convex functions in convex-test. Run through
 * `scripts/integration/run.ts`, which starts the network and builds the
 * contracts, or directly with QUILLTIP_WASM_DIR set.
 */
export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    environment: 'edge-runtime',
    include: ['scripts/integration/saved-tip.test.ts'],
    setupFiles: ['scripts/lib/edge-runtime-uint8array.ts'],
    server: { deps: { inline: ['convex-test'] } },
    testTimeout: 300_000,
    hookTimeout: 600_000,
    fileParallelism: false,
  },
})

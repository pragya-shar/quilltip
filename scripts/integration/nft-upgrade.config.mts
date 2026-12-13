import { defineConfig } from 'vitest/config'

// The collectible upgrade tool on a local network whose ledger entries archive
// within minutes. `scripts/integration/nft-upgrade-run.ts` starts that network
// and this suite; `scripts/integration/run.ts` starts neither.
export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    environment: 'node',
    include: ['scripts/integration/nft-upgrade.test.ts'],
    testTimeout: 1_200_000,
    hookTimeout: 600_000,
    fileParallelism: false,
    sequence: { concurrent: false },
    bail: 1,
  },
})

import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    environment: 'edge-runtime',
    // Several jobs share a developer's machine, so a case may wait there for
    // its turn. On CI a case that hangs or becomes slow still fails at 5 s.
    testTimeout: process.env.CI ? 5_000 : 30_000,
    include: ['scripts/articles/*.test.ts', 'scripts/passages/*.test.ts'],
    setupFiles: ['scripts/lib/edge-runtime-uint8array.ts'],
    server: { deps: { inline: ['convex-test'] } },
  },
})

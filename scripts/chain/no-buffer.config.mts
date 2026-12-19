import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

// The tab, gift, sponsor and account deploy suites again, without a global
// Buffer (the Convex default runtime has none): prepare, sign, accept, settle,
// give and deploy must not rely on it. An imported Buffer is the `buffer`
// package's, as in the deployed bundle, and not Node's, which knows more
// encodings.
export default defineConfig({
  resolve: {
    tsconfigPaths: true,
    alias: [
      {
        find: /^buffer$/,
        replacement: fileURLToPath(
          new URL('../../node_modules/buffer/index.js', import.meta.url)
        ),
      },
    ],
  },
  test: {
    environment: 'edge-runtime',
    include: [
      'scripts/chain/first-deploy-orders.test.ts',
      'scripts/chain/practice-actions.test.ts',
      'scripts/chain/sponsor-actions.test.ts',
      'scripts/chain/tab-encoding.test.ts',
      'scripts/chain/tab-ledger.test.ts',
      'scripts/chain/tab-settler.test.ts',
      'scripts/chain/web-crypto.test.ts',
    ],
    setupFiles: [
      'scripts/lib/edge-runtime-uint8array.ts',
      'scripts/chain/no-buffer-global.ts',
    ],
    server: { deps: { inline: ['convex-test'] } },
  },
})

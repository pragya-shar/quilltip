import type { FixtureSuite } from './types'

/**
 * The resources package's fixture suites. Owned by that package.
 *
 * `resources`: Help & Support, Contact, Privacy and Terms (the real route
 * components) server-rendered and hydrated in the real shell: every
 * paragraph word for word, the mail addresses, the policies' links,
 * landmarks, widths, and the policies with JavaScript off.
 */
export const suites: readonly FixtureSuite[] = [
  {
    name: 'resources',
    server: 'e2e/fixtures/resources/server.mjs',
    port: 4270,
    spec: 'e2e/resources.spec.ts',
    config: 'e2e/fixtures/resources/playwright.config.ts',
    env: {},
  },
]

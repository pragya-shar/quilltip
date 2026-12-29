/**
 * The fixture shards of the CI job `e2e-fixtures`, one job each. Every suite
 * in `scripts/fixture-suites.ts` is in exactly one shard
 * (`scripts/ci/fixture-shards.test.ts`). `scripts/ci/plan.ts` turns this list
 * into the job's matrix, keeping only the shards that a change can affect.
 */
import { SURFACES_GROUP, surfacesGroup } from '../fixture-suites'

export type Shard = {
  /** The job name says `Playwright (fixtures, <shard>)`. */
  shard: string
  /** `--suite` value for `scripts/run-fixture-e2e.ts`. */
  suites: string
  /** Playwright engines to install, separated by spaces. */
  browsers: string
}

/**
 * What is wrong with a shard list, one sentence per problem: a shard that
 * names a suite `scripts/fixture-suites.ts` does not define, a suite whose
 * server file is gone, a shard left with no suite, a suite that names a
 * shard of its own which does not list it, a suite in no shard.
 */
export function shardProblems(
  shards: readonly Shard[],
  suites: readonly { name: string; server: string }[],
  surfaces: readonly { name: string; shard?: string }[],
  exists: (file: string) => boolean
): string[] {
  const problems: string[] = []
  const named = new Set<string>()
  for (const shard of shards) {
    for (const name of shard.suites.split(',').map((n) => n.trim())) {
      if (name === SURFACES_GROUP) {
        for (const s of surfacesGroup(surfaces)) named.add(s.name)
        continue
      }
      named.add(name)
      const suite = suites.find((s) => s.name === name)
      if (!suite) {
        problems.push(
          `Shard "${shard.shard}" names suite "${name}", which scripts/fixture-suites.ts does not define: remove "${name}" from that shard in scripts/ci/shards.ts.`
        )
      } else if (!exists(suite.server)) {
        problems.push(
          `Suite "${name}" has no server at ${suite.server}: remove it from scripts/fixture-suites.ts and from shard "${shard.shard}" in scripts/ci/shards.ts.`
        )
      }
    }
    const kept = shard.suites
      .split(',')
      .map((n) => n.trim())
      .filter((n) => n === SURFACES_GROUP || suites.some((s) => s.name === n))
    if (kept.length === 0) {
      problems.push(
        `Shard "${shard.shard}" has no suite left: remove it from scripts/ci/shards.ts.`
      )
    }
  }
  for (const suite of surfaces) {
    if (
      suite.shard &&
      !shards.some(
        (s) =>
          s.shard === suite.shard &&
          s.suites.split(',').some((n) => n.trim() === suite.name)
      )
    ) {
      problems.push(
        `Suite "${suite.name}" names shard "${suite.shard}", which does not list it: add a shard "${suite.shard}" with suite "${suite.name}" to scripts/ci/shards.ts.`
      )
    }
  }
  for (const suite of suites) {
    if (!named.has(suite.name)) {
      problems.push(
        `Suite "${suite.name}" is in no shard: add it to a shard in scripts/ci/shards.ts.`
      )
    }
  }
  return problems
}

export const SHARDS: readonly Shard[] = [
  { shard: 'presentation', suites: 'recovery', browsers: 'chromium' },
  { shard: 'payments', suites: 'payments', browsers: 'chromium' },
  { shard: 'wallet', suites: 'wallet', browsers: 'chromium' },
  // Article images (#615): the server HTML, the read-only body and the
  // writing editor, in Chromium and WebKit.
  {
    shard: 'article-images',
    suites: 'article-images',
    browsers: 'chromium webkit',
  },
  // The tab session-key suite runs in all three engines.
  { shard: 'tab', suites: 'tab', browsers: 'chromium firefox webkit' },
  // The tab screens: every state in Chromium, key paths in all three.
  { shard: 'tab-ui', suites: 'tab-ui', browsers: 'chromium firefox webkit' },
  // The balance tip and screens: phone in Chromium and WebKit.
  { shard: 'balance', suites: 'balance', browsers: 'chromium webkit' },
  // The design system gallery and the application shell: three widths with
  // real touch and keys, in Chromium and WebKit.
  { shard: 'system', suites: 'system', browsers: 'chromium webkit' },
  // Every rebuilt surface's suite (e2e/suites/, one file per package), in
  // Chromium and WebKit. A package adds its file; a suite gets a shard of
  // its own only when it is too long to share this shard's time.
  { shard: 'surfaces', suites: SURFACES_GROUP, browsers: 'chromium webkit' },
  // The Pocket's suite, over an hour in one job on CI, runs as four: for each
  // engine the phone, then the wider widths (e2e/suites/pocket.ts).
  {
    shard: 'pocket-chromium-phone',
    suites: 'pocket-chromium-phone',
    browsers: 'chromium',
  },
  {
    shard: 'pocket-chromium-wide',
    suites: 'pocket-chromium-wide',
    browsers: 'chromium',
  },
  {
    shard: 'pocket-webkit-phone',
    suites: 'pocket-webkit-phone',
    browsers: 'webkit',
  },
  {
    shard: 'pocket-webkit-wide',
    suites: 'pocket-webkit-wide',
    browsers: 'webkit',
  },
  // The article view, over half an hour in one job on CI, runs as two, one
  // for each engine (e2e/suites/read.ts).
  { shard: 'read-chromium', suites: 'read-chromium', browsers: 'chromium' },
  { shard: 'read-webkit', suites: 'read-webkit', browsers: 'webkit' },
  // A newcomer's first tip and the article's first-tip bar: about five
  // minutes on CI, which the surfaces shard's 15 could not also hold.
  {
    shard: 'newcomer',
    suites: 'newcomer,newcomer-article',
    browsers: 'chromium webkit',
  },
  // Write's spec, about 25 minutes in one job on CI, runs as three: the phone
  // in both engines, then the wider widths by engine (e2e/suites/write.ts).
  {
    shard: 'write-phone',
    suites: 'write-phone',
    browsers: 'chromium webkit',
  },
  { shard: 'write-wide', suites: 'write-wide', browsers: 'chromium' },
  {
    shard: 'write-webkit-wide',
    suites: 'write-webkit-wide',
    browsers: 'webkit',
  },
  // These two account suites take about six minutes together on CI.
  { shard: 'account', suites: 'signin,you', browsers: 'chromium webkit' },
  // Add money, quick tips and turning them off: three phone widths in
  // Chromium and WebKit, about five minutes.
  { shard: 'add-money', suites: 'add-money', browsers: 'chromium webkit' },
]

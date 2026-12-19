# How CI decides what to run

[CI](../../.github/workflows/ci.yml) runs every job once a day on `main`'s
latest commit (04:41 UTC, the daily run). On a pull request, a first job,
**What changed** ([scripts/ci/plan.ts](../../scripts/ci/plan.ts)), reads the files that the
pull request's merge commit changes against its base (`HEAD^1..HEAD`) and turns
on only the jobs those files can affect. Its job summary lists each job, whether
it runs, and the changed file that made it run.

## The job groups

| Group                                                                       | Runs on a pull request when a changed file is                                                                   |
| --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Lint & Typecheck, Dependency Audit                                          | always                                                                                                          |
| Production build checks, Page-load Budget, Font Fallbacks, local auth       | any file that is not in `OUTSIDE_APP` (docs, Markdown, contracts, contract and integration scripts, PR hygiene) |
| Contracts                                                                   | under `contracts/` or `scripts/contracts/`                                                                      |
| Contracts (local network)                                                   | under `contracts/`, `scripts/contracts/` or `scripts/integration/`, or a file those scripts import              |
| Playwright (fixtures, _shard_), one job per shard in `scripts/ci/shards.ts` | an input of one of the shard's suites; the job runs only those suites                                           |

A change to `package.json`, `bun.lock`, `bunfig.toml`, `tsconfig.json`,
`.github/workflows/ci.yml`, `scripts/ci/` or `patches/`, or to a path under a
top-level entry that the base does not have, runs everything.

A change to a shared input runs every fixture shard, whatever its bundle
reads. The shared inputs (`SHARED` and `SHARED_ENTRIES`) are the files that
change what every fixture suite sees but sit in no suite's bundle:
`proxy.ts` and everything it imports, the routing registries
(`lib/routing/redirects/`, `lib/routing/segments/`: a redirect or a reserved
segment moves another suite's paths), `next.config.ts` and its imports, the
CSP module, the TypeScript and Playwright configs, and the fixture runner
with the suite registry (`scripts/fixture-suites.ts`, `e2e/suites/`). The
shell, the layouts and the generated API types are not on the list: a suite
that renders them has them in its bundle.

## A fixture suite's inputs

The inputs come from the code, computed on every run:

- the files the suite's server bundles: `scripts/ci/record-bundle.ts` runs the
  server up to `Bun.serve` and records what each `Bun.build` call read,
  including the stand-in modules its plugins substitute;
- the specs `playwright test --list` finds for the suite, its config and global
  setup, and every repository file they import;
- the server's own folder, and the paths it names as strings (stand-in modules
  in other fixture folders, `public/`, font folders it reads at request time);
- the CSS that `app/globals.css` and the server's own CSS pull in with
  `@import`;
- the runner and registry files every suite shares (`FIXTURE_COMMON`), and for
  a rebuilt surface's suite, its package file in `e2e/suites/`.

## Failing closed

- What changed writes the full plan first, before it installs anything, and
  replaces it with the filtered plan only when planning succeeds within five
  minutes. A planning error or timeout leaves the full plan.
- When What changed itself fails, every job still runs (the fixture suites in
  one job), and Required fails.
- What changed must pass, or Required fails.
- A job may be skipped only when What changed planned it off. A skipped job
  that was planned on fails Required, as does any failed or cancelled job.
- If planning throws, every job runs. If one suite's inputs cannot be computed
  (its server or specs do not build, Playwright cannot list it), that suite
  runs. A deleted file that a remaining file still imports makes the importer's
  bundle fail, so its suite runs.
- The daily run on `main` runs everything, so a merge that the filter judged
  wrongly shows on the next daily run. A merge gets no run of its own: the
  pull request's run tested the same tree, and the production deploy starts
  at the merge without waiting for any run.
- The daily run is read each day, and a red daily run is treated as a red
  `main` was. GitHub notifies only the account that last changed its cron
  line, so the
  [hourly production check](../DEPLOYMENT.md#hourly-production-check) also
  fails while the latest daily run is red.

## Draft pull requests

- A push to a draft runs only What changed, Lint & Typecheck and Dependency
  Audit. Every planned job (the builds, the page-load and font checks, the
  browser suites and both contract jobs) is skipped, also on Re-run all jobs.
- Required fails on every draft run, whatever ran: a job skipped by its
  condition reports success to GitHub, so Required is the one check that
  refuses a draft.
- Marking the draft ready starts a run (`ready_for_review`) that plans from
  the changes on the same head, as any ready pull request's push does. That
  run is the one Required can pass.
- Whether the pull request is a draft is read from the GitHub API when What
  changed runs, not from the event. A push and a mark-ready seconds apart
  start two runs in one concurrency group. The one that survives may carry
  the older draft flag in its event, but it plans from the state at that
  moment.
- What changed's first step reads the state with the runner's `gh`, before
  any of the pull request's code is checked out or run. So only that step
  has the token. The plan takes its answer as an argument (`draftState` in
  `scripts/ci/plan.ts`), and Required reads the value the plan used from
  What changed's `draft` output.
- When the API gives no answer (an error, a refusal or a hang of more than a
  minute), the event decides. Then a draft flag gives the draft set and a
  failed Required, never fewer jobs on a green run. Required fails closed:
  only `false` counts as ready.
- The `ci-full` label also runs everything on a draft, for an early full run;
  Required still fails until the pull request is marked ready. Adding the
  label starts no run: it applies from the next push, reopen or mark-ready.
- **Re-run all jobs** on a draft keeps the draft plan while it is a draft.
  A re-run reads the draft state again, but its labels are the ones its
  event had.
- Do not re-run an old draft run after marking the pull request ready:
  push, or mark the pull request ready again. The old run shares the pull
  request's concurrency group, so it cancels the ready run.
  - **Re-run all jobs** then reads the pull request as ready and runs
    everything (attempt 2), which takes longer.
  - **Re-run failed jobs** re-runs only Required, with the draft value of
    the first attempt, so it puts a failed Required back.
- A problem in the shard list gives a draft the full plan, as it does every
  run (more jobs, never fewer).
- What a draft does not tell its author: the production build, the
  page-load budget, font fallbacks, both local-auth jobs, every fixture shard
  and both contracts jobs. They run once the pull request is marked ready, or
  with the `ci-full` label and a push.
- The choice is `modeFor` in `scripts/ci/plan.ts`; the daily run and a run
  started by hand still run everything.

## A full run on a pull request

- **Re-run failed jobs** keeps the first plan, so it is not a full run.
- The `ci-full` label: every later push to the pull request runs everything,
  until the label is removed. Adding the label starts no run by itself, so
  push after adding it. On a ready pull request Re-run all jobs runs
  everything anyway; on a draft a re-run keeps the draft plan (above).
- **Re-run all jobs** on the run's page, for one run: from attempt 2 on, What
  changed plans everything.

Recommended practice: use a full run before merging a pull request that
changes `proxy.ts`, a routing registry, or the shell's sheet and focus code,
and one whose filtered runs passed while a job it skipped failed on the daily
run.

## A full run on a branch, without a pull request

`gh workflow run ci.yml --ref <branch>` starts a run by hand (the
`workflow_dispatch` event; write access needed). `modeFor` gives every event
other than a pull request the full plan, so it runs every job on the branch
head. It is grouped by branch (`github.ref`), as a push is, and only pull
request runs cancel one another, so a run by hand and the branch's pull request
runs never stop each other. Its Required job reports as
`Required (branch run)`: with two checks named Required on one commit, branch
protection would read either one.

## Inputs named as strings

A bundler follows `import` statements only. Some inputs are named as strings
instead: an `import.meta.glob('../../convex/**/*.ts')` in a test, a vitest
`setupFiles` entry, a Playwright `globalSetup`, a file-set check that lists a
folder (the bindings check), a route tree read with `node:fs`, a URL built
from `import.meta.url`, a template `import()`, a child process.

- The planner scans every code file in a filtered job's inputs for these
  constructs (`STRING_CONSTRUCTS` in `scripts/ci/string-inputs.ts`).
- Each file that has one needs an entry in `STRING_INPUTS` that names what it
  reads, as globs, and says how many constructs the file has. A glob entry
  covers files of one standard shape (every fixture server's one font read,
  every Playwright config's `globalSetup`), with the same count for every file
  it matches; a matching file with a different count, none included, needs an
  exact entry.
- An entry's `to` globs become inputs of every job whose inputs hold the file.
  `paths` globs count only when a file there is added or deleted: the route
  trees read which pages exist, not what they say.
- An entry applies to its file whether or not the scan finds a construct, so a
  read the constructs miss is listed by hand with an entry for that file.
- The inputs grow to a fixed point: the code files that any content glob of a
  set reaches (an entry's `to` globs and the set's own patterns) are added
  with everything they import, and scanned in turn (the `lib/` files
  that `convex/` imports are inputs of the local-network job this way).
- A file with constructs and no entry, or a count that differs from its entry,
  makes its job's inputs unknown, so the job runs.
  `scripts/ci/string-inputs.test.ts` runs the same check in Lint & Typecheck
  and fails with the file and the count; it also reports any job whose inputs
  cannot be computed, which would otherwise run on every pull request
  unnoticed. `scripts/ci/plan-wiring.test.ts` plans single-file changes
  through the real planner.

## What the filter does not see

- Tailwind scans the whole repository for class names, so a class added in an
  unrelated file adds a CSS rule to every fixture page. The rule only matters
  for an element that carries that class, and such an element's file is an
  input. A class name built at run time from parts is the exception.
- A server that builds more code after it starts serving is not recorded. No
  server does so today.
- A read through a name the constructs leave out because it matches too much
  else (`stat(`, `access(`, `exec(`), or a path built from parts and read
  elsewhere. Such an input needs an entry in `STRING_INPUTS` by hand.
- A file reached only through a `paths` glob is not followed: its contents are
  not an input.
- A file that swaps one read for another, keeping its count, stays covered by
  its entry: the count catches a read added or removed, not a read changed.
- Constructs the scan does not match, none of which the scanned files use
  today: async `stat`, `access`, `exec`, `execFile` and `fork`, `new Glob`
  imported from `bun`, Bun shell commands, `import()` of a variable, imports
  under another name, `fs.cpSync`, `realpathSync`, and
  `createRequire().resolve`.
- A problem in the shard list (a shard naming a missing suite, a suite whose
  server is gone, a shard with no suite, a suite that names a shard of its
  own which does not list it, a suite in no shard) makes What changed plan
  everything, run the suites in no shard as one more shard, and print each
  problem with the entry to change.
- A surface suite runs in the shard `surfaces` unless it names a shard of its
  own (`shard` in `e2e/suites/<package>.ts`), for a suite too long to share
  that shard's 15 minutes. `@surfaces` then leaves it out; `add-money` is one.
- Linux jobs install browsers with the local action
  `.github/actions/playwright-browsers`. It runs
  `scripts/ci/install-playwright-browsers.sh`: `playwright install --with-deps`,
  tried a second time only when the first try fails, after
  `dpkg --configure -a` and `apt-get clean`. A try is never stopped part way,
  so no apt process is left holding the package lock. The system packages apt
  downloads (139 MB for WebKit, 22 MB for Chromium alone) are kept in the
  Actions cache, saved only from the daily run and keyed on the runner image, the
  Playwright version and the browsers. Before an install, the script refreshes
  the signed package index and copies into apt's archive folder only the cached
  files whose SHA256 matches it, because apt would reuse a file there on its
  size alone. The step is limited to 28 minutes, and a job that installs
  browsers has 28 more minutes than its checks need (a shard 43 in place of
  15). The step passes only when a try passes, and Production build checks run
  their browser steps only after it passed.

## Run the same steps locally

`bun scripts/ci/local.ts` reads the steps from `ci.yml` and runs the jobs that
the checkout's changes (commits and uncommitted files, against the merge base
with `origin/overhaul/v3`) turn on, then prints a table of every step. It makes
each production build once and runs every check that reads that build after
it. `--all` runs everything; `--jobs` (ids, or `app`), `--shards` and
`--light` (lint, typecheck, unit tests, audit: no build, no browser) choose;
`--list` prints the steps without running them. Steps run with `CI=1`, so
each Playwright config uses its CI worker count (one or two), and
`--workers` caps the unit-test workers (default 1). It leaves out runner setup:
actions, "Install ..." steps, `bun install` and failure-only steps; no CI step
reads a secret. The script's header lists what the machine needs for the
result to mean what CI's does. On a machine shared by several people or
agents, run one heavy selection at a time; `--light` builds nothing and starts
no browser, so it can run beside other light work.

## Failure output

A failed Playwright job writes each failed test's name, location and error into
its job summary (`scripts/ci/failure-summary.ts`) and uploads `test-results/`
(traces of retried tests, page snapshots) as an artifact for three days.

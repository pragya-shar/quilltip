# GitHub Actions maintenance

- Pin every external `uses:` reference to a full 40-character commit SHA with a
  release-version comment. Verify the release, upstream changes, commit, and
  inputs in the action's own repository when updating a pin.
- Update pins manually. Keep workflow permissions empty by default and grant
  minimum job-level access. Checkout jobs use `contents: read` and
  `persist-credentials: false`.
- One job in any workflow holds a write permission: `alert` in
  [production-check.yml](../.github/workflows/production-check.yml), with
  `issues: write` and nothing else. It opens, comments on and closes the issue
  that tells both collaborators when the production check does not pass on
  `main` ([deployment](DEPLOYMENT.md#hourly-production-check)). To keep that
  token away from code it does not need to run, the job checks out nothing,
  runs no action and no repository code, uses only the runner's `gh`, and
  passes every value to its script through `env:`, with no `${{ }}`
  expression in a `run:` script. A dispatch from another branch reaches it only as a drill.
  `scripts/production-check/workflow.test.ts` fails when another job or
  workflow gains a write grant, when `alert` gains a step that checks out or
  runs code, or when a run script in that workflow holds an expression. A new
  write grant needs its reason recorded here and that test changed with it.
- [.github/CODEOWNERS](../.github/CODEOWNERS) defines review ownership for workflows,
  security policy, dependency files, and patches. GitHub uses the base branch's
  file; code-owner review requests alone do not enforce approval.
- Branch protection is managed separately in GitHub settings. Before changing or
  relying on it, inspect the current settings; retain required checks and prevent
  force pushes/deletion on `main`. Require code-owner approval only when the owner
  requests that settings change, with enough eligible reviewers to avoid deadlock.
- Actions caches: `oven-sh/setup-bun` caches the Bun binary (its default), and
  `.github/actions/playwright-browsers` caches the `.deb` files of the
  browsers' system packages.
  - Who writes: that action saves only from push runs, so only code that runs
    in a push job on `main` or an overhaul branch writes what later runs
    restore. A cache saved by a pull request run would be visible only to that
    pull request; this action saves none.
  - What verifies a file: apt itself does not. A `.deb` already in apt's
    archive folder is used when its size matches the package index, without a
    hash check. So `scripts/ci/install-playwright-browsers.sh` refreshes the
    signed index and refuses a cached file whose package, version or
    architecture field is not in Debian's form. It copies each other file as
    root into a root-only staging folder and moves it into apt's folder only
    when the copy's SHA256 equals the index's SHA256 for that exact package,
    version and architecture. apt downloads every other package.
  - What the hash check does not cover: it protects only what apt installs.
    Restoring a cache entry is a `tar` extraction that keeps absolute paths
    (`-P` in `@actions/cache`'s `tar.ts`), so an entry saved by a push job could
    overwrite any file the runner user can write before the install runs. A
    cache entry is therefore as trusted as the push job that saved it.
- The sign-in jobs (`e2e-auth`, `e2e-auth-webkit` in `ci.yml`) upload a
  failed test's trace, and the local backend's log of the run. Their scrub step removes the run's password, its
  signing key and JWT-shaped values, not every credential a trace can hold.
  So the upload is safe only while these jobs read no repository secret, use
  no environment, and use a backend that exists only inside the job (the
  local anonymous backend of `scripts/auth-e2e/run.ts`).
  `scripts/ci/auth-jobs.test.ts` reads one file, `.github/workflows/ci.yml`,
  as raw text, without a YAML parser. One YAML value has many spellings, so
  the test first holds `ci.yml` to a subset of YAML that a line reader
  reads the same way a YAML parser does. It fails on anything outside this
  subset (today's `ci.yml`, `pr-hygiene.yml`, `production-check.yml` and
  the Playwright action file are inside it):
  - Keys are plain: `[A-Za-z0-9_-]+` and then `:`, with no space before the
    colon. No quoted key, no `?` key and no merge key (`<<`).
  - No tag, anchor or alias. A `!`, `&` or `*name` may not start a node: at
    a line's start after the indent and any `- `, `? ` or `: `, after `:`
    (with or without a space), or after `[`, `{` or `,`. `!!` and `!<` are
    refused anywhere.
  - The top level is a block mapping. At column 0 there are only plain
    keys, comments and blank lines, so no document marker (`---`, `...`)
    and no flow document. There is exactly one `jobs:` line, with nothing
    after the colon, and it is the last top-level key: nothing but
    comments at column 0 after it.
  - Under `jobs:`, each job name appears once, and each job's body starts
    with a plain key at indent 4 (not a flow mapping).
  - A quoted string ends on the line where it starts; a longer text is a
    block scalar (`|` or `>`).
  - White space is space and tab only, and lines end in LF only (no CR,
    NEL, LS, PS, BOM or NBSP).
  - No double-quoted escape that can spell a letter (`\x`, `\u`, `\U`,
    `\N`), no `$` joined to the next line by a backslash, and no
    `pull_request_target` or `workflow_run` trigger.

  The test reads the whole file as text, run scripts, expressions and
  comments included. A block value that starts with an expression
  (`key: ${{ ... }}`) is a plain scalar, so the key rules skip the rest of
  its line. Text that trips a rule, and what to write instead:

  | Trips a rule                                                                                                | Write instead                                          |
  | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
  | `printf '\x1b'`                                                                                             | `printf '\033'`                                        |
  | a run line that starts with `!` or `[ !`, or `{ ! cmd; }`                                                   | `if grep -q x f; then exit 1; fi`, or `test ! -f x`    |
  | `if: !cancelled()` (YAML reads it as a tag)                                                                 | `if: ${{ !cancelled() }}`, or `if: "!cancelled()"`     |
  | `, !`, `,!`, `: &` or `:&` anywhere, also inside an expression (`format('{0}', !x)`) or an echo (`"a, !b"`) | reword: `format('{0}', x == false)`, `echo "a, not b"` |
  | `echo "a": b` or another quote just before a colon                                                          | move the colon inside the quotes                       |
  | `cmd :` (a space and a colon at a line end)                                                                 | drop the space, or use `true` for the no-op            |
  | a comment or a string that names a refused trigger                                                          | spell it another way                                   |

  The test also fails when it cannot read the jobs: no `jobs:` line, or a
  line at a job key's indent that is not a plain key with its body below
  (a flow-valued job, say). It reads job keys only below `jobs:`, so a key
  of the same name above it (in a string or a top-level `env`) hides
  nothing.

  On that canonical text, it fails if:
  - `ci.yml` reads a secret in any job, comment, quoted string or anchor, or
    at the workflow level, in any case: a `secrets` expression, or a
    `secrets` key that is plain, quoted or in a flow mapping. A job that
    needs a secret goes in another workflow file. To give the sign-in jobs a
    secret or a cloud backend, remove the trace upload first, or prove that
    the scrub covers what the secret exposes.
  - a job that makes or uploads the sign-in trace is not one of the two
    guarded jobs. Such a job is found by the trace's file names and commands
    in its lines, under a key that is plain or quoted, with or without a
    comment.
  - either guarded job is missing, gains an `environment`, names a host that
    is not local, or sets the backend itself.

  The guard catches an accidental change. It is not a defence against a
  deliberate one; review and branch protection cover that.

  Known limit: the host and backend checks drop the text after ` #` on a
  line, also inside quotes, so `R: "echo ' #'; curl https://example.com"`
  hides that host from them. A shell can also build a URL at run time, so
  a text check of hosts cannot be complete.

  Next: a parser-agreement check. The guard is to parse `ci.yml` with
  Bun's built-in YAML parser as well, refuse the file unless the line
  reader and the parser agree on the job names and on each guarded job's
  `environment`, `secrets`, env names, `uses` and `with`, and run the same
  rules on the parsed object. The subset above stays the first wall.

  The test does not check these conditions; check them when you review a
  change to the workflows or to `scripts/auth-e2e/run.ts`:
  - `github.token` and the jobs' `permissions`. The token reaches a step only
    when a step maps it, and it ends with the job; keep these jobs at
    `contents: read`.
  - The runners. These jobs run on GitHub-hosted runners, which are discarded
    after the job; a self-hosted runner can keep files, and so a trace,
    between jobs.
  - Other workflow files, a reusable workflow that `ci.yml` calls, and an
    action that a `uses:` step runs. The test reads none of them.
  - `scripts/auth-e2e/run.ts`. The test finds two strings in it (the
    anonymous deployment and the local-address check). These are string
    checks: they do not prove that the code runs, or that the job's
    environment cannot override the backend it sets.

- Validate changed workflows with `actionlint .github/workflows/*.yml` and run
  `bun run check`. Inspect trigger, permission, fork/secret exposure, and required
  job aggregation changes in the diff.

The workflow YAML and CODEOWNERS are authoritative for current pins and owners;
GitHub settings are authoritative for live protection. See
[GitHub's CODEOWNERS documentation](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/about-code-owners).

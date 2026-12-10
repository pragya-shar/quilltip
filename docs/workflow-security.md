# GitHub Actions maintenance

- Pin every external `uses:` reference to a full 40-character commit SHA with a
  release-version comment. Verify the release, upstream changes, commit, and
  inputs in the action's own repository when updating a pin.
- Update pins manually. Keep workflow permissions empty by default and grant
  minimum job-level access. Checkout jobs use `contents: read` and
  `persist-credentials: false`.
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
  failed test's trace. Their scrub step removes the run's password, its
  signing key and JWT-shaped values, not every credential a trace can hold.
  So the upload is safe only while these jobs read no repository secret, use
  no environment, and use a backend that exists only inside the job (the
  local anonymous backend of `scripts/auth-e2e/run.ts`).
  `scripts/ci/auth-jobs.test.ts` reads one file, `.github/workflows/ci.yml`,
  as raw text, without a YAML parser. One YAML value has many spellings, so
  the test first refuses the forms that would let the text differ from what
  YAML reads. It fails if `ci.yml` uses any of these (it uses none today):
  - a double-quoted escape that can spell a letter: `\x`, `\u`, `\U` or
    `\N`;
  - a `$` joined to the next line by a backslash;
  - a tag or an anchor in any spelling: a value that starts with `!` or
    `&` (at a line's start after the indent and any `- `, `? ` or `: `,
    after `: `, or after `[`, `{` or `,`), and `!!` or `!<` anywhere; an
    alias (`*name`), a merge key (`<<`) or an explicit key (`?`);
  - a second document (`---` or `...` after the first line), or a line
    break other than LF (CR, NEL, LS or PS);
  - a line at column 0 after the plain `jobs:` line that is not a comment:
    `jobs:` is the last top-level key, so such a line is a second `jobs:`
    key, a key after it, or a line of a string that YAML parsers read
    differently;
  - a `pull_request_target` or `workflow_run` trigger.

  These refusals read the whole file as text, run scripts and comments
  included: a step that runs `printf '\x1b'`, a run line that starts with
  `!` or `[ !`, or a comment that names a refused trigger, fails the test.
  An expression such as `${{ !cancelled() }}` does not. An edit that needs such text must spell
  it another way. Nothing in today's `ci.yml` trips them. The test also
  fails when it cannot read the jobs: no plain `jobs:` line, or a line at a
  job key's indent that is not a plain or quoted key with its body below
  (a flow-valued job, say). It reads job keys only below `jobs:`, so a
  key of the same name above it (in a string or a top-level `env`) hides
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

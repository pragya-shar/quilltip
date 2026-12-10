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
  So the upload is safe only while both jobs read no repository secret, use
  no environment, and use a backend that exists only inside the job (the
  local anonymous backend of `scripts/auth-e2e/run.ts`).
  `scripts/ci/auth-jobs.test.ts` fails if either job reads `secrets`, gains
  an `environment`, or names a host that is not local. To give these jobs a
  secret or a cloud backend, remove the trace upload first.
- Validate changed workflows with `actionlint .github/workflows/*.yml` and run
  `bun run check`. Inspect trigger, permission, fork/secret exposure, and required
  job aggregation changes in the diff.

The workflow YAML and CODEOWNERS are authoritative for current pins and owners;
GitHub settings are authoritative for live protection. See
[GitHub's CODEOWNERS documentation](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/about-code-owners).

#!/usr/bin/env bash
# Installs Playwright browsers and their system packages on a Linux runner:
#   scripts/ci/install-playwright-browsers.sh chromium webkit
#
# Two phases, as `playwright install --with-deps` does in one:
# 1. `playwright install-deps`: `apt-get update`, then `apt-get install` of
#    the system packages from the runner image's Ubuntu mirrors. A mirror
#    that stalls or crawls, or an update that does not reach the Ubuntu
#    archive, fails this phase for reasons outside this repository. Each try
#    refreshes the package index, and packages that a stopped try already
#    downloaded stay in apt's cache, so a slow mirror still makes progress.
# 2. `playwright install`: the browser builds from Playwright's download
#    host.
#
# Each phase has at most PLAYWRIGHT_INSTALL_TRIES tries (default 3), each
# stopped after PLAYWRIGHT_DEPS_TRY_SECONDS (default 120) or
# PLAYWRIGHT_BROWSERS_TRY_SECONDS (default 90), with a pause of
# PLAYWRIGHT_INSTALL_PAUSE_SECONDS (default 10) between tries. With the
# defaults the script ends within 3 * 120 + 3 * 90 + 4 * 10 = 670 s plus
# 15 s per stopped try to end it. The script exits 0 only when both phases
# pass. After a phase's last failed try it exits with that try's exit code;
# each try's own error output stays in the log above its summary line.
set -uo pipefail

if [ "$#" -eq 0 ]; then
  echo "Usage: $0 <browser>..." >&2
  exit 2
fi

tries="${PLAYWRIGHT_INSTALL_TRIES:-3}"
deps_limit="${PLAYWRIGHT_DEPS_TRY_SECONDS:-120}"
browsers_limit="${PLAYWRIGHT_BROWSERS_TRY_SECONDS:-90}"
pause="${PLAYWRIGHT_INSTALL_PAUSE_SECONDS:-10}"
for value in "$tries" "$deps_limit" "$browsers_limit" "$pause"; do
  case "$value" in
    '' | *[!0-9]*)
      echo "Tries, seconds and pause must be whole numbers." >&2
      exit 2
      ;;
  esac
done
if [ "$tries" -lt 1 ] || [ "$tries" -gt 3 ]; then
  echo "PLAYWRIGHT_INSTALL_TRIES must be 1, 2 or 3." >&2
  exit 2
fi

# phase <name> <seconds per try> <playwright command>...
phase() {
  local name="$1" limit="$2"
  shift 2
  local try code=1 reason
  for try in $(seq 1 "$tries"); do
    echo "Playwright ${name}, try ${try} of ${tries} (limit ${limit} s): bunx playwright $*"
    timeout --kill-after=15 "$limit" bunx playwright "$@"
    code=$?
    if [ "$code" -eq 0 ]; then
      echo "Playwright ${name} succeeded on try ${try} of ${tries}."
      return 0
    fi
    if [ "$code" -eq 124 ] || [ "$code" -eq 137 ]; then
      reason="stopped after ${limit} s"
    else
      reason="exit code ${code}"
    fi
    if [ "$try" -lt "$tries" ]; then
      echo "::warning::Playwright ${name} try ${try} of ${tries} failed (${reason}). Trying again in ${pause} s."
      sleep "$pause"
    else
      echo "::error::Playwright ${name} failed on all ${tries} tries (last: ${reason})."
    fi
  done
  return "$code"
}

phase "system packages" "$deps_limit" install-deps "$@" || exit
phase "browsers" "$browsers_limit" install "$@" || exit

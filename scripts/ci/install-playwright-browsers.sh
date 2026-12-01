#!/usr/bin/env bash
# Installs Playwright browsers and their system packages on a Linux runner:
#   scripts/ci/install-playwright-browsers.sh chromium webkit
#
# `playwright install --with-deps` runs `apt-get update`, `apt-get install`
# of the system packages from the runner image's Ubuntu mirrors, and the
# browser downloads. Two faults outside this repository fail it:
# - an update that does not reach the Ubuntu archive, so the install cannot
#   find packages and exits at once (100);
# - a slow mirror, which makes the install take many minutes.
#
# The script runs the install at most PLAYWRIGHT_INSTALL_TRIES times
# (default 2, at most 2), the second time only after the first exited with
# a failure, after a pause of PLAYWRIGHT_INSTALL_PAUSE_SECONDS (default 15).
# A try is never stopped part way: a stopped apt-get, run through sudo,
# outlives the stop and holds the dpkg lock, so the next try cannot install.
# A slow mirror still makes progress, and the workflow step's
# `timeout-minutes` bounds the whole install. Before the second try,
# `dpkg --configure -a` finishes anything the first try left half done; its
# result does not decide the step, the second try does.
#
# The script exits 0 only when a try exits 0. Otherwise it exits with the
# last try's exit code; each try's own error output stays in the log above
# its summary line.
set -uo pipefail

if [ "$#" -eq 0 ]; then
  echo "Usage: $0 <browser>..." >&2
  exit 2
fi

tries="${PLAYWRIGHT_INSTALL_TRIES:-2}"
pause="${PLAYWRIGHT_INSTALL_PAUSE_SECONDS:-15}"
for value in "$tries" "$pause"; do
  case "$value" in
    '' | *[!0-9]*)
      echo "Tries and pause must be whole numbers." >&2
      exit 2
      ;;
  esac
done
if [ "$tries" -lt 1 ] || [ "$tries" -gt 2 ]; then
  echo "PLAYWRIGHT_INSTALL_TRIES must be 1 or 2." >&2
  exit 2
fi

code=1
for try in $(seq 1 "$tries"); do
  if [ "$try" -gt 1 ]; then
    echo "Finishing interrupted package installs before try ${try}: sudo dpkg --configure -a"
    if ! sudo dpkg --configure -a; then
      echo "::warning::dpkg --configure -a failed; trying the install anyway."
    fi
  fi
  echo "Playwright install, try ${try} of ${tries}: bunx playwright install --with-deps $*"
  bunx playwright install --with-deps "$@"
  code=$?
  if [ "$code" -eq 0 ]; then
    echo "Playwright install succeeded on try ${try} of ${tries}."
    exit 0
  fi
  if [ "$try" -lt "$tries" ]; then
    echo "::warning::Playwright install try ${try} of ${tries} failed (exit code ${code}). Trying again in ${pause} s."
    sleep "$pause"
  else
    echo "::error::Playwright install failed on all ${tries} tries (last: exit code ${code})."
  fi
done
exit "$code"

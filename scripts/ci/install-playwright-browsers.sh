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
# With PLAYWRIGHT_APT_ARCHIVES set to a folder (the Actions cache restores
# it), the script refreshes the package index and copies into apt's archive
# folder only the cached .deb files whose SHA256 equals the signed index's
# SHA256 for that package, version and architecture; apt then installs them
# without downloading them. apt itself would reuse a file there on a size
# match alone. After a passing install, the folder is refilled with the
# .deb files of the package versions now installed, for the cache to save.
# Neither step decides the result.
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

apt_archives="${PLAYWRIGHT_APT_CACHE:-/var/cache/apt/archives}"
kept="${PLAYWRIGHT_APT_ARCHIVES:-}"

# field <file.deb> <name>: one control field of a .deb, or nothing.
field() { dpkg-deb -f "$1" "$2" 2>/dev/null; }

# indexed <package> <version> <architecture>: the SHA256 that the signed
# package index gives for exactly that package, version and architecture.
indexed() {
  apt-cache show "$1=$2" 2>/dev/null | awk -v arch="$3" '
    function take() { if (!found && a == arch && h != "") { print h; found = 1 } }
    /^Architecture: / { a = $2 }
    /^SHA256: / { h = $2 }
    /^$/ { take(); a = h = "" }
    END { take() }'
}

# quoted <text>: apt's QuoteString(text, "_:") for a package name or version
# (apt-pkg/contrib/strutl.cc): "%", "_" and ":" as %25, %5f and %3a.
quoted() {
  local q="${1//%/%25}"
  q="${q//_/%5f}"
  printf '%s' "${q//:/%3a}"
}

# archive_name <file> <package> <version> <architecture>: the name apt looks
# for in its archive folder: <package>_<version>_<arch or arch variant>.deb,
# each part quoted (pkgAcqArchive in apt-pkg/acquire-item.cc). The arch
# variant (amd64v3 on these runners) comes from the index, so the cached
# file's own name, which apt gave it, is kept when it has that form.
archive_name() {
  local base="${1##*/}" stem
  stem="$(quoted "$2")_$(quoted "$3")_"
  if [[ "$base" == "$stem"* ]] && [[ "${base#"$stem"}" =~ ^[A-Za-z0-9%]+\.deb$ ]]; then
    printf '%s' "$base"
  else
    printf '%s' "${stem}$(quoted "$4").deb"
  fi
}

# restore_archives: apt uses a .deb already in its archive folder when only
# its size matches the index, without a hash check. So each cached file is
# copied in as root under apt's name for it, and the copy stays only when its
# SHA256 equals the SHA256 that the signed index (just refreshed) gives for
# that package, version and architecture. Every other copy is removed.
restore_archives() {
  [ -n "$kept" ] || return 0
  local files=() f
  while IFS= read -r -d '' f; do
    files+=("$f")
  done < <(find "$kept" -maxdepth 1 -type f -name '*.deb' -print0 2>/dev/null)
  if [ "${#files[@]}" -eq 0 ]; then
    echo "No cached system packages in ${kept}; apt downloads them."
    return 0
  fi
  if ! sudo apt-get update -qq; then
    echo "::warning::apt-get update failed; no cached system package is used."
    return 0
  fi
  local used=0 dropped=0 pkg ver arch want copy sum
  for f in "${files[@]}"; do
    pkg=$(field "$f" Package)
    ver=$(field "$f" Version)
    arch=$(field "$f" Architecture)
    want=""
    if [ -n "$pkg" ] && [ -n "$ver" ] && [ -n "$arch" ]; then
      want=$(indexed "$pkg" "$ver" "$arch")
    fi
    if [ -z "$want" ]; then
      dropped=$((dropped + 1))
      continue
    fi
    # The bytes hashed are the bytes apt will install: the root-owned copy.
    copy="${apt_archives}/$(archive_name "$f" "$pkg" "$ver" "$arch")"
    sum=""
    if sudo cp -- "$f" "$copy"; then
      sum=$(sudo sha256sum -- "$copy" | awk '{ print $1 }')
    fi
    if [ -n "$sum" ] && [ "$sum" = "$want" ]; then
      used=$((used + 1))
    else
      sudo rm -f -- "$copy"
      dropped=$((dropped + 1))
    fi
  done
  echo "Using ${used} cached system packages whose SHA256 matches the signed package index; dropped ${dropped}."
}

# keep_archives: after a passing install, the cache folder holds only the
# .deb files of the package versions now installed.
keep_archives() {
  [ -n "$kept" ] || return 0
  if ! mkdir -p "$kept" || ! find "$kept" -maxdepth 1 -type f -name '*.deb' -delete; then
    echo "::warning::Could not prepare ${kept} for the cache."
    return 0
  fi
  local f pkg ver arch installed count=0
  while IFS= read -r -d '' f; do
    pkg=$(field "$f" Package)
    ver=$(field "$f" Version)
    arch=$(field "$f" Architecture)
    [ -n "$pkg" ] && [ -n "$ver" ] || continue
    installed=$(dpkg-query -W -f '${Version}' "${pkg}:${arch}" 2>/dev/null ||
      dpkg-query -W -f '${Version}' "$pkg" 2>/dev/null)
    if [ "$installed" = "$ver" ] && cp -- "$f" "$kept"/; then
      count=$((count + 1))
    fi
  done < <(find "$apt_archives" -maxdepth 1 -type f -name '*.deb' -print0 2>/dev/null)
  echo "Kept ${count} installed system packages in ${kept} for the cache."
}

restore_archives

code=1
for try in $(seq 1 "$tries"); do
  if [ "$try" -gt 1 ]; then
    echo "Finishing interrupted package installs before try ${try}: sudo dpkg --configure -a"
    if ! sudo dpkg --configure -a; then
      echo "::warning::dpkg --configure -a failed; trying the install anyway."
    fi
    # Try 2 downloads every package again, in case a file in apt's archive
    # folder was the fault.
    if ! sudo apt-get clean; then
      echo "::warning::apt-get clean failed; trying the install anyway."
    fi
  fi
  echo "Playwright install, try ${try} of ${tries}: bunx playwright install --with-deps $*"
  bunx playwright install --with-deps "$@"
  code=$?
  if [ "$code" -eq 0 ]; then
    echo "Playwright install succeeded on try ${try} of ${tries}."
    keep_archives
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

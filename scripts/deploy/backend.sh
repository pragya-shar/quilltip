#!/bin/bash
# The backend release push: pushes this checkout's Convex functions and
# schema to the deployment CONVEX_DEPLOYMENT names, and prints only the
# filtered summary (scripts/deploy/filtered.sh).
#
#   CONVEX_DEPLOYMENT=dev:tacit-salmon-216 QUILLTIP_NETWORK_GUARD_OPT_IN=testnet \
#     QUILLTIP_SITE_BACKEND_DEPLOY=tacit-salmon-216 \
#     bun run deploy:backend <summary-file> [--check]
#
# --check runs every check and the network guard, then stops: nothing is
# pushed. Without it the same checks run, then the push.
#
# Checks: the checkout has no changes to tracked files and no untracked file
# under convex/, and HEAD is on origin/main (fetched first): a release pushes
# a commit that main already holds. The network guard (scripts/convex-dev.ts)
# then refuses an unnamed or wrong target. The site's backend needs
# QUILLTIP_SITE_BACKEND_DEPLOY naming it; the earlier site's backend,
# upbeat-mockingbird-579, is refused for every push.
set -u
cd "$(dirname "$0")/../.." || exit 2
if [[ $# -lt 1 || $# -gt 2 || -z $1 || $1 == -* || -d $1 ]] || [[ $# -eq 2 && $2 != --check ]]; then
  echo 'Usage: bun run deploy:backend <summary-file> [--check]' >&2
  exit 2
fi
summary=$1
check=${2:-}

if [[ -n $(git status --porcelain --untracked-files=no) ]]; then
  echo 'deploy:backend: the checkout has uncommitted changes. Push a committed release only.' >&2
  exit 3
fi
if [[ -n $(git status --porcelain --untracked-files=all -- convex) ]]; then
  echo 'deploy:backend: convex/ has untracked files, which a push would include.' >&2
  exit 3
fi
if ! git fetch -q origin main; then
  echo 'deploy:backend: cannot fetch origin/main.' >&2
  exit 3
fi
head=$(git rev-parse HEAD) || exit 3
if ! git merge-base --is-ancestor "$head" origin/main; then
  echo "deploy:backend: HEAD $head is not on origin/main. Release a commit main holds." >&2
  exit 3
fi
echo "deploy:backend: HEAD $head is on origin/main."

# The guard alone first: its refusals are readable, and a refused run
# pushes nothing.
bun --no-env-file scripts/convex-dev.ts --guard-only --once || exit 4
[[ $check == --check ]] && exit 0

exec scripts/deploy/filtered.sh "$summary" -- \
  bun --no-env-file scripts/convex-dev.ts --once --typecheck disable --tail-logs disable

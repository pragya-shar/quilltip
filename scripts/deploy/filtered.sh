#!/bin/bash
# Runs a Convex push (or any command) and keeps only a summary of fixed
# labels and counts. The command's own output is never printed and never
# written to disk: it goes through a pipe into awk and is dropped. There is
# no option to keep it.
#
# Usage: scripts/deploy/filtered.sh <summary-file> -- <command...>
#   Run from the root of the checkout that is deployed. Table and field
#   names come from that checkout's schema files; a name in the output is
#   printed only when it is exactly one of them (or of the schema files at
#   DF_SCHEMA_REF, default origin/main), otherwise it counts as "other". No
#   other text from the output reaches the summary.
#
# Summary lines (every label is written by this script):
#   Convex functions ready: yes|no
#   Deploy finished: yes|no     ("Deployed Convex functions to" at the start
#                                of a line, after an optional check mark:
#                                the line `convex deploy` prints only on
#                                success)
#   Deployed to expected URL: yes|no   (only when DF_DEPLOY_URL is set: yes
#                                when every success line names exactly
#                                that URL)
#   CLI asked a question: yes|no ("Cannot prompt for input in
#                                non-interactive terminals")
#   Schema validation failed: yes|no
#   Error lines: <n>
#   Schema additions: <n>
#   Schema removals: <n>
#   Index changes on <table>: +<n> -<n>          (schema tables only)
#   Schema mismatch on <table> / <field>: <n>    (schema names, else other)
#   Lines withheld: <n>
#   Withheld blank|address|hex|encoded|url|progress|other: <n>  (one class
#                     per line, first match in this order; only the count
#                     is kept)
#   Withheld other above DF_OTHER_MAX: yes|no            (only when it is set)
#   Command exit: <n>
#   Filter exit: <n>
#
# An address, hex or encoded line (above 0) always makes the tool exit 7
# after the summary: a row or a key-like value reached the output.
#   address: G or C and 55 base32 characters (an account or contract), S and
#            55 (a secret seed's shape), M and 68 (a muxed address).
#   hex:     a run of 32 or more hex characters.
#   encoded: a run of 40 or more of A-Z a-z 0-9 + / - _ with a digit, an
#            upper-case and a lower-case letter (base64, base64url and the
#            like); a run that holds /, - or _ counts when one piece free
#            of all three has 24 or more characters, or when the whole run
#            has at least 4 digits and 7 upper-case letters, so paths,
#            names, UUIDs and URL paths do not stop a push.
# A NUL byte in the output becomes a line break before classing. A line that
# matches a marker above (ready, schema, [+], [-], mismatch, error) keeps its
# count there and is also checked for an address, a hex run or an encoded
# run, counted under that class (not in "Lines withheld").
#
# DF_OTHER_MAX=<n>: when "other" exceeds n, the tool exits 6 after the
# summary. The command has already run by then (a push is not undone).
#
# DF_DEPLOY_URL=https://<host>: the deployment URL the success line must
# name. Only yes or no reaches the summary, never the URL that was printed.
set -u
if [[ $# -lt 3 || $2 != -- || -z $1 || -d $1 ]]; then
  echo 'Usage: scripts/deploy/filtered.sh <summary-file> -- <command...>' >&2
  exit 2
fi
log=$1
shift 2
if [[ -n ${DF_OTHER_MAX:-} && ! ${DF_OTHER_MAX} =~ ^[0-9]{1,6}$ ]]; then
  echo 'filtered.sh: DF_OTHER_MAX must be a whole number.' >&2
  exit 2
fi
if [[ -n ${DF_DEPLOY_URL:-} && ! ${DF_DEPLOY_URL} =~ ^https://[A-Za-z0-9.-]+$ ]]; then
  echo 'filtered.sh: DF_DEPLOY_URL must be https:// and a host name.' >&2
  exit 2
fi
umask 077

files=()
for f in convex/schema.ts convex/schema/*.ts convex/lib/chain/schema.ts; do
  [[ -f $f ]] && files+=("$f")
done
if [[ ${#files[@]} -eq 0 || ! -f convex/schema.ts ]]; then
  echo 'filtered.sh: no convex/schema.ts here; run it from the checkout root.' >&2
  exit 2
fi
# Identifiers only: "name: defineTable(" gives tables, "name: v." gives fields.
# Convex Auth's tables come from the library, so their names are listed here.
names=$(mktemp 2>/dev/null) || { echo 'filtered.sh: cannot make a temporary file.' >&2; exit 1; }
summary=$(mktemp "${log}.XXXXXX" 2>/dev/null) || {
  rm -f "$names"
  echo 'filtered.sh: cannot write the summary file.' >&2
  exit 1
}
trap 'rm -f "$summary" "$names"' EXIT
# A rollback deploys an older schema over data a newer head wrote, so the
# names of origin/main's schema files count too (read from git).
schema_text() {
  cat "${files[@]}"
  local ref=${DF_SCHEMA_REF:-origin/main} f
  git rev-parse -q --verify "$ref^{commit}" > /dev/null 2>&1 || return 0
  for f in $(git ls-tree -r --name-only "$ref" -- convex/schema.ts convex/schema convex/lib/chain/schema.ts 2>/dev/null); do
    git show "$ref:$f" 2>/dev/null
  done
}
{
  schema_text | LC_ALL=C grep -oE '^[[:space:]]*[A-Za-z_][A-Za-z0-9_]{0,63}: defineTable\(' |
    LC_ALL=C sed -E 's/^[[:space:]]*([A-Za-z0-9_]+):.*/T \1/'
  printf 'T %s\n' authAccounts authSessions authRefreshTokens authVerificationCodes \
    authVerifiers authRateLimits users
  schema_text | LC_ALL=C grep -oE '^[[:space:]]*[A-Za-z_][A-Za-z0-9_]{0,63}: v\.' |
    LC_ALL=C sed -E 's/^[[:space:]]*([A-Za-z0-9_]+):.*/F \1/'
  printf 'F %s\n' userId provider providerAccountId secret emailVerified phoneVerified \
    email name image phone isAnonymous emailVerificationTime phoneVerificationTime
} | LC_ALL=C sort -u > "$names"

# A NUL byte would end an awk record and hide the rest of its line, so each
# NUL becomes a line break first and the rest is classed on its own.
"$@" < /dev/null 2>&1 | LC_ALL=C tr '\000' '\n' | LC_ALL=C awk -v namesfile="$names" -v othermax="${DF_OTHER_MAX:-}" -v deployurl="${DF_DEPLOY_URL:-}" '
  BEGIN {
    while ((getline line < namesfile) > 0) {
      split(line, p, " ")
      if (p[1] == "T") table[p[2]] = 1
      else if (p[1] == "F") field[p[2]] = 1
    }
    close(namesfile)
    ready = 0; deployed = 0; tourl = 0; elsewhere = 0; prompted = 0; schema = 0; errors = 0; added = 0; removed = 0; withheld = 0
    split("blank address hex encoded url progress other", wclass, " ")
    for (i = 1; i <= 7; i++) wc[wclass[i]] = 0
  }
  # A Stellar account or contract address: G or C and 55 base32 characters;
  # also S and 55 (a secret seed) and M and 68 (a muxed address).
  # The shape of a secret seed (S) and a muxed address (M), same boundary.
  function isaddr(s) { return s ~ /(^|[^A-Z2-7])S[A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7]/ || s ~ /(^|[^A-Z2-7])M[A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7]/ || s ~ /(^|[^A-Z2-7])[GC][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7][A-Z2-7]/ }
  # An encoded value: a run of 40 or more characters of A-Z a-z 0-9 + /
  # (any = padding is a separator here, so it does not count) that holds a
  # digit, an upper-case and a lower-case letter. split() keeps it linear on
  # long lines.
  # The alphabet includes - and _ (URL-safe base64). A run that holds /, -
  # or _ counts when one piece free of all three has 24 or more characters,
  # or when the whole run has at least 4 digits and 7 upper-case letters:
  # paths, kebab-case and snake_case names, URL paths and UUIDs have short
  # pieces and few digits or capitals.
  function isencoded(s,    n, i, j, k, part, parts, pieces, tmp, d, u) {
    n = split(s, parts, /[^A-Za-z0-9+\/_-]+/)
    for (i = 1; i <= n; i++) {
      part = parts[i]
      if (length(part) < 40 || part !~ /[0-9]/ || part !~ /[A-Z]/ || part !~ /[a-z]/) continue
      if (part !~ /[\/_-]/) return 1
      tmp = part; d = gsub(/[0-9]/, "", tmp)
      tmp = part; u = gsub(/[A-Z]/, "", tmp)
      if (d >= 4 && u >= 7) return 1
      k = split(part, pieces, /[\/_-]/)
      for (j = 1; j <= k; j++) if (length(pieces[j]) >= 24) return 1
    }
    return 0
  }
  # A run of 32 or more hex characters.
  function ishex(s) { return s ~ /[0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F]/ }
  # The first identifier after a marker, if it is a known name of kind k.
  function known(s, marker, set,    i, rest, id) {
    i = index(s, marker)
    if (i == 0) return "other"
    rest = substr(s, i + length(marker))
    if (match(rest, /^[A-Za-z_][A-Za-z0-9_]*/) == 0) return "other"
    id = substr(rest, 1, RLENGTH)
    return (id in set) ? id : "other"
  }
  {
    gsub(/\033\[[0-9;]*[A-Za-z]/, "")
    seen = 0
    if ($0 ~ /Convex functions ready/ || $0 ~ /Deployed Convex functions to/) { ready = 1; seen = 1 }
    # The success line, at the start of the line (after the colour codes are
    # removed): only white space and the check mark of the CLI before it.
    if ($0 ~ /^[[:space:]]*(✔[[:space:]]+)?Deployed Convex functions to /) {
      deployed = 1
      t = substr($0, index($0, "Deployed Convex functions to ") + 29)
      sub(/[[:space:]]+$/, "", t)
      if (deployurl != "" && t == deployurl) tourl = 1
      else elsewhere = 1
    }
    if ($0 ~ /Cannot prompt for input in non-interactive terminals/) prompted = 1
    if ($0 ~ /Schema validation failed/) { schema = 1; seen = 1 }
    if ($0 ~ /^[[:space:]]*\[\+\]/) {
      added++; seen = 1
      t = $0; sub(/^[[:space:]]*\[\+\][[:space:]]*/, "", t)
      plus[known(" " t, " ", table)]++
    }
    if ($0 ~ /^[[:space:]]*\[-\]/) {
      removed++; seen = 1
      t = $0; sub(/^[[:space:]]*\[-\][[:space:]]*/, "", t)
      minus[known(" " t, " ", table)]++
    }
    if ($0 ~ /does not match the schema/) {
      schema = 1; seen = 1
      mm[known($0, "in table \"", table) " / " known($0, "field `", field)]++
    }
    if ($0 ~ /(^|[^A-Za-z])([Ee]rror|ERROR|✖)/) { errors++; seen = 1 }
    # A marker line keeps its count above and is also checked for an
    # address or a hex run: a row on an error or schema line still stops.
    if (seen) {
      if (isaddr($0)) wc["address"]++
      else if (ishex($0)) wc["hex"]++
      else if (isencoded($0)) wc["encoded"]++
    }
    if (!seen) {
      withheld++
      if ($0 ~ /^[[:space:]]*$/) wc["blank"]++
      else if (isaddr($0)) wc["address"]++
      else if (ishex($0)) wc["hex"]++
      else if (isencoded($0)) wc["encoded"]++
      else if ($0 ~ /[Hh][Tt][Tt][Pp][Ss]?:\/\//) wc["url"]++
      else if ($0 ~ /\342\240|\342\241|\342\242|\342\243|\342\234\224|\342\234\223|\342\200\246|\.\.\.|^[[:space:]]*(Preparing|Bundling|Checking|Uploading|Pushing|Waiting|Analyzing|Backfill|Building|Running|Generating|Finished|Downloading|Installing|Typecheck|Writing|Started|Done)/) wc["progress"]++
      else wc["other"]++
    }
  }
  END {
    print "Convex functions ready: " (ready ? "yes" : "no")
    print "Deploy finished: " (deployed ? "yes" : "no")
    if (deployurl != "") print "Deployed to expected URL: " ((tourl && !elsewhere) ? "yes" : "no")
    print "CLI asked a question: " (prompted ? "yes" : "no")
    print "Schema validation failed: " (schema ? "yes" : "no")
    print "Error lines: " errors
    print "Schema additions: " added
    print "Schema removals: " removed
    for (k in plus) ix[k] = 1
    for (k in minus) ix[k] = 1
    n = 0
    for (k in ix) keys[++n] = k
    for (i = 2; i <= n; i++) for (j = i; j > 1 && keys[j-1] > keys[j]; j--) { s = keys[j]; keys[j] = keys[j-1]; keys[j-1] = s }
    for (i = 1; i <= n; i++) printf "Index changes on %s: +%d -%d\n", keys[i], plus[keys[i]], minus[keys[i]]
    n = 0
    for (k in mm) mk[++n] = k
    for (i = 2; i <= n; i++) for (j = i; j > 1 && mk[j-1] > mk[j]; j--) { s = mk[j]; mk[j] = mk[j-1]; mk[j-1] = s }
    for (i = 1; i <= n; i++) printf "Schema mismatch on %s: %d\n", mk[i], mm[mk[i]]
    print "Lines withheld: " withheld
    for (i = 1; i <= 7; i++) print "Withheld " wclass[i] ": " wc[wclass[i]]
    if (othermax != "") print "Withheld other above DF_OTHER_MAX: " ((wc["other"] > othermax + 0) ? "yes" : "no")
  }
' > "$summary"
result=("${PIPESTATUS[@]}")
# The filter is tr and awk: a failure of either is a filter failure.
filter_exit=${result[2]}
[[ ${result[1]} -ne 0 ]] && filter_exit=${result[1]}
printf 'Command exit: %d\nFilter exit: %d\n' "${result[0]}" "$filter_exit" >> "$summary" || exit 1
mv -f "$summary" "$log" || exit 1
chmod 600 "$log"
cat "$log"
if [[ $filter_exit -ne 0 ]]; then
  echo 'filtered.sh: the filter failed; the summary is incomplete.' >&2
  exit 1
fi
if ! grep -qx 'Withheld address: 0' "$log" || ! grep -qx 'Withheld hex: 0' "$log" ||
  ! grep -qx 'Withheld encoded: 0' "$log"; then
  echo 'filtered.sh: an address, hex or encoded line was in the output; stop.' >&2
  exit 7
fi
if [[ -n ${DF_OTHER_MAX:-} ]] && grep -qx 'Withheld other above DF_OTHER_MAX: yes' "$log"; then
  echo 'filtered.sh: more unclassified lines than DF_OTHER_MAX; stop.' >&2
  exit 6
fi
exit "${result[0]}"

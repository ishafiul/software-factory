#!/usr/bin/env bash
# The factory gate. No model runs here.
#
# The orchestrator always runs the copy on origin's default branch, so a job
# branch cannot change its own gate, checks or guard rules:
#
#   git show origin/<default>:factory/gate.sh > "$TMPDIR/factory-gate.sh"
#   bash "$TMPDIR/factory-gate.sh" check <default> <job-id> <round-dir> <quick|full> [<since>]
#   bash "$TMPDIR/factory-gate.sh" can-automerge <default>
#
# check writes <round-dir>/checks.md, diff.patch and files.txt. The mode is
# passed to checks.sh: quick during the job loop, full once at the end. Every
# other check runs on the whole branch in both modes. With <since>, the
# commit the last review round saw, it also writes fix.patch and
# fix-files.txt: what changed since then.
# Exit codes: 0 GREEN, 1 RED, 2 BLOCKED, 3 the gate itself failed.
#
# This guards against mistakes and shortcuts, not against a determined attacker.
set -uo pipefail

fail() { echo "gate error: $*" >&2; exit 3; }

root="$(git rev-parse --show-toplevel 2>/dev/null)" || fail "not inside a git repository"
cd "$root" || fail "cannot enter $root"
work="$(mktemp -d "${TMPDIR:-/tmp}/factory-gate.XXXXXX")" || fail "cannot create a temporary folder"
trap 'rm -rf "$work"' EXIT

# Non-empty, non-comment lines of one [section] of guard.conf.
section() {
  awk -v s="[$1]" '$0 == s { on = 1; next } /^\[/ { on = 0 } on && NF && $1 !~ /^#/' "$work/guard.conf"
}

# Lines of stdin matching any pattern in file $1.
matching() {
  if [ -s "$1" ]; then grep -E -f "$1" || true; else cat >/dev/null; fi
}

# Reads a unified diff on stdin and prints "file: added line" for every added
# line matching a pattern in file $1. With $2 = hide, prints only the file.
added_matching() {
  local pats="$1" mode="${2:-show}"
  awk -v names="$work/names" -v lines="$work/lines" '
    /^\+\+\+ b\// { file = substr($0, 7); next }
    /^\+\+\+ / { next }
    /^\+/ { print file > names; print substr($0, 2) > lines }
  '
  [ -s "$pats" ] && [ -s "$work/lines" ] || { rm -f "$work/names" "$work/lines"; return 0; }
  grep -n -E -f "$pats" "$work/lines" | while IFS=: read -r n text; do
    f="$(sed -n "${n}p" "$work/names")"
    if [ "$mode" = hide ]; then echo "$f"; else echo "$f: $text"; fi
  done | sort -u
  rm -f "$work/names" "$work/lines"
}

status=GREEN
risk=LOW
report="$work/report.md"
: > "$report"

raise() { # raise RED|BLOCKED, never lower
  case "$1" in
    BLOCKED) status=BLOCKED ;;
    RED) [ "$status" = BLOCKED ] || status=RED ;;
  esac
}

add() { # add <heading> <body>
  printf '## %s\n\n```\n%s\n```\n\n' "$1" "$2" >> "$report"
}

# Runs checks.sh with no input and a time limit. Sets checks_rc.
run_checks() {
  local limit="$1" mode="$2" base="$3"
  set -m
  FACTORY_CHECK_MODE="$mode" FACTORY_CHANGED_FILES="$work/files.txt" FACTORY_BASE="$base" \
    bash "$work/checks.sh" </dev/null >"$work/checks.out" 2>&1 &
  local pid=$!
  ( sleep "$limit" && touch "$work/timed-out" && kill -TERM -- "-$pid"
    sleep 5; kill -KILL -- "-$pid" ) >/dev/null 2>&1 &
  local watch=$!
  set +m
  wait "$pid" 2>/dev/null
  checks_rc=$?
  kill -TERM -- "-$watch" 2>/dev/null
  wait "$watch" 2>/dev/null
  if [ -e "$work/timed-out" ]; then
    echo "checks.sh was stopped after $limit seconds." >> "$work/checks.out"
    checks_rc=124
  fi
}

check() {
  [ $# -eq 4 ] || [ $# -eq 5 ] || fail "usage: check <default-branch> <job-id> <round-dir> <quick|full> [<since>]"
  local default="$1" job="$2" round="$3" mode="$4" since="${5:-}"
  case "$mode" in quick|full) ;; *) fail "mode must be quick or full, not '$mode'" ;; esac
  case "$since" in ''|[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]*) ;;
    *) fail "<since> must be a commit sha" ;; esac
  case "$since" in *[!0-9a-f]*) fail "<since> must be a commit sha" ;; esac
  local base_ref="origin/$default"
  git rev-parse --verify -q "$base_ref^{commit}" >/dev/null || fail "$base_ref not found; run git fetch"
  git show "$base_ref:factory/checks.sh" > "$work/checks.sh" 2>/dev/null ||
    fail "factory/checks.sh is not on $base_ref; commit and push the factory first"
  git show "$base_ref:factory/guard.conf" > "$work/guard.conf" 2>/dev/null || : > "$work/guard.conf"
  mkdir -p "$round" || fail "cannot create $round"

  local branch sha base dirty hits limit
  branch="$(git branch --show-current)"
  sha="$(git rev-parse HEAD)" || fail "no HEAD commit"
  base="$(git merge-base "$base_ref" HEAD)" || fail "no shared history with $base_ref"

  git diff --name-only "$base" HEAD > "$round/files.txt"
  git diff --no-color --no-ext-diff "$base" HEAD > "$round/diff.patch"
  cp "$round/files.txt" "$work/files.txt"

  # The fix diff: what changed since the last review round, so reviewers who
  # already passed the job can be skipped or recheck only this.
  local since_sha=none fix_risk=none
  rm -f "$round/fix.patch" "$round/fix-files.txt"
  if [ -n "$since" ]; then
    if git merge-base --is-ancestor "$since" HEAD 2>/dev/null; then
      since_sha="$(git rev-parse "$since")"
      git diff --name-only "$since_sha" HEAD > "$round/fix-files.txt"
      git diff --no-color --no-ext-diff "$since_sha" HEAD > "$round/fix.patch"
    else
      add "No fix diff" "$since is not an ancestor of HEAD, so every reviewer must review the full diff."
    fi
  fi

  if [ "$branch" != "factory/$job" ]; then
    raise RED; add "Wrong branch" "On '$branch'; the job branch is factory/$job."
  fi
  dirty="$(git status --porcelain)"
  if [ -n "$dirty" ]; then
    raise RED; add "Uncommitted changes (commit them or delete them)" "$dirty"
  fi
  if [ ! -s "$round/files.txt" ]; then
    raise RED; add "No changes" "The branch has no changes against $default."
  fi

  # Protected paths: the job stops for a person. factory/ and .claude/ always,
  # except factory/architecture.md, which the builder updates from the design.
  { printf '%s\n' '^factory/' '^\.claude/'; section protected; } > "$work/protected"
  hits="$(grep -v -x 'factory/architecture.md' "$round/files.txt" | matching "$work/protected")"
  if [ -n "$hits" ]; then
    raise BLOCKED; add "Protected files changed (a person must make these changes)" "$hits"
  fi

  # Secrets in any commit of the branch, even if removed later. The matching
  # line is not printed, so the secret is not copied into the job folder.
  section secrets > "$work/secrets"
  hits="$(git log -p --no-color --no-ext-diff --format= "$base..HEAD" -- . ':(exclude)factory' ':(exclude).claude' |
    added_matching "$work/secrets" hide)"
  if [ -n "$hits" ]; then
    raise BLOCKED
    add "Possible secret in the branch history (remove it from every commit before this job continues)" "$hits"
  fi

  # Lines that skip tests or silence checks: back to the builder.
  section forbidden > "$work/forbidden"
  hits="$(git diff --no-color --no-ext-diff -U0 "$base" HEAD -- . ':(exclude)factory' ':(exclude).claude' |
    added_matching "$work/forbidden")"
  if [ -n "$hits" ]; then
    raise RED; add "Added lines that skip tests or silence checks (remove them)" "$hits"
  fi

  # Risky paths: P5/P6 jobs get a full review and a human merge.
  { echo '^factory/architecture\.md$'; section risky; } > "$work/risky"
  hits="$(matching "$work/risky" < "$round/files.txt")"
  if [ -n "$hits" ]; then
    risk=HIGH; add "Risky files changed" "$hits"
  fi
  if [ "$since_sha" != none ]; then
    hits="$(matching "$work/risky" < "$round/fix-files.txt")"
    if [ -n "$hits" ]; then
      fix_risk=HIGH; add "Risky files changed by the fix" "$hits"
    else
      fix_risk=LOW
    fi
  fi

  if [ "$status" = BLOCKED ]; then
    add "checks.sh" "Not run, because the job is blocked."
  else
    limit="$(section timeout | head -n 1)"
    case "$limit" in ''|*[!0-9]*) limit=1800 ;; esac
    run_checks "$limit" "$mode" "$base"
    [ "$checks_rc" -eq 0 ] || raise RED
    add "checks.sh $mode (from $base_ref, exit $checks_rc)" "$(tail -n 80 "$work/checks.out")"
  fi

  {
    echo "CHECKS: $status"
    echo "COMMIT: $sha"
    echo "RISK: $risk"
    echo "BASE: $base"
    echo "MODE: $mode"
    echo "SINCE: $since_sha"
    echo "FIX_RISK: $fix_risk"
    echo
    cat "$report"
  } > "$round/checks.md"
  cat "$round/checks.md"

  case "$status" in
    GREEN) return 0 ;;
    RED) return 1 ;;
    *) return 2 ;;
  esac
}

no_automerge() { echo "AUTOMERGE: NO"; echo "$1"; exit 1; }

can_automerge() {
  [ $# -eq 1 ] || fail "usage: can-automerge <default-branch>"
  local default="$1" repo allowed rules classic
  command -v gh >/dev/null || no_automerge "gh is not installed."
  repo="$(gh repo view --json nameWithOwner --jq .nameWithOwner 2>/dev/null)" ||
    no_automerge "Cannot read the GitHub repository."
  allowed="$(gh api "repos/$repo" --jq '.allow_auto_merge' 2>/dev/null)"
  [ "$allowed" != false ] || no_automerge "\"Allow auto-merge\" is off in the repository settings."
  rules="$(gh api "repos/$repo/rules/branches/$default" \
    --jq '[.[] | select(.type == "required_status_checks")] | length' 2>/dev/null)"
  classic="$(gh api "repos/$repo/branches/$default" \
    --jq '[(.protection.required_status_checks.contexts // [])[], (.protection.required_status_checks.checks // [])[]] | length' 2>/dev/null)"
  case "${rules:-0}" in ''|*[!0-9]*) rules=0 ;; esac
  case "${classic:-0}" in ''|*[!0-9]*) classic=0 ;; esac
  if [ "$rules" -gt 0 ] || [ "$classic" -gt 0 ]; then
    echo "AUTOMERGE: YES"
  else
    no_automerge "No required status check protects $default, so auto-merge would merge before CI runs."
  fi
}

case "${1:-}" in
  check) shift; check "$@"; exit $? ;;
  can-automerge) shift; can_automerge "$@" ;;
  *) fail "usage: gate.sh check <default> <job-id> <round-dir> <quick|full> [<since>] | can-automerge <default>" ;;
esac

#!/usr/bin/env bash
# This project's checks. No model runs here. /factory setup replaces the
# bodies of run_full() and run_quick() with this project's commands. During a
# job, factory/gate.sh runs the copy from the default branch.
#
# FACTORY_CHECK_MODE picks what runs:
#   quick  during the job loop: fast checks (format, lint, types) and only the
#          tests related to the changed files
#   full   once at the end of a job, before approval or merge: everything
# By hand: FACTORY_CHECK_MODE=quick bash factory/checks.sh
#
# Commands must only check, never rewrite files.
set -uo pipefail
cd "$(git rev-parse --show-toplevel 2>/dev/null)" || { echo "CHECKS: RED"; echo "Not inside a git repository"; exit 1; }

mode="${FACTORY_CHECK_MODE:-full}"
case "$mode" in
  quick|full) ;;
  *) echo "CHECKS: RED"; echo "FACTORY_CHECK_MODE must be quick or full, not '$mode'"; exit 1 ;;
esac

log="$(mktemp "${TMPDIR:-/tmp}/checks.XXXXXX")" || { echo "CHECKS: RED"; echo "Cannot create a log file"; exit 1; }

# The changed files, one per line. The gate passes them; by hand they are
# worked out from origin's default branch, including uncommitted files.
changed="${FACTORY_CHANGED_FILES:-}"
own_changed=""
if [ -z "$changed" ] || [ ! -r "$changed" ]; then
  changed="$(mktemp "${TMPDIR:-/tmp}/changed.XXXXXX")" || { echo "CHECKS: RED"; echo "Cannot create a temp file"; exit 1; }
  own_changed="$changed"
  base="$(git merge-base origin/HEAD HEAD 2>/dev/null || true)"
  { [ -n "$base" ] && git diff --name-only "$base"; git ls-files --others --exclude-standard; } | sort -u > "$changed"
fi

# Changed files that still exist and match the extended regex $1.
# Example: changed_matching '\.test\.ts$'
changed_matching() {
  grep -E -- "$1" "$changed" | while IFS= read -r f; do [ -e "$f" ] && printf '%s\n' "$f"; done
}

run_full() {
  echo "checks.sh is not set up. Run /factory setup."
  return 1
}

# Until setup writes a quick mode, quick runs everything.
run_quick() {
  run_full
}

if "run_$mode" >"$log" 2>&1; then
  echo "CHECKS: GREEN"
  echo "MODE: $mode"
  rm -f "$log"
  rc=0
else
  echo "CHECKS: RED"
  echo "MODE: $mode"
  tail -n 60 "$log"
  echo "Full log: $log"
  rc=1
fi
[ -z "$own_changed" ] || rm -f "$own_changed"
exit "$rc"

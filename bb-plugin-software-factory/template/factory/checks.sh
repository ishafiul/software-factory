#!/usr/bin/env bash
# This project's checks. No model runs here. /factory setup replaces the body
# of run() with this project's commands. During a job, factory/gate.sh runs
# the copy from the default branch, so run it from inside the repository.
set -uo pipefail
cd "$(git rev-parse --show-toplevel 2>/dev/null)" || { echo "CHECKS: RED"; echo "Not inside a git repository"; exit 1; }

log="$(mktemp "${TMPDIR:-/tmp}/checks.XXXXXX")" || { echo "CHECKS: RED"; echo "Cannot create a log file"; exit 1; }

run() {
  echo "checks.sh is not set up. Run /factory setup."
  return 1
}

if run >"$log" 2>&1; then
  echo "CHECKS: GREEN"
  rm -f "$log"
else
  echo "CHECKS: RED"
  tail -n 60 "$log"
  echo "Full log: $log"
  exit 1
fi

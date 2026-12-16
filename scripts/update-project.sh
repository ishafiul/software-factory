#!/usr/bin/env bash
# Updates the factory in a project that already has it.
#
#   scripts/update-project.sh [--dry-run] <project-folder>
#
# Run it from this repository. It installs the factory files from this
# repository's last commit. For each file the project has:
#   - same as the new version: left alone
#   - same as any version the factory ever shipped: the project never changed
#     it, so it is replaced
#   - anything else: setup or a person changed it, so it is left alone and
#     the new version is written next to it as <file>.factory-new. Then run
#     /factory update in the project, which merges the two with Claude.
# Files the factory no longer ships are deleted if the project never changed
# them, and listed if it did. Project files (config.md, project-facts.md,
# architecture.md, backlog.md, board.json, jobs/) are never touched.
#
# It writes factory/update-report.md for /factory update, and changes only
# the working tree: review the result, then commit and push it.
set -euo pipefail

die() { echo "update: $*" >&2; exit 1; }

dry=0
if [ "${1:-}" = --dry-run ]; then dry=1; shift; fi
[ $# -eq 1 ] || die "usage: scripts/update-project.sh [--dry-run] <project-folder>"

src="$(cd "$(dirname "$0")/.." && pwd)"
git -C "$src" rev-parse --verify -q HEAD >/dev/null || die "$src has no commits"
target="$(git -C "$1" rev-parse --show-toplevel 2>/dev/null)" || die "$1 is not inside a git repository"
[ "$target" != "$src" ] || die "that is the factory repository itself"
[ -f "$target/factory/gate.sh" ] || die "$target has no factory; install it first (see the README)"

if [ -e "$target/factory/.lock" ]; then
  die "a job is running in $target ($(cat "$target/factory/.lock")); wait for it, or delete factory/.lock if it is stale"
fi
if [ "$dry" -eq 0 ] && [ -n "$(git -C "$target" status --porcelain)" ]; then
  die "$target has uncommitted changes; commit or stash them first, so the update is the only change"
fi
if [ -n "$(git -C "$src" status --porcelain -- .claude factory)" ]; then
  echo "note: $src has uncommitted factory changes; they are not included, only the last commit is." >&2
fi

paths=(.claude/agents .claude/skills/factory .claude/settings.json factory)
# Project files: setup or the orchestrator writes them; never touched here.
owned='^factory/(config\.md|project-facts\.md|architecture(\.proposed)?\.md|backlog\.md|board\.json|\.lock|update-report\.md|jobs/.*)$'

work="$(mktemp -d "${TMPDIR:-/tmp}/factory-update.XXXXXX")"
trap 'rm -rf "$work"' EXIT

head_sha="$(git -C "$src" rev-parse HEAD)"
git -C "$src" ls-tree -r HEAD -- "${paths[@]}" > "$work/tree"
: > "$work/current"
while read -r mode _ blob p; do
  [[ $p =~ $owned ]] && continue
  printf '%s\t%s\t%s\n' "$mode" "$blob" "$p" >> "$work/current"
done < "$work/tree"
cut -f3 "$work/current" > "$work/current-paths"
[ -s "$work/current" ] || die "no factory files found in $src"

# Where the bb plugin keeps a copy of the same file (.claude is stored as claude).
template_path() {
  case "$1" in
    .claude/*) echo "bb-plugin-software-factory/template/claude/${1#.claude/}" ;;
    *) echo "bb-plugin-software-factory/template/$1" ;;
  esac
}

# Every blob this path (or its plugin copy) ever had in this repository.
known_blobs() {
  local p="$1" t c
  t="$(template_path "$p")"
  git -C "$src" log --format=%H -- "$p" "$t" | while read -r c; do
    git -C "$src" rev-parse -q --verify "$c:$p" 2>/dev/null || true
    git -C "$src" rev-parse -q --verify "$c:$t" 2>/dev/null || true
  done | sort -u
}

pristine() { # pristine <path> <blob>: the blob is a version the factory shipped
  known_blobs "$1" | grep -x "$2" >/dev/null
}

added=(); updated=(); same=(); merge=(); removed=(); kept=()

while IFS=$'\t' read -r mode blob p; do
  dest="$target/$p"
  if [ ! -e "$dest" ]; then
    added+=("$p")
    if [ "$dry" -eq 0 ]; then
      mkdir -p "$(dirname "$dest")"
      git -C "$src" cat-file blob "$blob" > "$dest"
      [ "$mode" != 100755 ] || chmod 755 "$dest"
    fi
    continue
  fi
  have="$(git hash-object "$dest")"
  if [ "$have" = "$blob" ]; then
    same+=("$p")
    [ "$dry" -eq 1 ] || [ "$mode" != 100755 ] || chmod 755 "$dest"
  elif pristine "$p" "$have"; then
    updated+=("$p")
    if [ "$dry" -eq 0 ]; then
      git -C "$src" cat-file blob "$blob" > "$dest"
      [ "$mode" != 100755 ] || chmod 755 "$dest"
    fi
  else
    merge+=("$p")
    if [ "$dry" -eq 0 ]; then
      git -C "$src" cat-file blob "$blob" > "$dest.factory-new"
      [ "$mode" != 100755 ] || chmod 755 "$dest.factory-new"
    fi
  fi
done < "$work/current"

# Files the factory shipped before but no longer does.
{
  git -C "$src" log --format= --name-only -- "${paths[@]}"
  git -C "$src" log --format= --name-only -- bb-plugin-software-factory/template |
    sed -n -e 's#^bb-plugin-software-factory/template/claude/#.claude/#p' \
           -e 's#^bb-plugin-software-factory/template/factory/#factory/#p'
} | sort -u | grep -v -E "$owned" | grep -v -x -F -f "$work/current-paths" > "$work/gone" || true

while read -r p; do
  [ -n "$p" ] && [ -f "$target/$p" ] || continue
  case "$p" in .claude/agents/*|.claude/skills/factory/*|.claude/settings.json|factory/*) ;; *) continue ;; esac
  if pristine "$p" "$(git hash-object "$target/$p")"; then
    removed+=("$p")
    [ "$dry" -eq 1 ] || rm -f "$target/$p"
  else
    kept+=("$p")
  fi
done < "$work/gone"

list() { # list <title> <items...>
  local title="$1"; shift
  [ $# -gt 0 ] || return 0
  echo "$title"
  printf '  %s\n' "$@"
}

report() {
  echo "# Factory update"
  echo
  echo "From software-factory commit $head_sha."
  echo
  list "Added:" ${added[@]+"${added[@]}"}
  list "Updated:" ${updated[@]+"${updated[@]}"}
  list "Removed (no longer part of the factory):" ${removed[@]+"${removed[@]}"}
  list "Needs merge (changed in this project; new version saved as <file>.factory-new):" ${merge[@]+"${merge[@]}"}
  list "No longer part of the factory, but changed in this project, so kept:" ${kept[@]+"${kept[@]}"}
  echo "Already up to date: ${#same[@]} files"
}

changes=$(( ${#added[@]} + ${#updated[@]} + ${#merge[@]} + ${#removed[@]} + ${#kept[@]} ))
if [ "$changes" -eq 0 ]; then
  echo "The factory in $target is already up to date (software-factory $head_sha)."
  exit 0
fi

if [ "$dry" -eq 1 ]; then
  echo "Dry run: nothing was changed."
  echo
  report
  exit 0
fi

report > "$target/factory/update-report.md"
report
echo
if [ ${#merge[@]} -gt 0 ] || [ ${#kept[@]} -gt 0 ]; then
  echo "Next: open Claude Code in $target and run /factory update."
  echo "It merges the files above with the project's own changes."
else
  echo "Next: open Claude Code in $target and run /factory update to check config.md"
  echo "and the checks, or review the changes yourself."
fi
echo "Then commit and push to the default branch. The gate and hook read from origin,"
echo "so jobs use the new version only after the push. Start a new session after that."

# /factory setup

Adapt the factory to the project you are in. Base every choice on files you
read, not on what such projects usually do.

## 1. Inspect
Read the README, CLAUDE.md, package and build files (for example package.json,
pubspec.yaml, Cargo.toml, go.mod, pyproject.toml), lint and format config, the
tests, CI workflows and the folder layout. In a monorepo, list each package
and its own commands. Find the default branch and the GitHub remote.

If you cannot find a test or lint command, say so and ask. Never invent one.

## 2. Propose, then wait
Show the user the following and change nothing until they agree:

- The stack you found, with the files that show it
- The check commands, in order, taken from CI where possible, split into
  the full run and the quick run (see step 3)
- The reviewers, each with its model, when it runs, and when it rechecks
- Required command line tools (always git, gh and python3)
- The lines you will add to guard.conf: protected paths, risky paths,
  forbidden patterns and secret patterns
- Whether there are visual tests (screenshots or goldens), and where
- The result of `bash factory/gate.sh can-automerge <default branch>`. If it
  says NO, P5/P6 jobs will open PRs without merging until that is fixed.
- Anything that will make jobs fail now, such as a coverage minimum the
  project does not meet

## 3. Write
After the user agrees:

1. **factory/project-facts.md**: stack, layout, architecture, conventions,
   commands (including how to auto-format), how to write and run tests, and
   how visual tests work if there are any.
2. **factory/checks.sh**: replace only the bodies of `run_full()` and
   `run_quick()`, with the commands chained by `&&`. Commands must only
   check, never rewrite files.
   - `run_full`: everything CI runs. It runs once per job, at the end.
   - `run_quick`: runs on every builder pass. The fast checks (format, lint,
     types; on changed files only if the tool supports it and the whole
     project is slow), then only the tests related to the changed files.
     `changed_matching '<regex>'` lists changed files that still exist. Use
     the stack's own way to pick tests where there is one (for example
     `vitest related`, `jest --findRelatedTests`, `go test` on the changed
     packages, `cargo test -p` on the changed crates, or test files that
     mirror the source path). If no test is related, run none, but still run
     the fast checks. If the stack has no reliable way to pick tests, keep
     the default `run_quick() { run_full; }` and say so.
3. **factory/config.md**, in this format:

       # Factory config
       Default branch: main

       ## Required tools
       - git
       - gh
       - python3
       - <this stack's tools>

       ## Reviewers
       | Name | Model | Runs | Recheck |
       |---|---|---|---|
       | security | opus | always | risky, ^src/auth/, ^src/api/ |
       | code | sonnet | always | never |
       | ui | sonnet | ^src/components/, ^src/pages/ | ^src/components/, ^src/pages/ |

   Both columns are comma-separated lists, and match if any item matches.
   Never put `|` in a cell; it breaks the table. Use separate items instead.
   - Runs, whether the reviewer reviews the job at all: "always", or
     extended regular expressions matched against files.txt.
   - Recheck, whether a reviewer that already passed looks again after a
     fix: "always", "never", "risky" (the fix touches a [risky] path in
     guard.conf), or regular expressions matched against fix-files.txt. A
     reviewer that asked for changes always rechecks. For security, use
     "risky" plus the paths where this project handles input, auth or
     secrets.
   Every reviewer costs a full agent run per round, so add extras only where
   the project clearly needs them, and make them path-triggered.
4. **factory/guard.conf**: keep every existing line, and add this project's:
   - [protected]: CI, lint, format, type-check and test config, coverage
     thresholds, and anything checks.sh relies on.
   - [risky]: dependency manifests and lockfiles, auth, payments, data and
     migrations, native, deploy and infrastructure files.
   - [forbidden]: how this stack skips tests or silences linters and type
     checkers.
   - [secrets]: key formats this project uses.
   Test each pattern with `grep -E` against real paths or lines.
5. **factory/architecture.md**: the architecture as it is today. If the file
   exists, keep it and point out where the code differs.
6. **.claude/agents/**:
   - Keep `security` and `code`, and rewrite their "Check:" list for this
     stack.
   - Create extra reviewers only where the project needs them, for example
     `ui` (screens), `platform` (native or deploy files), `api` (public
     contracts) or `database` (migrations). Copy code.md exactly, including
     its read-only tools and output rules, and change only the name,
     description and "Check:" list. Add each to config.md.
   - Rewrite the project-specific steps of `spec-writer` and `builder`.
7. **.claude/settings.json** must contain the factory hook block. If the
   project already had a settings file, merge the factory's "hooks" block into
   it and show the user the result.
8. Run `git remote set-head origin --auto`, so the hook and gate can find
   origin's default branch.

Never change SKILL.md, setup.md, gate.sh, hooks/, the default lines of
guard.conf, the priority routing, the verdict lines, agents' tools and
`effort: medium` (extra reviewers get it too), or the
rules about weakening checks, secrets, merging and pushing. If an agent file
already exists and was not made by the factory, do not overwrite it: pick
another name.

On a second run, show the differences and keep the user's own edits.

## 4. Prove it
Run factory/checks.sh on the default branch in full mode and time it. Report
the result. If it is RED, explain why and agree a fix with the user before
any job runs. Set [timeout] in guard.conf to about three times the time it
took, and at least 300 seconds.

Then prove the quick mode without changing any file: write the path of one
source file that has tests into a temporary file, run
`FACTORY_CHECK_MODE=quick FACTORY_CHANGED_FILES=<that temp file> bash factory/checks.sh`,
and show which tests ran and how long it took next to the full run.

## 5. Finish
List the changed files and ask the user to review them, then commit and push
them to the default branch. The gate and the hook read from origin, so jobs
cannot start before that. Tell them to start a new session before the first
job, so new and changed agents and the hook are loaded.

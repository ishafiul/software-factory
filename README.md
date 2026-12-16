# Software factory

A feature request goes in; a tested, reviewed pull request comes out, or the
job stops and asks a person. It works on any project: `/factory setup` reads
yours and writes the checks, reviewers and project facts for it.

The rules the agents follow are in `.claude/skills/factory/SKILL.md`. If this
README and that file disagree, that file wins.

> **Warning: this uses a lot of tokens.** In one real run, two tasks used up
> the full 5-hour usage limit of a $20/month Claude plan in about an hour.
> Each job starts several agents, mostly on Opus, and each one reads the
> project again. See [Cost](#cost) before you use it.

## The three loops

```
1. Setup (once per project)
   /factory setup ──► inspect ──► propose ──► you agree ──► write files
                  ──► run checks ──► you commit and push

2. Planning (when you have a new idea)
   /factory architect <goal> ──► proposed architecture + prioritised plan
                             ──► you agree ──► architecture.md, backlog.md

3. Delivery (once per feature)
   /factory P<n> <feature>  or  /factory next ──► job loop ──► PR
```

## The job loop

```
                  /factory P<1-6> <feature>
                             │
          preflight: setup pushed, no lock, clean tree, tools
                             ▼
                    ┌─────────────────┐  QUESTIONS (P1, P2, P5, P6),
                    │   spec-writer   ├────────────────────► needs-human
                    └────────┬────────┘  or design BLOCKED (P3, P4)
               P3-P6 ┌───────┤ P1, P2
                     │       ▼
                     │ ┌─────────────────┐  BLOCKED
                     │ │    architect    ├────────────────────► needs-human
                     │ └────────┬────────┘
                     └─────────►│  context.md is written; nobody else
                                ▼  explores the repo
                    ┌─────────────────┐
          ┌────────►│     builder     │  the only agent that changes files
          │         └────────┬────────┘
          │                  ▼
          │   RED   ┌─────────────────┐  BLOCKED, or 3 REDs
          ├─────────┤   gate, quick   ├────────────────────► needs-human
          │         └────────┬────────┘  no model; origin's copy;
          │                  │           only tests for changed files
          │                  ▼ GREEN
          │                  ├── P5/P6, low risk ─────────────────┐
          │                  ▼ P1-P4, or P5/P6 with risky files    │
          │         ┌──────────┬──────────┬──────────┐           │
          │         │ security │   code   │ extras*  │ read-only │
          │         └────┬─────┴────┬─────┴────┬─────┘           │
          │              └──────────┼──────────┘                 │
          │                         ▼ wait for all; commit unchanged?
          │   CHANGES, round 1      │   CHANGES, round 2         │
          ├─────────────────────────┼──────────────► needs-human │
          │                         ▼ all PASS                   │
          │   RED   ┌─────────────────┐◄───────────────────────────┘
          └─────────┤   gate, full    │  every test, once per job
                    └────────┬────────┘
                             ├── P5/P6, low risk ──► PR ──► auto-merge after CI
                             ▼ GREEN, P1-P4
                    ┌─────────────────┐  ESCALATE, or wrong commit
                    │    approver     ├────────────────────► needs-human
                    └────────┬────────┘
                             ▼ APPROVE for the checked commit
                        draft PR ──► you merge

  * extras are added by setup when the project needs them, for example
    ui, platform, api or database, and run when their files change.

  In round 2 and later, only reviewers that asked for changes, or whose area
  the fix touched, run again, and they read only the fix. The rest keep their
  PASS.
```

**P3/P4 escalation:** the builder starts on Sonnet. On the first red gate or
any review CHANGES, the return arrow goes to a new Opus builder, which picks
up the same branch and job files.

**P5/P6 upgrade:** if the gate finds risky files (dependencies, auth,
payments, migrations, native or deploy files, architecture), the job takes
the review path and you merge it.

### After needs-human

```
needs-human ──► /factory approve <job-id> ──► PR ──► you merge
            └─► /factory rework <job-id> <note> ──► back to the step that stopped
```

Rework answers spec questions, design blocks or review feedback, with fresh
limits. A job can be reworked twice.

## Priority routing

| Priority | spec-writer | architect | builder | reviews and approver | merge |
|---|---|---|---|---|---|
| P1, P2 | Opus | Opus | Opus | yes | draft PR; you |
| P3, P4 | Opus, also designs | skipped | Sonnet, then Opus | yes | draft PR; you |
| P5, P6 | Sonnet | skipped | Sonnet | only if upgraded | automatic, after CI |

A job without a priority is not started; the factory asks for one.

## Agents

| Agent | Model | Reads | Returns |
|---|---|---|---|
| spec-writer | Opus or Sonnet | request, repo | `spec.md`; for P3/P4 also `design.md`; for P3-P6 also `context.md` |
| architect | Opus | spec, architecture, repo | P1/P2: `design.md` and `context.md`; or a proposed `architecture.md` |
| builder | by priority | context, spec, design, gate and review results | code, tests, `build.md` |
| security | Opus | context, diff, spec, build notes | `review-security.md` |
| code | Sonnet | context, diff, spec, design, build notes | `review-code.md`: correctness, tests and quality |
| approver | Opus | job files, latest round | `decision.md` |

**Read once, then pass files.** Only one agent per job explores the
repository: the architect for P1/P2, the spec writer otherwise. It writes
`context.md`: the files involved with line ranges, short quotes of the code to
change, an example to copy, and the project facts that apply. Every later
agent works from `context.md`, the job files and the diff, and opens a
repository file only when those can't answer a specific question. The builder
lists any such files under "Context gaps" in `build.md`, so you can see when
`context.md` falls short.

Every agent runs at **medium effort**, set in its file (`effort: medium`) and
passed again by the orchestrator on each call. High effort is never used.

Only the builder can change files. The others are read-only: each returns its
document as its final message, and the orchestrator saves it. The
orchestrator is your own session (use Sonnet). It routes jobs, runs the gate
and keeps the board; it writes no project code.

Every document starts with one line the orchestrator routes on. Anything
else, or no answer, means one retry, then needs-human.

| File | First line |
|---|---|
| spec.md | `SPEC: READY` or `SPEC: QUESTIONS` |
| design.md | `DESIGN: READY` or `DESIGN: BLOCKED` |
| checks.md | `CHECKS: GREEN`, `RED` or `BLOCKED`, then `COMMIT`, `RISK`, `MODE` and, in later rounds, `SINCE` and `FIX_RISK` |
| review-*.md | `VERDICT: PASS` or `VERDICT: CHANGES` |
| decision.md | `APPROVE` or `ESCALATE`, then `COMMIT` |

## Safeguards that run as code

**The gate** (`factory/gate.sh`) has no model. It always runs from origin's
default branch, with that branch's `checks.sh` and `guard.conf`, so a job
cannot change its own rules.

| Finding | Result |
|---|---|
| Uncommitted files, wrong branch, no changes | RED |
| Added lines that skip tests or silence linters | RED |
| `checks.sh` fails or runs over the time limit | RED |
| Protected files changed (`factory/`, `.claude/`, CI, lint and test config) | BLOCKED |
| Possible secret in any commit of the branch | BLOCKED |
| Risky files changed | RISK: HIGH |

It records the commit it checked. Reviews, the approver's decision, the push
and the merge must all be for that same commit.

**Quick and full checks.** `checks.sh` has two modes, which setup fills in:

| Mode | Runs | When |
|---|---|---|
| quick | format, lint and type checks, and only the tests related to the changed files | every builder pass, by the builder and the gate |
| full | everything CI runs | once, after the reviews pass, before approval or merge |

Only a GREEN full run lets a job be approved or auto-merged. If the full run
finds something the quick run missed, the job goes back to the builder like
any red gate. Until setup writes a quick mode, quick runs everything. The
other gate checks (branch, protected files, secrets, skipped tests, risk)
always cover the whole branch.

**Targeted rechecks.** In a later review round, the gate also writes the fix
diff: what changed since the last review. Then, per reviewer:

| Last verdict | The fix touched its area (Recheck in config.md) | Round 2 |
|---|---|---|
| CHANGES | any | rechecks: reads its last review and the fix diff only |
| PASS | yes | rechecks the fix diff |
| PASS | no | its PASS is carried over, marked `CARRIED:` |

The orchestrator decides this from config.md, not the reviewer. By default,
security rechecks when the fix touches risky files or the paths setup lists,
and code rechecks only when it asked for changes. A round where every review
is carried over does not count towards the limit.

**The hook** (`factory/hooks/git_guard.py`, switched on by
`.claude/settings.json`) checks every shell command Claude runs in the
project:

- A factory branch merges only if the job is P5/P6, not upgraded, GREEN in a
  full run with low risk, and the command uses `--auto` and `--match-head-commit` with the
  checked commit.
- Factory PRs are never marked ready, approved or merged with `--admin`.
- While a job runs: no force pushes, and no pushes or commits to the default
  branch.

**Auto-merge** only runs if GitHub allows it and the default branch has a
required status check. Otherwise the PR opens and waits.

These stop mistakes and shortcuts. A determined attacker could still get
around them, and they don't cover what people do on GitHub.

## Limits

| Limit | Value | When reached |
|---|---|---|
| Red gates in a row | 3 (reset on escalation) | needs-human |
| Builder runs per pass | 6 | needs-human |
| Review rounds per pass | 2 | needs-human |
| Reworks per job | 2 | start a new job |
| Bad agent output | 1 retry | needs-human |
| Jobs per checkout | 1 (`factory/.lock`) | wait, or use a worktree |

A "pass" is a job's first run or one rework.

The approver also sends a job to you if it touches authentication, payments or
a data migration, adds a dependency or permission, leaves a criterion
untested, rests on an unanswered spec question, departs from the design, or
does more than the spec asked.

## In bb

The bb plugin in [bb-plugin-software-factory](bb-plugin-software-factory/README.md)
adds a **Factory** board to bb: every project's jobs as kanban cards by stage,
a Projects menu to show or hide projects, a badge for jobs that need you, and
one-click setup. New bb projects get the factory files automatically.

    cd bb-plugin-software-factory
    npm install --include=dev && bb plugin build && bb plugin install . --yes

## Install

From this folder, with `APP` set to your repo:

    APP=/path/to/your/project
    mkdir -p "$APP/.claude/agents" "$APP/.claude/skills"
    cp -Rn .claude/agents/. "$APP/.claude/agents/"
    cp -Rn .claude/skills/factory "$APP/.claude/skills/"
    cp -n .claude/settings.json "$APP/.claude/settings.json"
    cp -Rn factory "$APP/"

`-n` keeps files you already have. Before copying, check for agents with the
same names (`architect`, `security`, `code`, `builder`,
`spec-writer`, `approver`). If you already have `.claude/settings.json`, setup
merges the hook into it.

## Set up

Needs Claude Code, git, python3, a GitHub repo, and `gh` signed in.

1. Open a new session in your project, with Sonnet as the model and medium
   effort.
2. Run `/factory setup`. Approve its proposal.
3. Review the files, then commit and push them to your default branch. The
   gate and hook read from origin, so jobs cannot start before this.
4. For P5/P6 auto-merge, on GitHub: turn on "Allow auto-merge" and protect
   the default branch with a required status check (your CI), without
   required approvals. Without these, P5/P6 jobs open a PR and stop.
5. Start a new session before the first job, so the agents and hook load.

## Update a project

When the factory changes, update projects that already have it. Pull this
repository, then from this folder:

    scripts/update-project.sh --dry-run /path/to/your/project   # see what would change
    scripts/update-project.sh /path/to/your/project

The project must have no uncommitted changes and no running job. The script
compares each factory file in the project with every version the factory has
shipped (from this repository's history, including the bb plugin's copies):

| The project's file | What happens |
|---|---|
| missing | added |
| a version the factory shipped | replaced with the new one |
| changed by setup or by you | kept; the new version is saved next to it as `<file>.factory-new` |
| no longer part of the factory | deleted if unchanged, kept and listed if changed |

`config.md`, `project-facts.md`, `architecture.md`, `backlog.md`,
`board.json` and `jobs/` are never touched. The script writes
`factory/update-report.md` and changes only the working tree.

Then open Claude Code in the project and run `/factory update`. It merges each
`.factory-new` file with the project's own changes (for example your check
commands and reviewer check lists), brings `config.md` up to the new format,
runs both check modes, and shows you every change. Commit and push the result
to the default branch, then start a new session.

## Commands

| Command | Does |
|---|---|
| `/factory setup` | adapt the factory to this project |
| `/factory update` | finish an update made by `scripts/update-project.sh` |
| `/factory architect <goal>` | design the product and plan features |
| `/factory P<n> <feature>` | run a job |
| `/factory next` | run the next backlog item |
| `/factory approve <job-id>` | open a PR for a needs-human job |
| `/factory rework <job-id> <note>` | send a job back with your note |
| `/factory status` | update open PRs from GitHub |
| `/factory stats` | escalation rates, stop reasons, agent runs |

## Dashboard

```bash
cd factory && python3 -m http.server 8000 --bind 127.0.0.1
# http://localhost:8000/dashboard.html
```

Columns: spec, design, build, checks, review, approve, needs-human, pr-open,
merged, closed. Cards show priority, model, risk, escalation and the checked
commit. Click a card to read its files.

## Files

```
.claude/
  settings.json               the hook
  skills/factory/SKILL.md     the orchestrator
  skills/factory/setup.md     how setup adapts a project
  agents/                     one file per agent
factory/
  gate.sh                     the gate; never edited by setup
  guard.conf                  protected, risky, forbidden and secret patterns
  checks.sh                   this project's checks, quick and full; setup fills them in
  hooks/git_guard.py          the hook's rules
  config.md                   branch, tools, reviewers (made by setup)
  project-facts.md            stack and conventions (made by setup)
  architecture.md             the product design
  dashboard.html              the visual board
  board.json                  job state             (local)
  backlog.md                  feature queue         (local)
  .lock                       the running job       (local)
  update-report.md            during an update      (local)
  jobs/<job-id>/              one folder per job    (local)
    context.md  spec.md  design.md  build.md  decision.md  rework.md
    round-N/  checks.md  diff.patch  files.txt  review-<name>.md
              fix.patch  fix-files.txt          (later review rounds)
```

Agents get their context from these files, so a job survives a session
restart.

## Cost

The factory is very token hungry. In one real run, two tasks used the full
5-hour usage limit of a $20/month Claude plan in about an hour.

Why it costs so much:

- A clean P1/P2 job is 6 agent runs, a clean P3/P4 job 5, and a clean P5/P6
  job 2, plus any extra reviewers. A second review round runs the builder
  and, usually, one recheck of the fix diff.
- Every agent starts without the conversation. `context.md` keeps them from
  exploring the repository again, but each still reads the job files and the
  diff.
- The spec writer, architect, security reviewer and approver run on Opus, and
  P1/P2 builders do too.

To spend less:

- Use P5/P6 for small, low-risk changes; they skip the reviewers and
  approver.
- Check the builder's "Context gaps" in `build.md`. If it keeps reading the
  same files, tell the spec writer or architect to include them.
- Keep the orchestrator session on Sonnet, at medium effort.
- Remove reviewers you don't need from `factory/config.md`, or move them to
  Sonnet in `.claude/agents/`.
- Run one job at a time, and check `/factory stats` to see whether starting
  P3/P4 on Sonnet actually saves anything.
- On a small plan, expect only one or two jobs per usage window.

## Things to know

- Low-risk P5/P6 code is merged without anyone reading it.
- It suits features that fit in one pull request. Large refactors and
  migrations need planning first.
- Flaky tests waste retries; fix them before using the factory.
- One job at a time per checkout. Use a clone or worktree per parallel job.
- Take feature text only from people you trust. Text from issues or the web
  could carry instructions aimed at the agents.
- Status: the gate and hook are tested in a throwaway repo; the agents have
  not run a real job yet.

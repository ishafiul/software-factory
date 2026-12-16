"""Claude Code PreToolUse hook for the software factory.

Blocks git and gh commands that would skip the factory's human steps:
- merging a factory/ branch, unless it is a P5/P6 job whose full gate run
  was GREEN with RISK: LOW, using --auto and --match-head-commit <checked commit>
- marking a factory/ PR ready, approving it, or merging it with --admin
- while a job runs (factory/.lock exists): force pushes, pushes to the
  default branch, and commits on the default branch

Exit 2 blocks the command and shows the reason to Claude. This is a guardrail
against mistakes, not a sandbox: a determined agent can get around it.
.claude/settings.json runs the copy on origin's default branch.
"""
import json
import os
import re
import shlex
import subprocess
import sys

OPERATORS = set("&|;()\n")
SHELLS = {"bash", "sh", "zsh", "dash"}
PREFIXES = {"env", "command", "exec", "time", "nohup", "sudo"}
GH_VALUE_FLAGS = {"-b", "--body", "-F", "--body-file", "-t", "--subject",
                  "--match-head-commit", "-A", "--author-email", "-R", "--repo"}
PUSH_VALUE_FLAGS = {"-o", "--push-option", "--repo", "--receive-pack", "--exec"}
FORCE_FLAGS = {"-f", "--force", "--force-with-lease", "--force-if-includes",
               "--mirror", "--all", "--delete", "-d", "--prune"}


class Blocked(Exception):
    pass


def run(args, cwd):
    try:
        r = subprocess.run(args, cwd=cwd, capture_output=True, text=True, timeout=15)
    except (OSError, subprocess.SubprocessError):
        return ""
    return r.stdout.strip() if r.returncode == 0 else ""


def segments(command):
    """Split a shell command into simple commands, looking inside sh -c."""
    lex = shlex.shlex(command, posix=True, punctuation_chars=True)
    lex.whitespace_split = True
    current = []
    for token in lex:
        if token and set(token) <= OPERATORS:
            if current:
                yield from unwrap(current)
            current = []
        else:
            current.append(token)
    if current:
        yield from unwrap(current)


def unwrap(seg):
    while seg and (seg[0] in PREFIXES or re.match(r"^[A-Za-z_][A-Za-z0-9_]*=", seg[0])):
        seg = seg[1:]
    if seg and os.path.basename(seg[0]) in SHELLS:
        for i, tok in enumerate(seg[1:], start=1):
            if re.match(r"^-[a-z]*c[a-z]*$", tok) and i + 1 < len(seg):
                yield from segments(seg[i + 1])
                return
    if seg:
        yield seg


def split_args(args, value_flags):
    positional, flags = [], {}
    i = 0
    while i < len(args):
        a = args[i]
        if a.startswith("--") and "=" in a:
            key, value = a.split("=", 1)
            flags[key] = value
        elif a in value_flags:
            flags[a] = args[i + 1] if i + 1 < len(args) else ""
            i += 1
        elif a.startswith("-") and len(a) > 1:
            flags[a] = True
        else:
            positional.append(a)
        i += 1
    return positional, flags


class Context:
    def __init__(self, data):
        self.cwd = data.get("cwd") or os.getcwd()
        self.root = os.environ.get("CLAUDE_PROJECT_DIR") or run(
            ["git", "rev-parse", "--show-toplevel"], self.cwd) or self.cwd
        self.factory = os.path.join(self.root, "factory")
        self.locked = os.path.exists(os.path.join(self.factory, ".lock"))
        self._default = None

    @property
    def current_branch(self):
        return run(["git", "branch", "--show-current"], self.cwd)

    @property
    def default_branch(self):
        if self._default is None:
            ref = run(["git", "symbolic-ref", "--short", "refs/remotes/origin/HEAD"], self.cwd)
            self._default = ref.split("/", 1)[1] if "/" in ref else ""
            if not self._default:
                try:
                    with open(os.path.join(self.factory, "config.md"), encoding="utf-8") as f:
                        m = re.search(r"^Default branch:\s*`?([^`\s]+)", f.read(), re.M)
                        self._default = m.group(1) if m else ""
                except OSError:
                    pass
            self._default = self._default or "main"
        return self._default

    def jobs(self):
        try:
            with open(os.path.join(self.factory, "board.json"), encoding="utf-8") as f:
                return json.load(f).get("jobs", [])
        except (OSError, ValueError):
            return []

    def pr_branch(self, target, flags):
        """The head branch of the PR a gh pr command points at."""
        if not target:
            return self.current_branch
        if not re.match(r"^(\d+|https?://.*)$", target):
            return target
        args = ["gh", "pr", "view", target, "--json", "headRefName", "--jq", ".headRefName"]
        repo = flags.get("-R") or flags.get("--repo")
        if isinstance(repo, str) and repo:
            args += ["--repo", repo]
        branch = run(args, self.cwd)
        if not branch:
            raise Blocked(f"Could not confirm which branch PR {target} is from. "
                          "Use the branch name instead.")
        return branch


def check_gh(seg, ctx):
    if len(seg) < 3 or os.path.basename(seg[0]) != "gh" or seg[1] != "pr":
        return
    action, args = seg[2], seg[3:]
    if action not in {"merge", "ready", "review"}:
        return
    positional, flags = split_args(args, GH_VALUE_FLAGS)
    branch = ctx.pr_branch(positional[0] if positional else "", flags)
    if not branch.startswith("factory/"):
        return
    if action == "ready":
        raise Blocked("A person marks factory PRs ready for review on GitHub.")
    if action == "review":
        if "--approve" in flags or "-a" in flags:
            raise Blocked("A person approves factory PRs on GitHub.")
        return
    if "--admin" in flags:
        raise Blocked("Factory PRs are never merged with --admin.")
    job = next((j for j in ctx.jobs() if j.get("branch") == branch), None)
    if job is None:
        raise Blocked(f"No factory job on the board for {branch}. A person merges it on GitHub.")
    if job.get("priority") not in {"P5", "P6"} or job.get("upgraded"):
        raise Blocked(f"{job.get('id')} is {job.get('priority')}"
                      f"{' (upgraded)' if job.get('upgraded') else ''}; a person merges it on GitHub.")
    if job.get("checks") != "green" or job.get("risk") != "low" or job.get("checksMode") != "full":
        raise Blocked(f"{job.get('id')} needs a GREEN full gate run with RISK: LOW before auto-merge.")
    if "--auto" not in flags:
        raise Blocked("Factory auto-merge must use --auto, so CI has to pass first.")
    sha = flags.get("--match-head-commit")
    if not isinstance(sha, str) or not job.get("checkedCommit") or sha != job["checkedCommit"]:
        raise Blocked("Use --match-head-commit with the job's checkedCommit, "
                      "so only the commit that passed the gate is merged.")


def check_git(seg, ctx):
    if not seg or os.path.basename(seg[0]) != "git":
        return
    i = 1
    while i < len(seg) and seg[i].startswith("-"):
        i += 2 if seg[i] in {"-C", "-c"} else 1
    if i >= len(seg):
        return
    sub, args = seg[i], seg[i + 1:]
    if not ctx.locked:
        return
    default = ctx.default_branch
    if sub == "commit" and ctx.current_branch == default:
        raise Blocked(f"A factory job is running; do not commit on {default}. "
                      "Switch to the job branch.")
    if sub != "push":
        return
    positional, flags = split_args(args, PUSH_VALUE_FLAGS)
    forced = sorted(f for f in flags if f in FORCE_FLAGS)
    if forced:
        raise Blocked(f"A factory job is running; {' '.join(forced)} is not allowed.")
    refspecs = positional[1:]
    targets = []
    if not refspecs:
        targets.append(ctx.current_branch)
    for spec in refspecs:
        if spec.startswith("+"):
            raise Blocked("A factory job is running; force pushes are not allowed.")
        src, _, dst = spec.partition(":")
        if _ and not src:
            raise Blocked("A factory job is running; deleting remote branches is not allowed.")
        name = dst if _ else src
        if name == "HEAD":
            name = ctx.current_branch
        targets.append(re.sub(r"^refs/heads/", "", name))
    if default in targets:
        raise Blocked(f"A factory job is running; nothing is pushed to {default}.")


def main():
    data = json.load(sys.stdin)
    command = (data.get("tool_input") or {}).get("command") or ""
    if not re.search(r"\b(git|gh)\b", command):
        return 0
    ctx = Context(data)
    try:
        for seg in segments(command):
            check_gh(seg, ctx)
            check_git(seg, ctx)
    except Blocked as e:
        print(f"Blocked by the software factory: {e}", file=sys.stderr)
        return 2
    except ValueError:
        if ctx.locked:
            print("Blocked by the software factory: could not read this command "
                  "while a job is running. Write it more simply.", file=sys.stderr)
            return 2
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except SystemExit:
        raise
    except Exception as e:  # fail closed only while a job runs
        root = os.environ.get("CLAUDE_PROJECT_DIR", os.getcwd())
        if os.path.exists(os.path.join(root, "factory", ".lock")):
            print(f"Blocked by the software factory: the guard failed ({e}).", file=sys.stderr)
            sys.exit(2)
        sys.exit(0)

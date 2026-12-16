See every project's factory jobs on one kanban board in bb, and add the
software factory to a project with one click.

## What you get

- A **Factory** page in bb's navigation. Each project gets a row of stage
  columns (spec, design, build, checks, review, approve, needs you, PR open,
  merged, closed), with its jobs as cards.
- A **Projects** menu in the page header to show or hide projects.
- A badge on the Factory icon counting jobs that need you.
- Click a card to read the job's spec, design, build notes, gate results,
  reviews and decision.
- **Add factory files** on any project that doesn't have them yet. New
  projects get them automatically (you can turn this off).

## How it works

The board reads `factory/board.json` from each project's main checkout and
from its ready worktrees, every few seconds. Nothing leaves the machine.

Adding the factory writes the factory files into the project's main checkout,
never overwriting existing files, and commits nothing. Run `/factory setup` in
a thread there to finish, then commit and push.

## Settings

- **Add the factory to new projects** (on by default)
- **Seconds between board scans** (5 by default)

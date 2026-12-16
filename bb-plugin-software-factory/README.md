# bb-plugin-software-factory

The bb plugin for the software factory in this repository: a kanban board of
every project's factory jobs, and one-click factory setup. What users see is
in [PLUGIN_OVERVIEW.md](PLUGIN_OVERVIEW.md).

## Develop

    npm install --include=dev
    node scripts/sync-template.mjs   # after changing ../.claude or ../factory
    bb plugin build
    bb plugin install . --yes        # first time; later: bb plugin reload software-factory

`template/` is a copy of `../.claude` (stored as `claude/`) and `../factory`,
and is what gets installed into projects. Keep it in sync with the script.

## Pieces

- `server.ts`: scans every project's checkouts for `factory/board.json`,
  serves boards over RPC (`boards_list`, `job_files`, `install`,
  `hidden_set`), publishes `boards-changed`, and adds the factory to new
  projects.
- `app.tsx`: the Factory page, its Projects filter, the job dialog and the
  navigation badge.

Board files are untrusted: jobs are re-parsed field by field, job ids must
match `NNN-slug`, and job files are only read by ids the server resolves, from
`factory/jobs/<id>/` (Markdown only, 200 KB each).

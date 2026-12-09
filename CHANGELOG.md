# Changelog

All notable changes to Octo Todo (`mrsealhh.todo`). The plugin keeps one JSON document in the host's
plugin storage; newer versions normalize older data on load.

## 1.0.0

- **TAPD import dialog extracted** into `tapd-ui.js` (deps injected, host APIs stay in `main.js`).
- **TAPD permissions are optional**: `secrets`, `process.run: curl` and `shell.open: www.tapd.cn` are requested
  only when the import dialog needs them, instead of at enable time.
- Version 1.0: feature set considered complete for daily use; remaining work is visual review and marketplace publishing.

## 0.11.0

- **Daily reminder**: configurable time (default 09:00), shows open/review/capacity/overdue summary once a day.
- **Bot digest**: `todo_digest` MCP tool returns a markdown digest a Bot can post on a schedule.
- **TAPD pagination & incremental import**: fetches up to 4 pages, marks stories changed since the last import,
  and updates them in place instead of duplicating.
- **Engineering**: week overview split into `week.js`; CI workflow, MIT license and marketplace checklist added.

## 0.10.0

- **Tags** (max 8, searchable) and **blocked states** (waiting / review / blocked) that autopilot skips.
- **Time tracking**: start/pause, auto-stop on completion, tracked minutes on the row and in the capacity line.
- **Week view** with seven columns, drag-to-day and click-through to the day.
- **Move-to-date dialog** for single and batch actions (tomorrow / next Monday / Saturday / custom).
- Tags exported and re-imported; MCP accepts `tags` and `blocked`.

## 0.9.0

- **Run recovery** on activation: sessions that disappeared become `failed`; idle live sessions become `review`.
- **Per-agent and per-project concurrency** caps (default 2).
- **Binding-aware assignment**: tasks of a bound todo project prefer that code project, with fallback.
- Queue line explains capacity and waiting counts; store version 2 with a v1 migration test.

## 0.8.0

- **TAPD one-way import** (story list via `curl`, cookie in the OS keychain, dedupe by TAPD id, link back).
- **Project bindings** between todo projects and Octopus code projects/worktrees.
- **Task templates** from the editor or the quick-capture text.

## 0.6.0

- **Capacity-aware autopilot**: starts only what fits today's remaining minutes; reports `capacitySkipped`.
- **Automatic top-up** seconds after a run finishes, an acceptance or a batch completion.
- Pool targets show their running load.

## 0.5.0

- **Batch multi-select**: complete / move to tomorrow / assign / delete (undoable).
- **Saved filter views** (state + project + search).
- **Estimates and daily capacity** with warning when the day is over capacity.

## 0.4.0

- **Quick capture**: `明天` / `周五` / `12-20`, `~due`, `#project`, `!priority`, `*focus`, `1.5h`.
- **Recurring tasks** (daily / weekdays / weekly / monthly) that spawn the next occurrence on completion.
- **Checklists** with inline progress.
- **Manual vs auto execution** per task; autopilot only takes `auto`.

## 0.3.0

- **Dispatch pool**: weighted project/worktree targets plus bot targets.
- **Random / least-busy / round-robin assignment** with preview and assign-only vs assign-and-run.
- **Bot handoff**: `todo_autopilot`, `todo_claim`.

## 0.2.0

- **Run → report → review** loop: dispatch to an agent in a local/cloud/SSH project, `todo_report`,
  accept or send back with feedback.
- **Import/export**: CSV, Markdown, XLSX, JSON with a preview before importing.

## 0.1.0

- Initial release: day-first board, projects, week strip, quick add, roll-over, focus, undo,
  right panel, sidebar section and status bar item.

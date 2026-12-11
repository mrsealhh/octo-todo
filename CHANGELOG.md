# Changelog

All notable changes to Octo Todo (`mrsealhh.todo`). The plugin keeps one JSON document in the host's
plugin storage; newer versions normalize older data on load.

## 1.0.5

- **Cloud dispatch tells the truth**: the host starts an agent on a cloud/SSH project through its own connection
  and returns no local session id (`IItemOpener.OpenAgentInProject` does `_ = CreateOnHostAsync(...); return null;`),
  so `agents.launch` answers `The agent is not available or no project is open.` even when the item was created
  there. The run is still marked failed (the plugin cannot track it), but the message now says what it means —
  “云主机没有返回会话：请确认云主机上已安装 X 并已连接” — and the success toast only fires after the launch
  resolves, so “已派发给 OpenCode” can no longer appear next to a failure. The dispatch dialog also warns when a
  cloud/SSH project is selected.
- **Config writes are coalesced**: saving settings wrote eight `config.set` calls in a row, each a temp-file +
  move of `settings.json`; one move occasionally failed with `UnauthorizedAccessException`, which surfaced as the
  `config.set failed.` toast. Writes now skip values that did not change and flush one at a time after 120 ms, so a
  normal save writes nothing (or one key).
- Tests: 115 (added: cloud dispatch messaging/no premature success toast, and a save with unchanged values writes
  nothing).

## 1.0.4

- **Dispatching to a cloud/SSH project works again**: `runTask` forwarded `project.path` as
  `workingDirectory` for every project, and the host rejects a custom working directory for projects that are
  not on this computer (`Custom "workingDirectory" is only allowed for local projects.`) — the run failed
  before the agent started. A working directory is now only sent for local projects; remote projects keep the
  directory the host picks. `workspaceOptions` also stops offering worktree paths for remote projects.
- Upstream: issue [#320](https://github.com/AIDotNet/Octopus/issues/320) + PR
  [#321](https://github.com/AIDotNet/Octopus/pull/321) ask the host to treat "the project's own path" as
  "no override", so plugins that do not branch on location cannot break this way.
- Tests: 113 (added: a cloud dispatch must not send `workingDirectory`; the pool test now asserts only the
  local target gets one).

## 1.0.3

- **The last unguarded host promise is gone**: `config.set` was still fired as `void config.set(...)`; when the host
  could not write `settings.json` it rejected and the plugin log showed
  `Unhandled promise rejection: OctopusError: config.set failed.` (next to the host's
  `UnauthorizedAccessException`). Every config write now goes through `setConfig()`, which reports the failure once
  instead of leaving a dangling rejection.
- `ui.showDialog` rejections and `panels.open` are caught the same way, so a dialog host that refuses to open shows
  one error toast and the board keeps working.
- Tests: 112 (added: a failing config write and a refusing dialog host must notify, not reject; the CSV import test
  builds today's date instead of a hardcoded one).
- Plugin log evidence this was real: `.octopus/plugin-data/mrsealhh.todo/log.txt`
  (`config.set failed in the host` + `Unhandled promise rejection`).

## 1.0.2

- **Pinned notices**: a strip above the composer keeps 待复核 / 逾期 / 阻塞 / 容量超支 on screen until you
  hide it for the day (`settings.noticeDismissed`), instead of a toast that vanishes in seconds. The review chip
  opens the first run report; the dismissal is stored, so it stays hidden after a reload and comes back tomorrow.
- **Errors notify, never crash**: render failures fall back to an inline alert (plus one throttled error toast per
  10s), dialog renders degrade to a "dialog failed" card, MCP tools answer `isError`, background async work can no
  longer produce unhandled rejections, timers and the status bar report instead of throwing, activation and
  deactivation are wrapped so a failure never leaves the plugin half-loaded, and malformed session events are
  contained.
- **Week view drop fix**: the drop handler referenced an undefined `reportError`; it is injected now, and a drag test
  covers the move.
- Tests: 110 (added corrupt-store activation, throwing-render fallback, malformed session events, week drag and the
  pinned-notice lifecycle).

## 1.0.1

- **Board layout pass**: the header had every tool rendered twice (week view, multi-select, distribute) and
  nine loose buttons in one non-wrapping row; it is now one title block plus a grouped tool cluster,
  a grouped day-navigation pair and the primary button.
- **Consistent heights**: week strip cells share one text scale and a fixed dot slot, the checkbox column is a
  24px slot, and the run strip (执行中 / 待复核 …) hangs under the title instead of under the checkbox.
- **Less crowding**: filters split into a controls line and a chips line, chips share one padding, task rows got
  real padding and a 2px rhythm, group headers breathe, and the footer became a divider plus a single icon cluster.
- **Day ⇄ week parity**: the week board uses the same 880 column, padding and gap as the day board, with equal
  day-number variants; week task rows use `surfaceRaised` again.
- **Week navigation fix**: prev/next week threw (`addDays` was not passed to `week.js`).
- **Settings dialog rebuilt**: the automation block was rendered (and saved) twice with a second set of draft
  fields that were never initialised, so saving silently reset capacity, per-agent/per-project limits and the
  reminder settings to defaults. It is now one section per concept, every field row grows, and Save writes the
  normalised values once. Duplicate `执行池…` buttons and a doubled divider are gone.
- **Wider dialogs**: every form dialog (settings, editor, projects, pool, dispatch, assign, report, import/export,
  templates, saved filters, TAPD) now uses the host's largest panel (`size: 'lg'`), and their field rows grow instead
  of using 130/140/150/170/190/220/250px widths — the host only exposes `sm`/`md`/`lg` for plugin dialogs.
- **Forms stack instead of squeezing**: at `lg` (~700px) a row of four selects exceeds the host's minimum control
  width, overflows the scroll area and gets clipped on the left (the 项目 label was cut in half). Editor, settings and
  the pool editor now use at most two fields per row, with the rest stacked full width.
- **Editor & projects dialogs**: field rows grow instead of using 140/150/180/200/250px widths, buttons next to
  inputs use the matching `md` size.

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

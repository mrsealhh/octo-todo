# Marketplace listing — Octo Todo

## Identity

- Plugin id: `mrsealhh.todo`
- Publisher: `mrsealhh` (claim the namespace on the marketplace account page before uploading)
- Version: see `plugin.json`
- Icon: `lucide:list-todo`
- License: MIT
- Repo: https://github.com/mrsealhh/octo-todo

If the namespace `mrsealhh` is unavailable, rename the id to `<account>.todo` and update every
`mrsealhh.todo.*` contribution plus `PLUGIN_ID` in `main.js`.

## Short description (zh)

> 每天只计划当天的事：一句话录入、重复任务、检查项、标签与阻塞、预计工时与容量；可把待办随机分配给本机 / 云主机 / SSH
> 项目或 Bot，执行完回传报告，你复核或打回；支持周视图、批量、TAPD 导入与每日提醒。

## Short description (en)

> A day-first personal to-do board: quick capture, recurring tasks, checklists, tags, blocked states, estimates
> and daily capacity. Dispatch work to agents in local, cloud or SSH projects (or hand it to a Bot), review the
> reports, and keep the day realistic. Week view, batch actions, TAPD import and a daily digest included.

## Feature highlights

- **One screen per day** with week strip, focus flags, carry-over, progress and capacity.
- **Quick capture syntax**: `明天` `周五` `12-20` `~due` `#project` `!important` `*focus` `1.5h`.
- **Daily planning**: recurring tasks, checklists, tags, blocked states, actual time tracking.
- **Execution loop**: dispatch to an agent, `todo_report`, accept or send back with feedback.
- **Pool + random assignment**: weighted project/worktree/bot targets, capacity and concurrency aware.
- **Views & batches**: saved filters, multi-select actions, week view with drag-to-day.
- **TAPD import**: read-only story list into today's tasks, deduplicated by TAPD id.
- **Daily reminder and bot digest**: OS notification plus a `todo_digest` MCP tool.

## Permissions and why they are needed

| Permission | Risk | Why |
| --- | --- | --- |
| `workspace: write` | Medium | Open the board tab and switch projects when dispatching |
| `projects: read` | Low | List code projects and worktrees for targets and bindings |
| `agents.launch` | High | Start the agent session that executes a task |
| `agents.sessions.read/control` | Medium/High | Know when a run finished, cancel it, recover after restart |
| `agents.context` | Medium | `@todo` references in the composer |
| `mcp.tools` | Medium | Hosted `todo_*` tools for agents and Bots |
| `bots: read` | Low | List bots for pool targets and the coordinator label |
| `secrets` (optional) | High | Store the TAPD cookie in the OS keychain; requested only when TAPD import is used |
| `process.run: curl` (optional) | High | TAPD's web API needs the browser cookie; host `net.fetch` strips it |
| `shell.open: www.tapd.cn` (optional) | Medium | Open a story's TAPD page from the task |
| `notifications` | Low | Daily reminder and review notifications |

TAPD is optional. If you do not use it, the cookie is never read and no request is made.

## Data & privacy

- All todo data lives in one JSON document in the host's plugin storage; no account, no telemetry.
- The TAPD cookie is stored in the OS keychain, used only for import requests, and the temporary `curl`
  config is deleted after each request. TAPD receives read-only story-list requests.
- Import/export only touches files the user picks in the host file dialog.

## Screenshot checklist (before publishing)

Capture at 1440×900 and 480 wide:

1. Day board with a few tasks, tags, a blocked badge and the capacity line.
2. Week view with a task being dragged to another day.
3. Dispatch/report review dialog with a report.
4. Pool dialog with two agent targets and one bot target.
5. TAPD import preview with an "有更新" row.
6. Settings (autopilot, capacity, reminder, caps).

Save as `docs/screenshots/01-board.png` … and reference them in README. GIFs are optional.
Steps and demo data are in `docs/screenshots/README.md`.

## Upload

1. `node tools/package.mjs` → `mrsealhh.todo-<version>.octoplugin`.
2. Open https://octoterm.si/account?view=plugins, claim `mrsealhh`, upload the package.
3. CI alternative:

```bash
curl -X POST 'https://octoterm.si/api/developer/plugins/upload?submit=1' \
  -H "Authorization: Bearer octo_pat_***" \
  -H "X-Content-Sha256: $(sha256sum mrsealhh.todo-*.octoplugin | cut -d' ' -f1)" \
  --data-binary @mrsealhh.todo-<version>.octoplugin
```

## Known limits

- One run per `project + workspace` at a time; per-agent and per-project caps default to 2.
- TAPD import is read-only and fetches up to 4 pages (200 stories).
- Autopilot only plans the current day; it does not reschedule future days.
- No server sync: the board is per-machine (Bot digests can be pushed elsewhere).

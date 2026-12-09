---
name: todo-planner
description: Plan and close out a personal workday with the Octo Todo board (mrsealhh.todo). Use when the user asks for today's plan, wants tasks captured or completed, or expects a daily wrap-up. The board owns personal to-dos; TAPD-style requirement platforms own team requirements.
---

# Todo planner

Octo Todo is a **day-first personal to-do board** inside Octopus. Each item has a planned day
(`day`), a project (`projectId`), an optional deadline (`due`), a creation timestamp, priority and a
done flag. The built-in project **杂活 (id `inbox`)** is the default home for miscellaneous work.

## Tools

| Tool | When to use |
| --- | --- |
| `todo_list` | Read a day (default today), optional `project`, `query`, `includeDone` |
| `todo_add` | Capture one item: `title` required; `project`, `day`, `due`, `priority`, `notes`, `focus`, `repeat`, `execution`, `checklist`, `estimate`, `tags`, `blocked` |
| `todo_update` | Change any field, including `done` |
| `todo_complete` | Batch-complete with `id` or `ids` |
| `todo_projects` | Look up project ids/names and the default project before adding |
| `todo_dispatch` | Start an automated run for a task in a chosen Octopus project (`project`, `agent`, optional `prompt`) |
| `todo_report` | Submit the run report: `id`, `summary`, optional `files`, `tests`, `risks`, `failed` |
| `todo_autopilot` | Spread today's unassigned tasks across the dispatch pool and start them (respects the concurrency limit) |
| `todo_claim` | Claim the tasks assigned to this bot (or unassigned ones) and get their briefs |
| `todo_autopilot` | Assign today’s open tasks from the dispatch pool and start runs (bounded by the concurrency limit) |
| `todo_claim` | Claim work assigned to this bot (or take unassigned work) and receive briefs |

Ids look like `t12` and stay stable. Always reuse the id returned by `todo_add` rather than guessing.

## Morning plan

1. `todo_list({ includeDone: false })` for today, plus yesterday if the user mentions leftovers.
2. Keep today realistic: if there are more than ~7 open items, propose which 2–3 to defer **before**
   adding anything. Say what you would drop, and wait for confirmation unless the user asked for a
   fully automatic plan.
3. Pick at most **3** focus items with `todo_add({ focus: true })` or
   `todo_update({ id, focus: true })`. Focus is a promise, not a label.
4. Capture new work as one line: verb + object ("补 9 月发布说明"). Put deadlines in `due`, not in
   the title.
5. Unfinished items from earlier days stay on their day until someone carries them: use
   `todo_update({ id, day: <today> })`. Do not silently rewrite history.

## During the day

- When the user reports finishing something, `todo_complete` it immediately instead of only replying.
- When a new request arrives, add it to today **only if** it is really for today; otherwise set `day`
  to the day it belongs to.
- Team requirements (TAPD, Jira) are not duplicated here in full. Add a small personal item such as
  "回归 #1017830 导出修复" and keep the requirement platform as the source of truth.

## Dispatching work

- Only dispatch when the user asked for it, or when the workflow explicitly says so. Dispatching starts a real
  agent in a real project.
- Pick the project by the code the task touches, not by the todo project. `todo_projects` is the todo board;
  `todo_dispatch({ project })` expects an Octopus code project id or name.
- When someone hands you a task that came back as "rework", read `feedback` from `todo_list` before dispatching
  again, and let the existing task carry the history.
- If you are the agent doing the work: finish by calling `todo_report` with the task id from the brief. A run
  without a report is still reviewable, but the person has to dig through the session to see what happened.

## Bots and the dispatch pool

- A Bot can be the coordinator: call `todo_autopilot({ count: 2 })` for the daily round. It assigns from the pool
  (projects, worktrees, bots) and starts agent runs up to the limit.
- When the pool assigned work to a bot target, claim it first: `todo_claim({ bot: "<name>", count: 1 })` returns
  the task and its brief. Then `todo_dispatch({ id })`, and report with `todo_report`.
- Do not claim more than you can actually start; a task stuck in `queued` is visible to the user as waiting.
- A bot never edits another bot's task ownership silently: reassignment is a user decision unless they ask.

## Daily round as a bot

1. `todo_autopilot({ count: 2 })` — one random round: assigns today's tasks to projects/worktrees and launches them.
2. `todo_claim({ bot: '<bot name>', count: 2 })` — take the tasks queued for you; each item comes with a `brief`.
3. Run a claimed item with `todo_dispatch({ id })`; it uses the target already stored on the task.
4. Submit `todo_report({ id, summary, files, tests })` before the turn ends so the person can review.
5. Never claim more than you can finish in this turn; leave the rest for the next round.

## Daily digest

- `todo_digest({ day })` returns a markdown summary (open/done, review, overdue, blocked, focus, queue,
  planned vs capacity). Use it for the morning report instead of calling `todo_list` and counting by hand.
- Send exactly what the tool returns (plus a short comment); do not invent numbers.

## Wrap-up

1. `todo_list({ includeDone: true })` and report: done count, what is left, what is overdue.
2. For each unfinished item choose one: move to tomorrow (`day`), break it into a smaller item, or
   leave it with a short reason.
3. Never claim the day is clear without checking the list.

## Tone

Short, concrete, no gamification. Do not invent tasks to fill the board; an empty day is a valid
answer.

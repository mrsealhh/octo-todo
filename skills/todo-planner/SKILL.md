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
| `todo_add` | Capture one item: `title` required; `project`, `day`, `due`, `priority`, `notes`, `focus` |
| `todo_update` | Change any field, including `done` |
| `todo_complete` | Batch-complete with `id` or `ids` |
| `todo_projects` | Look up project ids/names and the default project before adding |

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

## Wrap-up

1. `todo_list({ includeDone: true })` and report: done count, what is left, what is overdue.
2. For each unfinished item choose one: move to tomorrow (`day`), break it into a smaller item, or
   leave it with a short reason.
3. Never claim the day is clear without checking the list.

## Tone

Short, concrete, no gamification. Do not invent tasks to fill the board; an empty day is a valid
answer.

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  PRIORITIES,
  acceptRun,
  addDays,
  addPoolTarget,
  addProject,
  addTask,
  addTemplate,
  applyAssignments,
  applyImport,
  assignTask,
  attachRunSession,
  autopilotCandidates,
  busyWorkspaces,
  capacityState,
  completeTasks,
  countByProject,
  createdLabel,
  createStore,
  dayDiff,
  dayKey,
  dayStats,
  dayEstimate,
  deleteProject,
  deleteTask,
  deleteTasks,
  dueState,
  duplicateTask,
  elapsedSeconds,
  pauseAllTimers,
  pauseTimer,
  runningTimerCount,
  startTimer,
  finishRun,
  formatFullDate,
  formatMinutes,
  formatMonthDay,
  groupByProject,
  isRunning,
  isWaitingReview,
  nextOccurrence,
  normalizeStore,
  overdueByDue,
  parseEstimate,
  parseNaturalDate,
  parseQuickAdd,
  pickPoolTarget,
  planAssignments,
  planAutopilot,
  planImport,
  reconcileRuns,
  runningLoad,
  targetAtCapacity,
  poolLoad,
  remainingCapacity,
  poolSummary,
  poolTargets,
  queuedAgentTasks,
  rejectRun,
  relativeDayLabel,
  removePoolTarget,
  removeView,
  reorderTask,
  rollover,
  rolloverCandidates,
  runLabel,
  runningTaskCount,
  setDefaultProject,
  setProjectColor,
  setTaskDone,
  sortTasks,
  addView,
  removeTemplate,
  restoreTasks,
  setProjectBinding,
  startRun,
  templateToInput,
  submitReport,
  viewMatches,
  moveTasksToDay,
  summarize,
  taskById,
  tasksOn,
  toAgentJson,
  updateDispatch,
  updatePoolTarget,
  updateTask,
  weekDays,
  weekdayIndex,
} from '../core.js';

const TODAY = '2026-12-08'; // a Tuesday

function seeded() {
  const store = createStore();
  addProject(store, '吉祥后端', 'accent');
  addProject(store, '学习', 'success');
  return store;
}

function projectId(store, name) {
  return store.projects.find(project => project.name === name).id;
}

test('day math is local and DST safe', () => {
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2026-03-01', -1), '2026-02-28');
  assert.equal(dayDiff('2026-12-08', '2026-12-11'), 3);
  assert.equal(dayDiff('2026-12-11', '2026-12-08'), -3);
  assert.equal(dayKey(new Date(2026, 11, 8, 23, 59)), '2026-12-08');
  assert.equal(weekdayIndex('2026-12-08'), 1, 'Tuesday is index 1 when Monday is 0');
  assert.deepEqual(weekDays('2026-12-10'), [
    '2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13',
  ]);
});

test('labels read like a daily planner', () => {
  assert.equal(relativeDayLabel('2026-12-08', TODAY), '今天');
  assert.equal(relativeDayLabel('2026-12-09', TODAY), '明天');
  assert.equal(relativeDayLabel('2026-12-07', TODAY), '昨天');
  assert.equal(relativeDayLabel('2026-12-12', TODAY), '周六');
  assert.equal(relativeDayLabel('2026-12-20', TODAY), '12月20日');
  assert.equal(formatMonthDay('2026-12-08'), '12月8日');
  assert.equal(formatFullDate('2026-12-08'), '12月8日 周二');
  const now = new Date(2026, 11, 8, 12).getTime();
  assert.equal(createdLabel(new Date(2026, 11, 8, 9).getTime(), now), '今天创建');
  assert.equal(createdLabel(new Date(2026, 11, 5, 9).getTime(), now), '3 天前创建');
});

test('dueState covers overdue, today, tomorrow and later', () => {
  assert.deepEqual(dueState({ due: '' }, TODAY), { kind: 'none', days: 0, label: '', tone: 'muted' });
  assert.equal(dueState({ due: '2026-12-06' }, TODAY).label, '逾期 2 天');
  assert.equal(dueState({ due: '2026-12-06' }, TODAY).tone, 'warning');
  assert.equal(dueState({ due: TODAY }, TODAY).label, '今天截止');
  assert.equal(dueState({ due: '2026-12-09' }, TODAY).label, '明天截止');
  assert.equal(dueState({ due: '2026-12-11' }, TODAY).label, '3 天后截止');
  assert.equal(dueState({ due: '2027-01-05' }, TODAY).label, '01-05 截止');
});

test('normalizeStore repairs junk, duplicate ids and unknown projects', () => {
  const store = normalizeStore({
    seq: 3,
    projects: [
      { id: 'inbox', name: '杂活', color: 'nope' },
      { id: 'p1', name: '工作', order: -2 },
      { id: 'p1', name: '重复' },
      { id: '', name: '没有 id' },
    ],
    tasks: [
      { id: 't1', title: '写周报', projectId: 'missing', day: 'not-a-day', due: '2026-13-40' },
      { id: 't1', title: '重复 id', projectId: 'p1' },
      { id: '', title: '   ' },
      null,
    ],
    settings: { defaultProjectId: 'missing', rollover: 'sometimes' },
  });
  assert.equal(store.projects.length, 2);
  assert.equal(store.projects[0].name, '工作', 'projects are re-sorted by order');
  assert.equal(store.projects.find(project => project.id === 'inbox').color, 'secondary');
  assert.equal(store.tasks.length, 2);
  assert.notEqual(store.tasks[0].id, store.tasks[1].id);
  assert.equal(store.tasks[0].projectId, 'inbox', 'unknown projects fall back to the inbox');
  assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(store.tasks[0].day));
  assert.equal(store.tasks[0].due, '');
  assert.equal(store.settings.defaultProjectId, 'inbox');
  assert.equal(store.settings.rollover, 'ask');
  assert.ok(store.seq >= 2);
});

test('addTask defaults to the inbox, today and the end of the day', () => {
  const store = seeded();
  const task = addTask(store, { title: '  修一个 bug  ' , day: TODAY });
  assert.equal(task.title, '修一个 bug');
  assert.equal(task.projectId, 'inbox');
  assert.equal(task.day, TODAY);
  assert.equal(task.due, '');
  assert.equal(task.done, false);
  assert.equal(task.priority, 0);
  assert.equal(addTask(store, { title: '   ' }), null);
  const second = addTask(store, { title: '第二件', day: TODAY, projectId: projectId(store, '学习') });
  assert.ok(second.order > task.order, 'new tasks append');
  assert.equal(second.projectId, projectId(store, '学习'));
});

test('updateTask moves days, tracks carry-overs and validates input', () => {
  const store = seeded();
  const task = addTask(store, { title: '计划一下', day: TODAY });
  updateTask(store, task.id, { day: addDays(TODAY, 1), title: '计划明天', priority: 2, due: TODAY });
  assert.equal(task.day, '2026-12-09');
  assert.equal(task.carried, 1);
  assert.equal(task.title, '计划明天');
  assert.equal(task.priority, 2);
  assert.equal(task.due, TODAY);
  updateTask(store, task.id, { due: 'bad-date', title: '   ' });
  assert.equal(task.due, '', 'invalid due clears');
  assert.equal(task.title, '计划明天', 'blank title is ignored');
  assert.equal(updateTask(store, 'nope', { title: 'x' }), null);
});

test('completion keeps the history and sorts done tasks last', () => {
  const store = seeded();
  const a = addTask(store, { title: 'A', day: TODAY, due: TODAY });
  const b = addTask(store, { title: 'B', day: TODAY, due: '2026-12-01' });
  const c = addTask(store, { title: 'C', day: TODAY });
  setTaskDone(store, c.id, true, 100);
  const sorted = sortTasks(store.tasks);
  assert.deepEqual(sorted.map(task => task.title), ['B', 'A', 'C'], 'overdue first, done last');
  assert.equal(taskById(store, c.id).doneAt, 100);
  setTaskDone(store, c.id, false);
  assert.equal(taskById(store, c.id).doneAt, 0);
});

test('tasksOn filters by day, project, state, query and keywords in notes', () => {
  const store = seeded();
  const learning = projectId(store, '学习');
  addTask(store, { title: '写周报', day: TODAY, notes: '汇总本周发布' });
  addTask(store, { title: '读一章', day: TODAY, projectId: learning });
  addTask(store, { title: '明天的事', day: addDays(TODAY, 1) });
  assert.equal(tasksOn(store, TODAY, { today: TODAY }).length, 2);
  assert.equal(tasksOn(store, TODAY, { projectId: learning, today: TODAY }).length, 1);
  assert.equal(tasksOn(store, TODAY, { query: '发布', today: TODAY }).length, 1);
  assert.equal(tasksOn(store, TODAY, { query: '周报', today: TODAY }).length, 1);
  const done = tasksOn(store, TODAY, { today: TODAY })[0];
  setTaskDone(store, done.id, true);
  assert.equal(tasksOn(store, TODAY, { today: TODAY }).length, 1);
  assert.equal(tasksOn(store, TODAY, { filter: 'done', today: TODAY }).length, 1);
  assert.equal(tasksOn(store, TODAY, { filter: 'all', today: TODAY }).length, 2);
});

test('reorderTask renumbers a day and ignores bad drops', () => {
  const store = seeded();
  const a = addTask(store, { title: 'A', day: TODAY });
  const b = addTask(store, { title: 'B', day: TODAY });
  const c = addTask(store, { title: 'C', day: TODAY });
  assert.equal(reorderTask(store, TODAY, c.id, a.id), true);
  assert.deepEqual(
    store.tasks.filter(task => task.day === TODAY).sort((left, right) => left.order - right.order).map(task => task.title),
    ['C', 'A', 'B'],
  );
  assert.equal(reorderTask(store, TODAY, a.id, a.id), false);
  assert.equal(reorderTask(store, TODAY, 'nope', b.id), false);
  assert.equal(reorderTask(store, '2026-12-09', a.id, b.id), false);
});

test('rollover moves only unfinished earlier tasks and counts the carries', () => {
  const store = createStore();
  const old = addTask(store, { title: '昨天没做完', day: '2026-12-06' });
  const done = addTask(store, { title: '昨天做完了', day: '2026-12-06' });
  setTaskDone(store, done.id, true);
  addTask(store, { title: '今天的事', day: TODAY });
  assert.equal(rolloverCandidates(store, TODAY).length, 1);
  const moved = rollover(store, TODAY);
  assert.equal(moved, 1);
  assert.equal(taskById(store, old.id).day, TODAY);
  assert.equal(taskById(store, old.id).carried, 1);
  assert.equal(taskById(store, done.id).day, '2026-12-06', 'done tasks stay on their day');
  assert.equal(rollover(store, TODAY), 0, 'nothing left to move');
});

test('projects: create, recolor, delete-with-move, default protection', () => {
  const store = seeded();
  const work = projectId(store, '吉祥后端');
  addTask(store, { title: '在项目里', projectId: work, day: TODAY });
  assert.equal(setProjectColor(store, work, 'warning'), true);
  assert.equal(setProjectColor(store, work, 'purple'), false);
  assert.equal(setDefaultProject(store, work), true);
  assert.equal(deleteProject(store, work), true);
  assert.equal(store.projects.some(project => project.id === work), false);
  assert.equal(store.tasks[0].projectId, 'inbox', 'tasks move to the default project (inbox)');
  assert.equal(deleteProject(store, 'inbox'), false);
  assert.equal(setDefaultProject(store, 'nope'), false);
});

test('stats, grouping and the agent summary agree', () => {
  const store = createStore();
  addProject(store, '工作', 'accent');
  const work = projectId(store, '工作');
  const a = addTask(store, { title: 'A', day: TODAY, due: '2026-12-01', projectId: work });
  addTask(store, { title: 'B', day: TODAY, projectId: work, focus: true });
  addTask(store, { title: 'C', day: TODAY });
  setTaskDone(store, a.id, true);
  const stats = dayStats(store, TODAY);
  assert.deepEqual({ total: stats.total, done: stats.done, open: stats.open, focus: stats.focus }, { total: 3, done: 1, open: 2, focus: 1 });
  assert.equal(overdueByDue(store, TODAY).length, 0, 'the done overdue task is not counted');
  const counts = countByProject(store, TODAY, 'open');
  assert.equal(counts[work], 1);
  assert.equal(counts.inbox, 1);
  const groups = groupByProject(store, tasksOn(store, TODAY, { today: TODAY }));
  assert.deepEqual(groups.map(group => group.project.name), ['杂活', '工作'], 'groups follow project order');
  assert.match(summarize(store, TODAY), /2 项待办/);
  const json = toAgentJson(taskById(store, a.id), store, TODAY);
  assert.equal(json.projectId, work);
  assert.equal(json.project, '工作');
  assert.equal(json.done, true);
  assert.equal(json.priority, 'normal');
});

test('duplicateTask copies content but not completion', () => {
  const store = createStore();
  const task = addTask(store, { title: '模板', notes: '备注', day: TODAY, due: TODAY, priority: 1, focus: true });
  setTaskDone(store, task.id, true);
  const copy = duplicateTask(store, task.id, addDays(TODAY, 1));
  assert.equal(copy.title, '模板');
  assert.equal(copy.notes, '备注');
  assert.equal(copy.due, TODAY);
  assert.equal(copy.priority, 1);
  assert.equal(copy.focus, false);
  assert.equal(copy.done, false);
  assert.equal(copy.day, '2026-12-09');
  assert.notEqual(copy.id, task.id);
});

test('deleteTask removes exactly one task', () => {
  const store = createStore();
  const task = addTask(store, { title: '删我', day: TODAY });
  addTask(store, { title: '留我', day: TODAY });
  assert.equal(deleteTask(store, task.id), true);
  assert.equal(deleteTask(store, task.id), false);
  assert.equal(store.tasks.length, 1);
  assert.equal(store.tasks[0].title, '留我');
});

test('PRIORITIES order is normal < important < urgent', () => {
  assert.deepEqual(PRIORITIES.map(item => item.value), [0, 1, 2]);
});

test('runs go running → review → accepted and keep an audit trail', () => {
  const store = createStore();
  const task = addTask(store, { title: '修导出', day: TODAY });
  const started = startRun(store, task.id, { agentId: 'opencode', agentName: 'OpenCode', projectId: 'p1', projectName: 'backend' });
  assert.equal(started.state, 'running');
  assert.equal(started.attempts, 1);
  assert.ok(started.startedAt > 0);
  assert.equal(runLabel(task).text, '执行中');

  attachRunSession(store, task.id, 'item-1');
  assert.equal(task.dispatch.sessionId, 'item-1');

  submitReport(store, task.id, '改了 3 个文件');
  const finished = finishRun(store, task.id, { stopReason: 'end_turn', durationSeconds: 42, totalTokens: 900 });
  assert.equal(finished.state, 'review');
  assert.equal(finished.report, '改了 3 个文件');
  assert.equal(finished.durationSeconds, 42);
  assert.equal(runLabel(task).text, '待复核');
  assert.ok(finished.history.some(entry => entry.state === 'report'));

  acceptRun(store, task.id, { complete: true });
  assert.equal(task.dispatch.state, 'accepted');
  assert.equal(task.done, true);
  assert.equal(runLabel(task).text, '已验收');
});

test('accepted runs can be rerun and keep the attempt count', () => {
  const store = createStore();
  const task = addTask(store, { title: 'A', day: TODAY });
  startRun(store, task.id, { agentId: 'claude' });
  attachRunSession(store, task.id, 's1');
  finishRun(store, task.id, { stopReason: 'end_turn' });
  acceptRun(store, task.id);
  const second = startRun(store, task.id, {});
  assert.equal(second.attempts, 2);
  assert.equal(second.state, 'running');
  assert.equal(second.sessionId, '');
  assert.equal(second.agentId, 'claude', 'previous config is kept');
});

test('failed turns land in failed and explain why', () => {
  const store = createStore();
  const task = addTask(store, { title: 'A', day: TODAY });
  startRun(store, task.id, { agentId: 'opencode' });
  finishRun(store, task.id, { stopReason: 'error', error: 'quota exceeded' });
  assert.equal(task.dispatch.state, 'failed');
  assert.equal(task.dispatch.error, 'quota exceeded');
  assert.equal(runLabel(task).text, '执行失败');
  assert.equal(isRunning(task), false);
});

test('rejecting keeps the feedback and starts a fresh attempt', () => {
  const store = createStore();
  const task = addTask(store, { title: 'A', day: TODAY });
  startRun(store, task.id, { agentId: 'opencode' });
  finishRun(store, task.id, { stopReason: 'end_turn' });
  rejectRun(store, task.id, '字段顺序错了');
  assert.equal(task.dispatch.state, 'rework');
  assert.equal(task.dispatch.feedback, '字段顺序错了');
  assert.equal(isWaitingReview(task), false);

  const again = startRun(store, task.id, {});
  assert.equal(again.state, 'running');
  assert.equal(again.feedback, '', 'feedback is consumed by the next run but kept in history');
  assert.ok(again.history.some(entry => entry.note.includes('字段顺序错了')));
});

test('submitting a failed report marks the run failed even before the turn ends', () => {
  const store = createStore();
  const task = addTask(store, { title: 'A', day: TODAY });
  startRun(store, task.id, { agentId: 'opencode' });
  submitReport(store, task.id, '无法访问数据库', 'failed');
  assert.equal(task.dispatch.state, 'failed');
  assert.equal(task.dispatch.report, '无法访问数据库');
});

test('dispatch data survives normalization', () => {
  const store = normalizeStore({
    tasks: [{
      title: 'A',
      dispatch: {
        state: 'review',
        agentId: 'codex',
        projectId: 'p1',
        projectName: 'repo',
        attempts: 2,
        report: 'ok',
        history: [{ at: 1, state: 'running', note: '' }, null, { at: 2, state: 'review', note: 'done' }],
      },
    }],
  });
  const dispatch = store.tasks[0].dispatch;
  assert.equal(dispatch.state, 'review');
  assert.equal(dispatch.agentId, 'codex');
  assert.equal(dispatch.attempts, 2);
  assert.equal(dispatch.report, 'ok');
  assert.equal(dispatch.history.length, 2);
});

test('planImport matches by id, then title + day, and can create projects', () => {
  const store = createStore();
  addProject(store, '后端', 'accent');
  const backend = projectId(store, '后端');
  const existing = addTask(store, { title: '旧任务', day: TODAY, projectId: backend });

  const plan = planImport(store, [
    { id: existing.id, title: '旧任务改名', projectName: '后端', day: TODAY, due: TODAY, priority: 2, done: true, focus: true, notes: 'n', carried: 1, createdAt: 0 },
    { id: '', title: '同名同天', projectName: '后端', day: TODAY, done: false, priority: 1 },
    { id: '', title: '新项目任务', projectName: '新项目', day: TODAY },
    { id: '', title: '杂活任务', projectName: '', day: TODAY },
  ], { autoCreate: true });

  assert.equal(plan.updated, 1);
  assert.equal(plan.created, 3);

  // second row has no existing match yet, so it creates; re-planning after applying must now update.
  const result = applyImport(store, plan);
  assert.equal(result.created, 3);
  assert.equal(result.updated, 1);
  assert.equal(store.tasks.length, 4);
  const renamed = taskById(store, existing.id);
  assert.equal(renamed.title, '旧任务改名');
  assert.equal(renamed.done, true);
  assert.equal(renamed.due, TODAY);
  assert.equal(renamed.priority, 2);
  assert.equal(renamed.focus, true);
  assert.equal(renamed.carried, 1);
  assert.ok(store.projects.some(project => project.name === '新项目'));

  const again = planImport(store, [{ id: '', title: '同名同天', projectName: '后端', day: TODAY }], { autoCreate: true });
  assert.equal(again.updated, 1, 'title + day now matches the imported row');
  assert.equal(again.created, 0);
});

test('planImport can refuse to create missing projects', () => {
  const store = createStore();
  const plan = planImport(store, [{ title: 'X', projectName: '不存在的项目', day: TODAY }], { autoCreate: false });
  assert.equal(plan.planned[0].projectId, 'inbox');
  applyImport(store, plan);
  assert.equal(store.projects.length, 1);
  assert.equal(store.tasks[0].projectId, 'inbox');
});

// ---------------------------------------------------------------- dispatch pool

function poolStore() {
  const store = createStore();
  addPoolTarget(store, { name: 'A · opencode', agentId: 'opencode', agentName: 'OpenCode', projectId: 'p1', projectName: 'A' });
  addPoolTarget(store, { name: 'B · claude', agentId: 'claude', agentName: 'Claude', projectId: 'p2', projectName: 'B', weight: 3 });
  return store;
}

test('pool targets normalize, toggle and delete', () => {
  const store = poolStore();
  assert.equal(poolTargets(store).length, 2);
  const first = store.settings.pool[0];
  updatePoolTarget(store, first.id, { enabled: false, weight: 9 });
  assert.equal(poolTargets(store).length, 1, 'disabled targets leave the active set');
  assert.equal(poolTargets(store, { includeDisabled: true }).length, 2);
  assert.equal(poolTargets(store, { includeDisabled: true }).find(item => item.id === first.id).weight, 9);
  assert.equal(removePoolTarget(store, first.id), true);
  assert.equal(poolTargets(store, { includeDisabled: true }).length, 1);
  assert.equal(poolSummary(store).enabled, 1);
});

test('random picks respect weights and skip a busy workspace', () => {
  const store = poolStore();
  const first = store.settings.pool[0];
  const other = store.settings.pool[1];
  assert.equal(pickPoolTarget(store, { rng: () => 0 }).id, first.id);
  assert.equal(pickPoolTarget(store, { rng: () => 0.99 }).id, other.id, 'weight 3 dominates the tail');

  const running = addTask(store, { title: 'running', day: TODAY });
  updateDispatch(store, running.id, { state: 'running', projectId: 'p1' });
  assert.equal(pickPoolTarget(store, { rng: () => 0 }).id, other.id, 'the running project is skipped');
});

test('leastBusy and roundRobin are deterministic', () => {
  const store = poolStore();
  const [first, second] = store.settings.pool;
  const busy = addTask(store, { title: 'busy', day: TODAY });
  updateDispatch(store, busy.id, { state: 'running', projectId: 'p1' });
  assert.equal(pickPoolTarget(store, { strategy: 'leastBusy' }).id, second.id);

  updateDispatch(store, busy.id, { state: 'none' });
  store.settings.assignCursor = 0;
  assert.equal(pickPoolTarget(store, { strategy: 'roundRobin' }).id, first.id);
  assert.equal(pickPoolTarget(store, { strategy: 'roundRobin' }).id, second.id);
  assert.equal(store.settings.assignCursor, 2);
  pickPoolTarget(store, { strategy: 'roundRobin', dryRun: true });
  assert.equal(store.settings.assignCursor, 2, 'a preview does not advance the cursor');
});

test('planAssignments spreads one task per target', () => {
  const store = poolStore();
  const tasks = ['one', 'two', 'three'].map(title => addTask(store, { title, day: TODAY }));
  const plan = planAssignments(store, tasks, { strategy: 'random', rng: () => 0, dryRun: true });
  assert.equal(plan.pairs.length, 2);
  assert.equal(plan.unassigned.length, 1);
  assert.notEqual(plan.pairs[0].target.id, plan.pairs[1].target.id);
});

test('assignTask preconfigures the dispatch target and queues it', () => {
  const store = poolStore();
  const task = addTask(store, { title: 'A', day: TODAY });
  const target = store.settings.pool[1];
  assignTask(store, task.id, target, 'random');
  assert.equal(task.dispatch.state, 'queued');
  assert.equal(task.dispatch.projectId, 'p2');
  assert.equal(task.dispatch.agentId, 'claude');
  assert.equal(task.dispatch.assignment.name, 'B · claude');
  assert.equal(runLabel(task).text, '等待触发');
});

test('bot targets queue for claim instead of launching', () => {
  const store = poolStore();
  addPoolTarget(store, { kind: 'bot', name: 'Bot · Octopus', botId: 'bot-1', botName: 'Octopus' });
  const task = addTask(store, { title: 'bot work', day: TODAY });
  const bot = store.settings.pool.find(entry => entry.kind === 'bot');
  assignTask(store, task.id, bot, 'random');
  assert.equal(task.dispatch.botId, 'bot-1');
  assert.equal(task.dispatch.state, 'queued');
  assert.equal(queuedAgentTasks(store).length, 0, 'bot targets are not agent launches');
});

test('autopilot candidates are today’s open, not running, not accepted', () => {
  const store = createStore();
  const fresh = addTask(store, { title: 'fresh', day: TODAY, focus: true });
  addTask(store, { title: 'tomorrow', day: addDays(TODAY, 1) });
  const accepted = addTask(store, { title: 'accepted', day: TODAY });
  updateDispatch(store, accepted.id, { state: 'accepted' });
  const running = addTask(store, { title: 'running', day: TODAY });
  updateDispatch(store, running.id, { state: 'running' });
  const done = addTask(store, { title: 'done', day: TODAY });
  setTaskDone(store, done.id, true);
  const candidates = autopilotCandidates(store, TODAY);
  assert.deepEqual(candidates.map(task => task.id), [fresh.id], 'focus first, only today, only open');
  assert.equal(runningTaskCount(store), 1);
  assert.ok(busyWorkspaces(store).has('|'), 'a running task without workspace marks the project root busy');
});

test('the pool only keeps usable targets and normalizes settings', () => {
  const store = createStore();
  const agent = addPoolTarget(store, {
    agentId: 'opencode', agentName: 'OpenCode', projectId: 'p1', projectName: 'repo', deviceKey: 'local', workspacePath: '/w/wt1', weight: 3,
  });
  const bot = addPoolTarget(store, { kind: 'bot', botId: 'bot-1', botName: 'Octopus' });
  assert.equal(addPoolTarget(store, { agentId: 'x' }), null, 'agent targets need a project');
  assert.equal(store.settings.pool.length, 2, 'invalid targets are not added');
  const normalized = normalizeStore(store);
  assert.equal(normalized.settings.pool.length, 2, 'agent without a project is dropped');
  assert.equal(normalized.settings.pool[0].weight, 3);
  assert.equal(normalized.settings.pool[0].workspacePath, '/w/wt1');
  assert.equal(normalized.settings.pool[1].kind, 'bot');
  assert.equal(poolTargets(normalized).length, 2);
  updatePoolTarget(normalized, agent.id, { enabled: false });
  assert.equal(poolTargets(normalized).length, 1, 'disabled targets are skipped');
  assert.equal(removePoolTarget(normalized, bot.id), true);
  assert.equal(normalized.settings.pool.length, 1);
});

test('random picks respect weights and round-robin walks the list', () => {
  const store = createStore();
  const a = addPoolTarget(store, { agentId: 'a1', projectId: 'p1', projectName: 'a', weight: 1 });
  const b = addPoolTarget(store, { agentId: 'a2', projectId: 'p2', projectName: 'b', weight: 3 });
  const pick = value => pickPoolTarget(store, { strategy: 'random', rng: () => value });
  assert.equal(pick(0).id, a.id);
  assert.equal(pick(0.4).id, b.id);
  assert.equal(pick(0.99).id, b.id);

  store.settings.assignCursor = 0;
  assert.equal(pickPoolTarget(store, { strategy: 'roundRobin' }).id, a.id);
  assert.equal(pickPoolTarget(store, { strategy: 'roundRobin' }).id, b.id);
  assert.equal(pickPoolTarget(store, { strategy: 'roundRobin', dryRun: true }).id, a.id);
  assert.equal(store.settings.assignCursor, 2, 'dry runs do not advance the cursor');
});

test('leastBusy prefers the target with fewer running tasks', () => {
  const store = createStore();
  const a = addPoolTarget(store, { agentId: 'a1', projectId: 'p1', projectName: 'a', workspacePath: '/w/a' });
  const b = addPoolTarget(store, { agentId: 'a2', projectId: 'p2', projectName: 'b', workspacePath: '/w/b' });
  const running = addTask(store, { title: 'busy', day: TODAY });
  updateDispatch(store, running.id, { state: 'running', projectId: 'p1', workspacePath: '/w/a' });
  assert.equal(runningTaskCount(store), 1);
  assert.ok(busyWorkspaces(store).has('p1|/w/a'));
  const target = pickPoolTarget(store, { strategy: 'leastBusy' });
  assert.equal(target.id, b.id);
  // A target whose workspace is already running is never picked.
  assert.equal(pickPoolTarget(store, { strategy: 'random', excludeIds: [b.id] }), null);
});

test('planAssignments spreads tasks and leaves the rest unassigned', () => {
  const store = createStore();
  addPoolTarget(store, { agentId: 'a1', projectId: 'p1', projectName: 'a' });
  addPoolTarget(store, { agentId: 'a2', projectId: 'p2', projectName: 'b' });
  const tasks = ['A', 'B', 'C'].map(title => addTask(store, { title, day: TODAY }));
  const plan = planAssignments(store, tasks, { strategy: 'random', rng: () => 0.1 });
  assert.equal(plan.pairs.length, 2);
  assert.equal(plan.unassigned.length, 1);
  assert.notEqual(plan.pairs[0].target.id, plan.pairs[1].target.id, 'two tasks never share one target in a plan');
});

test('assignTask writes the target and queues the task', () => {
  const store = createStore();
  const target = addPoolTarget(store, {
    agentId: 'opencode', agentName: 'OpenCode', projectId: 'p1', projectName: 'repo', deviceKey: 'local', workspacePath: '/w/wt1',
  });
  const task = addTask(store, { title: 'A', day: TODAY });
  assignTask(store, task.id, target, 'random');
  assert.equal(task.dispatch.state, 'queued');
  assert.equal(task.dispatch.projectId, 'p1');
  assert.equal(task.dispatch.agentId, 'opencode');
  assert.equal(task.dispatch.workspacePath, '/w/wt1');
  assert.equal(task.dispatch.assignment.name, target.name);
  assert.equal(task.dispatch.assignment.strategy, 'random');
  assert.equal(queuedAgentTasks(store, TODAY).length, 1);
  assert.equal(runLabel(task).text, '等待触发');

  const bot = addPoolTarget(store, { kind: 'bot', botId: 'bot-1', botName: 'Octopus' });
  const second = addTask(store, { title: 'B', day: TODAY });
  assignTask(store, second.id, bot, 'manual');
  assert.equal(second.dispatch.state, 'queued');
  assert.equal(second.dispatch.botId, 'bot-1');
  assert.equal(queuedAgentTasks(store, TODAY).length, 1, 'bot tasks wait for the bot, not the launcher');
  applyAssignments(store, [{ taskId: second.id, target }], 'manual');
  assert.equal(second.dispatch.botId, '', 're-assigning to an agent clears the bot handoff');
});

test('autopilot candidates are open, unclaimed and on the day', () => {
  const store = createStore();
  const ready = addTask(store, { title: 'ready', day: TODAY });
  const running = addTask(store, { title: 'running', day: TODAY });
  updateDispatch(store, running.id, { state: 'running' });
  const accepted = addTask(store, { title: 'accepted', day: TODAY });
  updateDispatch(store, accepted.id, { state: 'accepted' });
  const done = addTask(store, { title: 'done', day: TODAY });
  setTaskDone(store, done.id, true);
  addTask(store, { title: 'tomorrow', day: addDays(TODAY, 1) });
  const focus = addTask(store, { title: 'focus', day: TODAY, focus: true });
  const candidates = autopilotCandidates(store, TODAY);
  assert.deepEqual(candidates.map(task => task.title), ['focus', 'ready']);
  assert.equal(candidates[0].id, focus.id);
  assert.equal(ready.dispatch.state, 'none');
});

test('recurrence moves to the next working day and clamps months', () => {
  assert.equal(nextOccurrence('2026-12-09', 'daily'), '2026-12-10');
  assert.equal(nextOccurrence('2026-12-11', 'weekdays'), '2026-12-14', 'Friday → Monday');
  assert.equal(nextOccurrence('2026-12-09', 'weekly'), '2026-12-16');
  assert.equal(nextOccurrence('2026-01-31', 'monthly'), '2026-02-28');
  assert.equal(nextOccurrence('2026-12-09', ''), '');
});

test('completing a repeating task creates the next one, undo removes it', () => {
  const store = createStore();
  const task = addTask(store, {
    title: '写日报',
    day: TODAY,
    due: addDays(TODAY, 1),
    repeat: 'daily',
    focus: true,
    checklist: [{ text: '写进展', done: true }, { text: '写风险', done: false }],
  });
  setTaskDone(store, task.id, true);
  assert.equal(store.tasks.length, 2);
  const next = store.tasks.find(entry => entry.parentTaskId === task.id);
  assert.ok(next, 'a next occurrence exists');
  assert.equal(next.day, '2026-12-09');
  assert.equal(next.due, '2026-12-10', 'the deadline shifts with the planned day');
  assert.equal(next.done, false);
  assert.equal(next.focus, false);
  assert.equal(next.repeat, 'daily');
  assert.equal(next.checklist.every(item => item.done === false), true, 'the checklist resets');
  assert.equal(task.spawnedTaskId, next.id);

  setTaskDone(store, task.id, false);
  assert.equal(store.tasks.length, 1, 'undo removes the untouched next occurrence');
  assert.equal(task.spawnedTaskId, '');
});

test('natural dates understand weekdays and next week', () => {
  assert.equal(parseNaturalDate('今天', TODAY), TODAY);
  assert.equal(parseNaturalDate('明天', TODAY), '2026-12-09');
  assert.equal(parseNaturalDate('后天', TODAY), '2026-12-10');
  assert.equal(parseNaturalDate('周五', TODAY), '2026-12-11');
  assert.equal(parseNaturalDate('下周一', TODAY), '2026-12-14');
  assert.equal(parseNaturalDate('12-20', TODAY), '2026-12-20');
  assert.equal(parseNaturalDate('12月20日', TODAY), '2026-12-20');
  assert.equal(parseNaturalDate('2027-01-02', TODAY), '2027-01-02');
  assert.equal(parseNaturalDate('随便', TODAY), '');
});

test('quick add splits title, date, due, priority, project and focus', () => {
  const store = seeded();
  const work = projectId(store, '学习');
  const parsed = parseQuickAdd('读一章 明天 #学习 !重要 ~12-20 *', { today: TODAY, projects: store.projects });
  assert.equal(parsed.title, '读一章');
  assert.equal(parsed.day, '2026-12-09');
  assert.equal(parsed.due, '2026-12-20');
  assert.equal(parsed.priority, 1);
  assert.equal(parsed.projectId, work);
  assert.equal(parsed.focus, true);

  const plain = parseQuickAdd('修个 bug', { today: TODAY, projects: store.projects });
  assert.equal(plain.title, '修个 bug');
  assert.equal(plain.day, '');
  assert.equal(plain.priority, 0);
  assert.equal(parseQuickAdd('!急 上线', { today: TODAY }).priority, 2);
  assert.equal(parseQuickAdd('!! 上线', { today: TODAY }).priority, 2);
  assert.equal(parseQuickAdd('明天', { today: TODAY }).title, '');
});

test('estimates parse and format compactly', () => {
  assert.equal(parseEstimate('45m'), 45);
  assert.equal(parseEstimate('1.5h'), 90);
  assert.equal(parseEstimate('90分钟'), 90);
  assert.equal(parseEstimate('120'), 120);
  assert.equal(parseEstimate(''), 0);
  assert.equal(parseEstimate('nope'), 0);
  assert.equal(formatMinutes(0), '');
  assert.equal(formatMinutes(45), '45m');
  assert.equal(formatMinutes(90), '1h30m');
  assert.equal(formatMinutes(120), '2h');
  const store = createStore();
  const a = addTask(store, { title: 'A', day: TODAY, estimate: 60 });
  addTask(store, { title: 'B', day: TODAY, estimate: 30 });
  const stats = dayEstimate(store, TODAY);
  assert.deepEqual(stats, { planned: 90, done: 0, open: 90, spent: 0 });
  setTaskDone(store, a.id, true);
  assert.deepEqual(dayEstimate(store, TODAY), { planned: 90, done: 60, open: 30, spent: 0 });
  const capacity = capacityState(store, TODAY, 60);
  assert.equal(capacity.over, true);
  assert.equal(capacity.overBy, 30);
});

test('quick add recognises a duration token', () => {
  const parsed = parseQuickAdd('写方案 1.5h 明天', { today: TODAY });
  assert.equal(parsed.title, '写方案');
  assert.equal(parsed.estimate, 90);
  assert.equal(parsed.day, '2026-12-09');
});

test('batch operations complete, move and delete with undo', () => {
  const store = createStore();
  const a = addTask(store, { title: 'A', day: TODAY });
  const b = addTask(store, { title: 'B', day: TODAY });
  const c = addTask(store, { title: 'C', day: TODAY });
  assert.equal(moveTasksToDay(store, [a.id, b.id], '2026-12-10'), 2);
  assert.equal(taskById(store, a.id).day, '2026-12-10');
  assert.equal(taskById(store, a.id).carried, 1);
  assert.equal(completeTasks(store, [a.id, b.id, c.id]), 3);
  assert.equal(store.tasks.every(task => task.done), true);
  const snapshots = deleteTasks(store, [a.id, b.id]);
  assert.equal(store.tasks.length, 1);
  restoreTasks(store, snapshots);
  assert.equal(store.tasks.length, 3);
  assert.equal(taskById(store, a.id).title, 'A');
});

test('saved views normalize and match the current filter state', () => {
  const store = createStore();
  const view = addView(store, { name: '工作焦点', filter: 'open', projectId: 'p1', query: '发布' });
  assert.ok(view.id);
  assert.equal(store.settings.views.length, 1);
  assert.equal(viewMatches(view, { filter: 'open', projectId: 'p1', query: '发布' }), true);
  assert.equal(viewMatches(view, { filter: 'open', projectId: 'p1', query: '' }), false);
  assert.equal(removeView(store, view.id), true);
  assert.equal(store.settings.views.length, 0);
  const normalized = normalizeStore({ settings: { views: [{ name: 'x', filter: 'nope' }, { name: '' }] } });
  assert.equal(normalized.settings.views.length, 1);
  assert.equal(normalized.settings.views[0].filter, 'open');
});

test('planAutopilot only takes what fits the remaining capacity', () => {
  const store = createStore();
  const big = addTask(store, { title: 'big', day: TODAY, estimate: 90 });
  const small = addTask(store, { title: 'small', day: TODAY, estimate: 60 });
  const noEstimate = addTask(store, { title: 'unknown', day: TODAY });

  const tight = planAutopilot(store, { today: TODAY, capacityMinutes: 120, limit: 5 });
  assert.deepEqual(tight.tasks.map(task => task.title), ['big', 'unknown']);
  assert.deepEqual(tight.capacitySkipped, [small.id]);
  assert.equal(tight.remaining, 30);

  const relaxed = planAutopilot(store, { today: TODAY, capacityMinutes: 240, limit: 5 });
  assert.deepEqual(relaxed.tasks.map(task => task.title), ['big', 'small', 'unknown']);
  assert.equal(relaxed.capacitySkipped.length, 0);

  const unlimited = planAutopilot(store, { today: TODAY, capacityMinutes: 0, limit: 5 });
  assert.equal(unlimited.capacitySkipped.length, 0, 'capacity 0 disables the guard');

  const ignored = planAutopilot(store, { today: TODAY, capacityMinutes: 30, limit: 5, respectCapacity: false });
  assert.equal(ignored.tasks.length, 3, 'the guard can be turned off');
  assert.equal(ignored.capacitySkipped.length, 0);

  const limited = planAutopilot(store, { today: TODAY, capacityMinutes: 240, limit: 1 });
  assert.equal(limited.tasks.length, 1);
  assert.equal(limited.skipped.filter(entry => entry.reason === 'limit').length, 2);
});

test('remainingCapacity and poolLoad reflect the day', () => {
  const store = createStore();
  addPoolTarget(store, { agentId: 'opencode', projectId: 'p1', projectName: 'a' });
  const a = addTask(store, { title: 'A', day: TODAY, estimate: 60 });
  const b = addTask(store, { title: 'B', day: TODAY, estimate: 30 });
  setTaskDone(store, a.id, true);
  assert.deepEqual(remainingCapacity(store, TODAY, 120), { capacity: 120, planned: 90, remaining: 30 });
  updateDispatch(store, b.id, { state: 'running', projectId: 'p1' });
  const load = poolLoad(store);
  assert.equal(load.length, 1);
  assert.equal(load[0].running, 1);
});

test('todo projects can bind to an Octopus code project', () => {
  const store = createStore();
  const work = addProject(store, '工作', 'accent');
  setProjectBinding(store, work.id, {
    projectId: 'p1',
    projectName: 'backend',
    workspacePath: '/w/backend-wt1',
  });
  assert.equal(work.bindingProjectId, 'p1');
  assert.equal(work.bindingWorkspacePath, '/w/backend-wt1');
  const restored = normalizeStore(store);
  assert.equal(restored.projects.find(project => project.id === work.id).bindingProjectName, 'backend');
  assert.equal(setProjectBinding(store, work.id, {}).bindingProjectId, '');
  assert.equal(setProjectBinding(store, 'nope', {}), null);
});

test('templates capture fields and turn into a task input', () => {
  const store = seeded();
  const work = projectId(store, '学习');
  const template = addTemplate(store, {
    name: '周报',
    title: '写周报',
    notes: '汇总本周发布',
    projectId: work,
    priority: 1,
    repeat: 'weekly',
    execution: 'manual',
    estimate: 45,
    checklist: ['列发布', '列风险'],
  });
  assert.ok(template.id);
  assert.equal(store.templates.length, 1);
  const input = templateToInput(template, { day: TODAY, projectId: work });
  assert.equal(input.title, '写周报');
  assert.equal(input.day, TODAY);
  assert.equal(input.repeat, 'weekly');
  assert.equal(input.execution, 'manual');
  assert.equal(input.estimate, 45);
  assert.deepEqual(input.checklist.map(item => item.text), ['列发布', '列风险']);
  const task = addTask(store, input);
  assert.equal(task.repeat, 'weekly');
  assert.equal(task.checklist.length, 2);
  assert.equal(removeTemplate(store, template.id), true);
  assert.equal(store.templates.length, 0);
  const normalized = normalizeStore({ templates: [{ name: 'x', title: 'y', estimate: 99999 }] });
  assert.equal(normalized.templates.length, 1);
  assert.equal(normalized.templates[0].estimate, 1440);
});

test('migrates a version 1 store and fills new fields', () => {
  const legacy = {
    version: 1,
    seq: 3,
    projects: [{ id: 'inbox', name: '杂活', color: 'secondary', order: 0, system: true }],
    tasks: [{ id: 't1', title: '旧任务', day: TODAY, projectId: 'inbox' }],
    settings: { defaultProjectId: 'inbox', showCompleted: true, rollover: 'ask' },
  };
  const store = normalizeStore(legacy);
  assert.equal(store.version, 2);
  assert.equal(store.tasks[0].execution, 'auto');
  assert.equal(store.tasks[0].estimate, 0);
  assert.deepEqual(store.tasks[0].checklist, []);
  assert.deepEqual(store.settings.pool, []);
  assert.deepEqual(store.settings.views, []);
  assert.equal(store.settings.autopilot.maxPerAgent, 2);
  assert.equal(store.settings.capacityGuard, true);
});

test('running load caps agents and projects', () => {
  const store = createStore();
  const a = addPoolTarget(store, { agentId: 'opencode', projectId: 'p1', projectName: 'a' });
  const b = addPoolTarget(store, { agentId: 'opencode', projectId: 'p2', projectName: 'b' });
  const running = addTask(store, { title: 'running', day: TODAY });
  updateDispatch(store, running.id, { state: 'running', projectId: 'p1', agentId: 'opencode' });
  const load = runningLoad(store);
  assert.equal(load.byAgent.get('opencode'), 1);
  assert.equal(load.byProject.get('p1'), 1);
  assert.equal(targetAtCapacity(store, a, { maxPerAgent: 1 }), true);
  assert.equal(targetAtCapacity(store, b, { maxPerAgent: 1 }), true, 'the same agent is busy');
  assert.equal(targetAtCapacity(store, b, { maxPerAgent: 2, maxPerProject: 1 }), false);
  assert.equal(pickPoolTarget(store, { maxPerAgent: 1 }), null, 'every target uses the busy agent');
});

test('assignment can be limited to the bound code project', () => {
  const store = createStore();
  const work = addProject(store, '工作', 'accent');
  setProjectBinding(store, work.id, { projectId: 'p2', projectName: 'repo-b' });
  addPoolTarget(store, { agentId: 'opencode', projectId: 'p1', projectName: 'a' });
  addPoolTarget(store, { agentId: 'opencode', projectId: 'p2', projectName: 'b' });
  const bound = addTask(store, { title: 'bound', day: TODAY, projectId: work.id });
  const free = addTask(store, { title: 'free', day: TODAY });
  const eligible = (task, target) => {
    const project = store.projects.find(entry => entry.id === task.projectId);
    return !project?.bindingProjectId || target.projectId === project.bindingProjectId;
  };
  const plan = planAssignments(store, [bound], { strategy: 'random', rng: () => 0.99, eligibleForTask: eligible });
  assert.equal(plan.pairs[0].target.projectId, 'p2');
  // Without a matching target it falls back to any target rather than blocking.
  const onlyOther = planAssignments(store, [bound], {
    strategy: 'random',
    rng: () => 0,
    eligibleForTask: (task, target) => target.projectId === 'nope',
  });
  assert.equal(onlyOther.pairs.length, 1);
});

test('reconcileRuns repairs orphaned and idle runs', () => {
  const store = createStore();
  const orphan = addTask(store, { title: 'orphan', day: TODAY });
  updateDispatch(store, orphan.id, { state: 'running', sessionId: 'gone' });
  const idle = addTask(store, { title: 'idle', day: TODAY });
  updateDispatch(store, idle.id, { state: 'running', sessionId: 'idle-1' });
  const alive = addTask(store, { title: 'alive', day: TODAY });
  updateDispatch(store, alive.id, { state: 'running', sessionId: 'busy-1' });
  const result = reconcileRuns(store, ['idle-1', 'busy-1'], { idleIds: ['idle-1'] });
  assert.deepEqual(result, { interrupted: 1, recovered: 1 });
  assert.equal(orphan.dispatch.state, 'failed');
  assert.match(orphan.dispatch.error, /重启/);
  assert.equal(idle.dispatch.state, 'review');
  assert.equal(alive.dispatch.state, 'running');
});

test('tags normalize, dedupe and are searchable', () => {
  const store = createStore();
  const task = addTask(store, { title: 'A', day: TODAY, tags: ['#发布', '发布', ' 周报 ', '', 'x'.repeat(30)] });
  assert.deepEqual(task.tags, ['发布', '周报']);
  assert.equal(tasksOn(store, TODAY, { query: '周报', today: TODAY }).length, 1);
  updateTask(store, task.id, { tags: '研发，紧急' });
  assert.deepEqual(task.tags, ['研发', '紧急']);
  const restored = normalizeStore(store);
  assert.deepEqual(restored.tasks[0].tags, ['研发', '紧急']);
});

test('blocked tasks are skipped by autopilot', () => {
  const store = createStore();
  const waiting = addTask(store, { title: '等评审', day: TODAY, blocked: 'review' });
  const ready = addTask(store, { title: '可执行', day: TODAY });
  updateTask(store, waiting.id, { blocked: 'blocked' });
  assert.equal(waiting.blocked, 'blocked');
  assert.deepEqual(autopilotCandidates(store, TODAY).map(task => task.title), ['可执行']);
  assert.equal(ready.blocked, '');
});

test('time tracking accumulates across start and pause and stops on completion', () => {
  const store = createStore();
  const task = addTask(store, { title: '计时', day: TODAY, estimate: 60 });
  startTimer(store, task.id, 1000);
  assert.equal(task.timerStartedAt, 1000);
  assert.equal(elapsedSeconds(task, 1000 + 90 * 1000), 90);
  pauseTimer(store, task.id, 1000 + 90 * 1000);
  assert.equal(task.spentSeconds, 90);
  assert.equal(task.timerStartedAt, 0);
  startTimer(store, task.id, 2000);
  assert.equal(elapsedSeconds(task, 2000 + 30 * 1000), 120);
  setTaskDone(store, task.id, true, 2000 + 30 * 1000);
  assert.equal(task.spentSeconds, 120, 'completion stops the timer');
  assert.equal(task.timerStartedAt, 0);
  assert.equal(dayEstimate(store, TODAY).spent, 2);
  assert.equal(runningTimerCount(store), 0);
});

test('pauseAllTimers stops every running timer on startup', () => {
  const store = createStore();
  const a = addTask(store, { title: 'A', day: TODAY });
  const b = addTask(store, { title: 'B', day: TODAY });
  startTimer(store, a.id, Date.now() - 60_000);
  startTimer(store, b.id, Date.now() - 30_000);
  assert.equal(runningTimerCount(store), 2);
  const paused = pauseAllTimers(store);
  assert.equal(paused, 2);
  assert.equal(runningTimerCount(store), 0);
  assert.ok(a.spentSeconds >= 59);
});

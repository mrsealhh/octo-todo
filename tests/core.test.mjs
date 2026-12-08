import test from 'node:test';
import assert from 'node:assert/strict';

import {
  PRIORITIES,
  addDays,
  addProject,
  addTask,
  countByProject,
  createdLabel,
  createStore,
  dayDiff,
  dayKey,
  dayStats,
  deleteProject,
  deleteTask,
  dueState,
  duplicateTask,
  formatFullDate,
  formatMonthDay,
  groupByProject,
  normalizeStore,
  overdueByDue,
  relativeDayLabel,
  reorderTask,
  rollover,
  rolloverCandidates,
  setDefaultProject,
  setProjectColor,
  setTaskDone,
  sortTasks,
  summarize,
  taskById,
  tasksOn,
  toAgentJson,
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

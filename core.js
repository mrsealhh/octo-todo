// Octo Todo — the data model, with no host dependencies so it can be unit tested in Node.
//
// A task is a "plan item": which day you plan to do it (day), which project it belongs to
// (projectId), whether it is done, when it is due (due) and when it was created (createdAt).
// Journaling is deliberately small: one JSON document, saved through ctx.globalState.

export const STORE_VERSION = 2;

const DAY_MS = 86400000;
export const PROJECT_COLORS = ['accent', 'success', 'warning', 'danger', 'secondary'];
export const PRIORITIES = [
  { value: 0, id: 'normal', label: '普通' },
  { value: 1, id: 'important', label: '重要' },
  { value: 2, id: 'urgent', label: '紧急' },
];

/** Lifecycle of an automated run attached to a task. */
export const RUN_STATES = ['none', 'queued', 'running', 'review', 'accepted', 'rework', 'failed'];

/** How a task is matched to one entry of the dispatch pool. */
export const ASSIGN_STRATEGIES = ['random', 'leastBusy', 'roundRobin', 'manual'];

/** Recurrence of a task; completing it creates the next occurrence. */
export const REPEAT_MODES = ['daily', 'weekdays', 'weekly', 'monthly'];

/** Whether autopilot may pick this task up, or only a person may start it. */
export const EXECUTION_MODES = ['manual', 'auto'];

/** Why a task cannot be started yet; empty means ready. */
export const BLOCKED_STATES = ['', 'waiting', 'review', 'blocked'];

export function emptyDispatch() {
  return {
    state: 'none',
    trigger: 'manual',
    agentId: '',
    agentName: '',
    projectId: '',
    projectName: '',
    deviceKey: '',
    model: '',
    prompt: '',
    workspacePath: '',
    assignment: null,
    botId: '',
    botName: '',
    sessionId: '',
    attempts: 0,
    startedAt: 0,
    finishedAt: 0,
    report: '',
    reportAt: 0,
    stopReason: '',
    durationSeconds: 0,
    totalTokens: 0,
    error: '',
    feedback: '',
    history: [],
  };
}

function normalizeDispatch(raw) {
  const base = emptyDispatch();
  if (!raw || typeof raw !== 'object') return base;
  const dispatch = {
    ...base,
    state: RUN_STATES.includes(raw.state) ? raw.state : 'none',
    trigger: raw.trigger === 'bot' ? 'bot' : 'manual',
    agentId: toText(raw.agentId),
    agentName: toText(raw.agentName),
    projectId: toText(raw.projectId),
    projectName: toText(raw.projectName),
    deviceKey: toText(raw.deviceKey),
    model: toText(raw.model),
    prompt: toText(raw.prompt),
    workspacePath: toText(raw.workspacePath),
    botId: toText(raw.botId),
    botName: toText(raw.botName),
    botId: toText(raw.botId),
    botName: toText(raw.botName),
    assignment: raw.assignment && typeof raw.assignment === 'object'
      ? {
        poolId: toText(raw.assignment.poolId),
        name: toText(raw.assignment.name),
        strategy: toText(raw.assignment.strategy),
        at: toNumber(raw.assignment.at, 0),
      }
      : null,
    sessionId: toText(raw.sessionId),
    attempts: Math.max(0, toNumber(raw.attempts, 0)),
    startedAt: toNumber(raw.startedAt, 0),
    finishedAt: toNumber(raw.finishedAt, 0),
    report: toText(raw.report),
    reportAt: toNumber(raw.reportAt, 0),
    stopReason: toText(raw.stopReason),
    durationSeconds: toNumber(raw.durationSeconds, 0),
    totalTokens: toNumber(raw.totalTokens, 0),
    error: toText(raw.error),
    feedback: toText(raw.feedback),
    history: Array.isArray(raw.history)
      ? raw.history.filter(entry => entry && typeof entry === 'object')
        .slice(-20)
        .map(entry => ({ at: toNumber(entry.at, 0), state: toText(entry.state), note: toText(entry.note) }))
      : [],
  };
  if (!RUN_STATES.includes(dispatch.state)) dispatch.state = 'none';
  return dispatch;
}

// ---------------------------------------------------------------- days

export function pad2(value) {
  const text = String(value);
  return text.length >= 2 ? text : `0${text}`;
}

/** Local calendar day of a Date as `YYYY-MM-DD`. */
export function dayKey(value = new Date()) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return dayKey(new Date());
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

/** Local midnight Date for `YYYY-MM-DD`, or null when the key is malformed. */
export function parseDay(key) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(key ?? ''));
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null;
  return date;
}

export function isValidDay(key) {
  return parseDay(key) !== null;
}

export function addDays(key, count) {
  const date = parseDay(key) ?? new Date();
  date.setDate(date.getDate() + count);
  return dayKey(date);
}

/** Whole days from `from` to `to`; positive when `to` is later. DST safe. */
export function dayDiff(from, to) {
  const a = parseDay(from);
  const b = parseDay(to);
  if (!a || !b) return 0;
  const utcA = Date.UTC(a.getFullYear(), a.getMonth(), a.getDate());
  const utcB = Date.UTC(b.getFullYear(), b.getMonth(), b.getDate());
  return Math.round((utcB - utcA) / DAY_MS);
}

/** Monday-first weekday index: Monday = 0 … Sunday = 6. */
export function weekdayIndex(key) {
  const date = parseDay(key);
  if (!date) return 0;
  return (date.getDay() + 6) % 7;
}

export const WEEKDAY_LABELS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
export const WEEKDAY_SHORT = ['一', '二', '三', '四', '五', '六', '日'];

export function weekStart(key) {
  return addDays(key, -weekdayIndex(key));
}

export function weekDays(key) {
  const start = weekStart(key);
  return Array.from({ length: 7 }, (_, index) => addDays(start, index));
}

export function dayNumber(key) {
  return parseDay(key)?.getDate() ?? 0;
}

export function formatMonthDay(key) {
  const date = parseDay(key);
  return date ? `${date.getMonth() + 1}月${date.getDate()}日` : '';
}

export function formatMonthDayShort(key) {
  const date = parseDay(key);
  return date ? `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}` : '';
}

export function formatFullDate(key) {
  return `${formatMonthDay(key)} ${WEEKDAY_LABELS[weekdayIndex(key)]}`;
}

/** Today / 明天 / 昨天 for near days, weekday for this week, month-day beyond. */
export function relativeDayLabel(key, today = dayKey()) {
  const diff = dayDiff(today, key);
  if (diff === 0) return '今天';
  if (diff === 1) return '明天';
  if (diff === -1) return '昨天';
  if (diff === 2) return '后天';
  if (diff === -2) return '前天';
  if (diff > 2 && diff < 7) return WEEKDAY_LABELS[weekdayIndex(key)];
  return formatMonthDay(key);
}

export function createdLabel(createdAt, now = Date.now()) {
  const key = dayKey(new Date(createdAt));
  const today = dayKey(new Date(now));
  const diff = dayDiff(key, today);
  if (diff === 0) return '今天创建';
  if (diff === 1) return '昨天创建';
  if (diff > 1 && diff < 7) return `${diff} 天前创建`;
  return `${formatMonthDayShort(key)} 创建`;
}

// ---------------------------------------------------------------- due dates

/**
 * How a task's due date reads today:
 * none | overdue | today | tomorrow | soon (within a week) | later.
 */
export function dueState(task, today = dayKey()) {
  if (!task?.due || !isValidDay(task.due)) return { kind: 'none', days: 0, label: '', tone: 'muted' };
  const days = dayDiff(today, task.due);
  if (days < 0) return { kind: 'overdue', days: -days, label: `逾期 ${-days} 天`, tone: 'warning' };
  if (days === 0) return { kind: 'today', days: 0, label: '今天截止', tone: 'accent' };
  if (days === 1) return { kind: 'tomorrow', days, label: '明天截止', tone: 'secondary' };
  if (days <= 7) return { kind: 'soon', days, label: `${days} 天后截止`, tone: 'muted' };
  return { kind: 'later', days, label: `${formatMonthDayShort(task.due)} 截止`, tone: 'muted' };
}

// ---------------------------------------------------------------- store

export function createProject(id, name, color = 'secondary', order = 0) {
  return {
    id: String(id),
    name: String(name),
    color,
    order,
    system: false,
    bindingProjectId: '',
    bindingProjectName: '',
    bindingWorkspacePath: '',
  };
}

export function createStore() {
  return {
    version: STORE_VERSION,
    seq: 1,
    projects: [{ id: 'inbox', name: '杂活', color: 'secondary', order: 0, system: true, bindingProjectId: '', bindingProjectName: '', bindingWorkspacePath: '' }],
    tasks: [],
    templates: [],
    settings: {
      defaultProjectId: 'inbox',
      showCompleted: true,
      rollover: 'ask', // ask | auto | off
      lastOpenedDay: '',
      dismissedRollover: '',
      noticeDismissed: '',
      pool: [],
      assignCursor: 0,
      autopilot: { mode: 'off', limit: 2, strategy: 'random', maxPerAgent: 2, maxPerProject: 2 },
      capacityMinutes: 240,
      capacityGuard: true,
      reminders: { enabled: true, time: '09:00', lastShownDay: '' },
      tapdSync: { lastAt: 0, workspaceId: '' },
      views: [],
    },
  };
}

function toText(value, fallback = '') {
  return typeof value === 'string' ? value : value === undefined || value === null ? fallback : String(value);
}

function toNumber(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function toBool(value, fallback = false) {
  return typeof value === 'boolean' ? value : fallback;
}

/** Reads anything the host had on disk into a valid store (older versions, hand edits). */
export function normalizeStore(raw) {
  const store = createStore();
  if (!raw || typeof raw !== 'object') return store;

  const projects = [];
  const seen = new Set();
  const rawProjects = Array.isArray(raw.projects) ? raw.projects : [];
  for (const item of rawProjects) {
    if (!item || typeof item !== 'object') continue;
    let id = toText(item.id).trim();
    let name = toText(item.name).trim();
    if (!id || !name || seen.has(id)) continue;
    seen.add(id);
    const color = PROJECT_COLORS.includes(item.color) ? item.color : 'secondary';
    projects.push({
      id,
      name,
      color,
      order: toNumber(item.order, projects.length),
      system: toBool(item.system, false) && id === 'inbox',
      bindingProjectId: toText(item.bindingProjectId),
      bindingProjectName: toText(item.bindingProjectName),
      bindingWorkspacePath: toText(item.bindingWorkspacePath),
    });
  }

  if (!projects.some(project => project.id === 'inbox')) {
    projects.unshift({ id: 'inbox', name: '杂活', color: 'secondary', order: -1, system: true });
  }
  projects.sort((left, right) => left.order - right.order || left.name.localeCompare(right.name));
  projects.forEach((project, index) => { project.order = index; });
  store.projects = projects;
  const projectIds = new Set(projects.map(project => project.id));

  const settings = raw.settings && typeof raw.settings === 'object' ? raw.settings : {};
  store.settings = {
    defaultProjectId: projectIds.has(toText(settings.defaultProjectId)) ? toText(settings.defaultProjectId) : 'inbox',
    showCompleted: toBool(settings.showCompleted, true),
    rollover: ['ask', 'auto', 'off'].includes(settings.rollover) ? settings.rollover : 'ask',
    lastOpenedDay: isValidDay(settings.lastOpenedDay) ? settings.lastOpenedDay : '',
    dismissedRollover: isValidDay(settings.dismissedRollover) ? settings.dismissedRollover : '',
    noticeDismissed: isValidDay(settings.noticeDismissed) ? settings.noticeDismissed : '',
    pool: normalizePool(settings.pool),
    assignCursor: Math.max(0, toNumber(settings.assignCursor, 0)),
    autopilot: {
      mode: settings.autopilot?.mode === 'auto' ? 'auto' : 'off',
      limit: Math.max(1, Math.min(10, toNumber(settings.autopilot?.limit, 2))),
      strategy: ASSIGN_STRATEGIES.includes(settings.autopilot?.strategy) ? settings.autopilot.strategy : 'random',
      maxPerAgent: Math.max(1, Math.min(10, toNumber(settings.autopilot?.maxPerAgent, 2))),
      maxPerProject: Math.max(1, Math.min(10, toNumber(settings.autopilot?.maxPerProject, 2))),
    },
    capacityMinutes: Math.max(0, Math.min(1440, toNumber(settings.capacityMinutes, 240))),
    capacityGuard: settings.capacityGuard !== false,
    reminders: {
      enabled: settings.reminders?.enabled !== false,
      time: /^([01]\d|2[0-3]):[0-5]\d$/.test(String(settings.reminders?.time ?? '')) ? settings.reminders.time : '09:00',
      lastShownDay: isValidDay(settings.reminders?.lastShownDay) ? settings.reminders.lastShownDay : '',
    },
    views: normalizeViews(settings.views),
    tapdSync: {
      lastAt: Math.max(0, toNumber(settings.tapdSync?.lastAt, 0)),
      workspaceId: toText(settings.tapdSync?.workspaceId),
    },
  };

  const today = dayKey();
  const tasks = [];
  const taskIds = new Set();
  let maxSeq = toNumber(raw.seq, 1);
  for (const item of Array.isArray(raw.tasks) ? raw.tasks : []) {
    if (!item || typeof item !== 'object') continue;
    const title = toText(item.title).trim();
    if (!title) continue;
    let id = toText(item.id).trim();
    if (!id || taskIds.has(id)) id = `t${maxSeq++}`;
    const numeric = /^t(\d+)$/.exec(id);
    if (numeric) maxSeq = Math.max(maxSeq, Number(numeric[1]) + 1);
    taskIds.add(id);
    const projectId = projectIds.has(toText(item.projectId)) ? toText(item.projectId) : store.settings.defaultProjectId;
    const day = isValidDay(item.day) ? item.day : today;
    const done = toBool(item.done, false);
    tasks.push({
      id,
      title,
      notes: toText(item.notes),
      projectId,
      day,
      due: isValidDay(item.due) ? item.due : '',
      priority: [0, 1, 2].includes(toNumber(item.priority, 0)) ? toNumber(item.priority, 0) : 0,
      focus: toBool(item.focus, false),
      repeat: REPEAT_MODES.includes(item.repeat) ? item.repeat : '',
      execution: item.execution === 'manual' ? 'manual' : 'auto',
      checklist: normalizeChecklist(item.checklist),
      estimate: clampEstimate(item.estimate),
      tags: normalizeTags(item.tags),
      blocked: BLOCKED_STATES.includes(item.blocked) ? item.blocked : '',
      spentSeconds: Math.max(0, toNumber(item.spentSeconds, 0)),
      timerStartedAt: Math.max(0, toNumber(item.timerStartedAt, 0)),
      external: normalizeExternal(item.external),
      spawnedTaskId: toText(item.spawnedTaskId),
      parentTaskId: toText(item.parentTaskId),
      done,
      doneAt: done ? toNumber(item.doneAt, 0) : 0,
      createdAt: toNumber(item.createdAt, Date.now()),
      carried: Math.max(0, toNumber(item.carried, 0)),
      order: toNumber(item.order, tasks.length * 1024),
      dispatch: normalizeDispatch(item.dispatch),
    });
  }
  store.tasks = tasks;
  store.templates = normalizeTemplates(raw.templates);
  store.seq = Math.max(maxSeq, 1);
  store.version = STORE_VERSION;
  return store;
}

function nextTaskId(store) {
  let id = `t${store.seq}`;
  const used = new Set(store.tasks.map(task => task.id));
  while (used.has(id)) {
    store.seq += 1;
    id = `t${store.seq}`;
  }
  store.seq += 1;
  return id;
}

export function projectOf(store, projectId) {
  return store.projects.find(project => project.id === projectId) ?? store.projects[0];
}

export function tasksOfProject(store, projectId) {
  return store.tasks.filter(task => task.projectId === projectId);
}

export function nextProjectColor(store) {
  const counts = new Map(PROJECT_COLORS.map(color => [color, 0]));
  for (const project of store.projects) counts.set(project.color, (counts.get(project.color) ?? 0) + 1);
  return PROJECT_COLORS.reduce((best, color) => (counts.get(color) < counts.get(best) ? color : best), PROJECT_COLORS[0]);
}

export function addProject(store, name, color) {
  const clean = toText(name).trim();
  if (!clean) return null;
  const project = {
    id: `p${Date.now().toString(36)}${Math.floor(Math.random() * 1000)}`,
    name: clean,
    color: PROJECT_COLORS.includes(color) ? color : nextProjectColor(store),
    order: store.projects.length,
    system: false,
    bindingProjectId: '',
    bindingProjectName: '',
    bindingWorkspacePath: '',
  };
  store.projects.push(project);
  return project;
}

export function renameProject(store, projectId, name) {
  const clean = toText(name).trim();
  const project = projectOf(store, projectId);
  if (!project || !clean) return false;
  project.name = clean;
  return true;
}

export function setProjectColor(store, projectId, color) {
  const project = projectOf(store, projectId);
  if (!project || !PROJECT_COLORS.includes(color)) return false;
  project.color = color;
  return true;
}

/** Deletes a project, moving its tasks to the default project first. `inbox` cannot be deleted. */
export function deleteProject(store, projectId) {
  if (projectId === 'inbox' || !store.projects.some(project => project.id === projectId)) return false;
  const target = store.settings.defaultProjectId === projectId ? 'inbox' : store.settings.defaultProjectId;
  for (const task of store.tasks) if (task.projectId === projectId) task.projectId = target;
  store.projects = store.projects.filter(project => project.id !== projectId);
  store.projects.forEach((project, index) => { project.order = index; });
  if (store.settings.defaultProjectId === projectId) store.settings.defaultProjectId = target;
  return true;
}

export function setDefaultProject(store, projectId) {
  if (!store.projects.some(project => project.id === projectId)) return false;
  store.settings.defaultProjectId = projectId;
  return true;
}

// ---------------------------------------------------------------- tasks

function nextOrder(store, day) {
  let max = 0;
  for (const task of store.tasks) if (task.day === day && task.order > max) max = task.order;
  return max + 1024;
}

export function addTask(store, input = {}) {
  const title = toText(input.title).trim();
  if (!title) return null;
  const projectId = store.projects.some(project => project.id === input.projectId)
    ? input.projectId
    : store.settings.defaultProjectId;
  const day = isValidDay(input.day) ? input.day : dayKey();
  const createdAt = toNumber(input.createdAt, Date.now());
  const task = {
    id: nextTaskId(store),
    title,
    notes: toText(input.notes),
    projectId,
    day,
    due: isValidDay(input.due) ? input.due : '',
    priority: [0, 1, 2].includes(toNumber(input.priority, 0)) ? toNumber(input.priority, 0) : 0,
    focus: toBool(input.focus, false),
    repeat: REPEAT_MODES.includes(input.repeat) ? input.repeat : '',
    execution: input.execution === 'manual' ? 'manual' : 'auto',
    checklist: normalizeChecklist(input.checklist),
    estimate: clampEstimate(input.estimate),
    tags: normalizeTags(input.tags),
    blocked: BLOCKED_STATES.includes(input.blocked) ? input.blocked : '',
    spentSeconds: 0,
    timerStartedAt: 0,
    external: normalizeExternal(input.external),
    spawnedTaskId: '',
    parentTaskId: toText(input.parentTaskId),
    done: false,
    doneAt: 0,
    createdAt,
    carried: 0,
    order: nextOrder(store, day),
    dispatch: emptyDispatch(),
  };
  store.tasks.push(task);
  return task;
}

export function taskById(store, taskId) {
  return store.tasks.find(task => task.id === taskId) ?? null;
}

export function updateTask(store, taskId, patch = {}) {
  const task = taskById(store, taskId);
  if (!task) return null;
  if (patch.title !== undefined) {
    const title = toText(patch.title).trim();
    if (title) task.title = title;
  }
  if (patch.notes !== undefined) task.notes = toText(patch.notes);
  if (patch.projectId !== undefined && store.projects.some(project => project.id === patch.projectId)) {
    task.projectId = patch.projectId;
  }
  if (patch.day !== undefined && isValidDay(patch.day)) {
    if (dayDiff(task.day, patch.day) > 0 && !task.done) task.carried += 1;
    if (patch.day !== task.day) {
      task.day = patch.day;
      task.order = nextOrder(store, patch.day);
    }
  }
  if (patch.due !== undefined) task.due = isValidDay(patch.due) ? patch.due : '';
  if (patch.priority !== undefined && [0, 1, 2].includes(toNumber(patch.priority, 0))) {
    task.priority = toNumber(patch.priority, 0);
  }
  if (patch.focus !== undefined) task.focus = toBool(patch.focus, false);
  if (patch.repeat !== undefined) task.repeat = REPEAT_MODES.includes(patch.repeat) ? patch.repeat : '';
  if (patch.execution !== undefined) task.execution = patch.execution === 'manual' ? 'manual' : 'auto';
  if (patch.checklist !== undefined) task.checklist = normalizeChecklist(patch.checklist);
  if (patch.estimate !== undefined) task.estimate = clampEstimate(patch.estimate);
  if (patch.tags !== undefined) task.tags = normalizeTags(patch.tags);
  if (patch.blocked !== undefined) task.blocked = BLOCKED_STATES.includes(patch.blocked) ? patch.blocked : '';
  if (patch.external !== undefined) task.external = normalizeExternal(patch.external);
  if (patch.done !== undefined) setTaskDone(store, taskId, toBool(patch.done, false));
  return task;
}

export function setTaskDone(store, taskId, done, at = Date.now()) {
  const task = taskById(store, taskId);
  if (!task) return null;
  if (task.done === done) return task;
  if (done && task.timerStartedAt) {
    task.spentSeconds = elapsedSeconds(task, at);
    task.timerStartedAt = 0;
  }
  task.done = done;
  task.doneAt = done ? at : 0;
  if (done && task.repeat && !task.spawnedTaskId) {
    const nextDay = nextOccurrence(task.day || dayKey(), task.repeat);
    if (nextDay) {
      const shift = dayDiff(task.day || dayKey(), nextDay);
      const copy = addTask(store, {
        title: task.title,
        notes: task.notes,
        projectId: task.projectId,
        day: nextDay,
        due: task.due ? addDays(task.due, shift) : '',
        priority: task.priority,
        focus: false,
        repeat: task.repeat,
        execution: task.execution,
        estimate: task.estimate,
        checklist: (task.checklist ?? []).map(item => ({ ...item, done: false })),
        parentTaskId: task.id,
      });
      if (copy) task.spawnedTaskId = copy.id;
    }
  }
  if (!done && task.spawnedTaskId) {
    const spawned = taskById(store, task.spawnedTaskId);
    if (spawned && spawned.parentTaskId === task.id && !spawned.done) deleteTask(store, spawned.id);
    task.spawnedTaskId = '';
  }
  return task;
}

export function deleteTask(store, taskId) {
  const before = store.tasks.length;
  store.tasks = store.tasks.filter(task => task.id !== taskId);
  return store.tasks.length !== before;
}

export function duplicateTask(store, taskId, day) {
  const source = taskById(store, taskId);
  if (!source) return null;
  const copy = addTask(store, {
    title: source.title,
    notes: source.notes,
    projectId: source.projectId,
    day: isValidDay(day) ? day : source.day,
    due: source.due,
    priority: source.priority,
    focus: false,
  });
  return copy;
}

/** Reorders a task before/after another task of the same day. Renumbers that day when gaps run out. */
export function reorderTask(store, day, draggedId, targetId, place = 'before') {
  if (!draggedId || !targetId || draggedId === targetId) return false;
  const list = store.tasks.filter(task => task.day === day).sort((a, b) => a.order - b.order);
  const from = list.findIndex(task => task.id === draggedId);
  const to = list.findIndex(task => task.id === targetId);
  if (from < 0 || to < 0) return false;
  const [dragged] = list.splice(from, 1);
  const targetIndex = list.findIndex(task => task.id === targetId);
  list.splice(place === 'after' ? targetIndex + 1 : targetIndex, 0, dragged);
  list.forEach((task, index) => { task.order = (index + 1) * 1024; });
  return true;
}

/** Moves every unfinished task from before `toDay` onto `toDay`. Returns how many moved. */
export function rollover(store, toDay, fromDay = '') {
  const target = isValidDay(toDay) ? toDay : dayKey();
  let moved = 0;
  for (const task of store.tasks) {
    if (task.done) continue;
    if (task.day >= target) continue;
    if (fromDay && task.day < fromDay) continue;
    task.day = target;
    task.carried += 1;
    task.order = nextOrder(store, target);
    moved += 1;
  }
  return moved;
}

export function rolloverCandidates(store, today = dayKey()) {
  return store.tasks.filter(task => !task.done && task.day < today);
}

// ---------------------------------------------------------------- selectors

export function sortTasks(tasks) {
  return [...tasks].sort((left, right) => {
    if (left.done !== right.done) return left.done ? 1 : -1;
    if (left.done && right.done) return right.doneAt - left.doneAt;
    const leftDue = left.due || '9999-99-99';
    const rightDue = right.due || '9999-99-99';
    if (leftDue !== rightDue) return leftDue < rightDue ? -1 : 1;
    if (left.focus !== right.focus) return left.focus ? -1 : 1;
    if (left.priority !== right.priority) return right.priority - left.priority;
    if (left.order !== right.order) return left.order - right.order;
    return left.createdAt - right.createdAt;
  });
}

export function matchesQuery(task, query) {
  const needle = toText(query).trim().toLowerCase();
  if (!needle) return true;
  return `${task.title}\n${task.notes}\n${(task.tags ?? []).join(' ')}`.toLowerCase().includes(needle);
}

/** Tasks planned for one day. `filter`: open | done | all. */
export function tasksOn(store, day, options = {}) {
  const { projectId = 'all', filter = 'open', query = '' } = options;
  const list = store.tasks.filter(task => task.day === day)
    .filter(task => (filter === 'all' ? true : filter === 'done' ? task.done : !task.done))
    .filter(task => projectId === 'all' || task.projectId === projectId)
    .filter(task => matchesQuery(task, query));
  return sortTasks(list);
}

export function dayStats(store, day, options = {}) {
  const today = options.today ?? dayKey();
  const tasks = store.tasks.filter(task => task.day === day);
  const done = tasks.filter(task => task.done).length;
  const open = tasks.length - done;
  const overdue = tasks.filter(task => !task.done && dueState(task, today).kind === 'overdue').length;
  const focus = tasks.filter(task => !task.done && task.focus).length;
  return { total: tasks.length, done, open, overdue, focus, ratio: tasks.length ? done / tasks.length : 0 };
}

export function overdueByDue(store, today = dayKey()) {
  return store.tasks.filter(task => !task.done && dueState(task, today).kind === 'overdue');
}

export function countByProject(store, day, filter = 'open', query = '') {
  const counts = Object.create(null);
  for (const task of tasksOn(store, day, { filter, query })) {
    counts[task.projectId] = (counts[task.projectId] ?? 0) + 1;
  }
  return counts;
}

/** Grouped list for the board: only projects that actually have tasks, in project order. */
export function groupByProject(store, tasks) {
  const groups = new Map();
  for (const task of tasks) {
    if (!groups.has(task.projectId)) groups.set(task.projectId, []);
    groups.get(task.projectId).push(task);
  }
  return store.projects
    .filter(project => groups.has(project.id))
    .map(project => ({
      project,
      tasks: groups.get(project.id),
      open: groups.get(project.id).filter(task => !task.done).length,
      done: groups.get(project.id).filter(task => task.done).length,
    }));
}

/** One-line summary for agents and tooltips. */
export function summarize(store, day = dayKey()) {
  const stats = dayStats(store, day);
  const overdue = overdueByDue(store, day).length;
  return `${formatFullDate(day)}：${stats.open} 项待办，${stats.done} 项已完成${overdue ? `，${overdue} 项已逾期` : ''}`;
}

export function toAgentJson(task, store, today = dayKey()) {
  const project = projectOf(store, task.projectId);
  return {
    id: task.id,
    title: task.title,
    notes: task.notes || undefined,
    project: project?.name ?? '',
    projectId: task.projectId,
    day: task.day,
    due: task.due || null,
    dueState: dueState(task, today).kind,
    priority: PRIORITIES[task.priority]?.id ?? 'normal',
    focus: !!task.focus,
    repeat: task.repeat || null,
    execution: task.execution || 'auto',
    checklist: (task.checklist ?? []).map(item => ({ text: item.text, done: !!item.done })),
    estimateMinutes: task.estimate || 0,
    tags: [...(task.tags ?? [])],
    blocked: task.blocked || null,
    spentMinutes: Math.round(elapsedSeconds(task) / 60),
    timerRunning: !!task.timerStartedAt,
    done: !!task.done,
    createdAt: new Date(task.createdAt).toISOString(),
    completedAt: task.doneAt ? new Date(task.doneAt).toISOString() : null,
    carried: task.carried,
  };
}

// ---------------------------------------------------------------- automated runs

function pushHistory(dispatch, state, note = '') {
  dispatch.history = [
    ...(dispatch.history ?? []),
    { at: Date.now(), state, note: String(note ?? '') },
  ].slice(-20);
}

export function updateDispatch(store, taskId, patch = {}) {
  const task = taskById(store, taskId);
  if (!task) return null;
  task.dispatch = normalizeDispatch({ ...(task.dispatch ?? emptyDispatch()), ...patch });
  return task.dispatch;
}

/** Marks a new attempt as running and remembers where it will run. */
export function startRun(store, taskId, options = {}) {
  const task = taskById(store, taskId);
  if (!task) return null;
  const previous = normalizeDispatch(task.dispatch);
  const dispatch = {
    ...previous,
    state: 'running',
    trigger: options.trigger === 'bot' ? 'bot' : 'manual',
    agentId: toText(options.agentId, previous.agentId),
    agentName: toText(options.agentName, previous.agentName),
    projectId: toText(options.projectId, previous.projectId),
    projectName: toText(options.projectName, previous.projectName),
    deviceKey: toText(options.deviceKey, previous.deviceKey),
    model: toText(options.model, previous.model),
    prompt: toText(options.prompt, previous.prompt),
    workspacePath: toText(options.workspacePath, previous.workspacePath),
    assignment: options.assignment === null ? null : (previous.assignment ?? null),
    sessionId: '',
    attempts: previous.attempts + 1,
    startedAt: Date.now(),
    finishedAt: 0,
    report: '',
    reportAt: 0,
    stopReason: '',
    durationSeconds: 0,
    totalTokens: 0,
    error: '',
  };
  pushHistory(dispatch, 'running', previous.feedback ? `重做：${previous.feedback}` : '');
  dispatch.feedback = '';
  task.dispatch = dispatch;
  return dispatch;
}

export function attachRunSession(store, taskId, sessionId) {
  const task = taskById(store, taskId);
  if (!task) return null;
  task.dispatch = normalizeDispatch({ ...(task.dispatch ?? emptyDispatch()), sessionId: toText(sessionId) });
  return task.dispatch;
}

/**
 * Ends the current attempt. A clean turn goes to `review`; a cancelled or failed turn goes to `failed`.
 * A report the agent submitted before the turn ended is kept.
 */
export function finishRun(store, taskId, result = {}) {
  const task = taskById(store, taskId);
  if (!task) return null;
  const dispatch = normalizeDispatch(task.dispatch);
  if (dispatch.state !== 'running') return dispatch;
  const error = toText(result.error).trim();
  const stopReason = toText(result.stopReason).trim();
  const failed = !!error || stopReason === 'error' || stopReason === 'auth-required' || stopReason === 'cancelled';
  dispatch.state = failed ? 'failed' : 'review';
  dispatch.error = error;
  dispatch.stopReason = stopReason;
  dispatch.durationSeconds = toNumber(result.durationSeconds, 0);
  dispatch.totalTokens = toNumber(result.totalTokens, 0);
  dispatch.finishedAt = Date.now();
  if (toText(result.report).trim()) {
    dispatch.report = toText(result.report);
    dispatch.reportAt = Date.now();
  }
  pushHistory(dispatch, dispatch.state, failed ? error || stopReason : dispatch.report ? '提交报告' : '未提交报告');
  task.dispatch = dispatch;
  return dispatch;
}

/** The agent's `todo_report` call; works while the turn is still running. */
export function submitReport(store, taskId, report, state = '') {
  const task = taskById(store, taskId);
  if (!task) return null;
  const dispatch = normalizeDispatch(task.dispatch);
  dispatch.report = toText(report);
  dispatch.reportAt = Date.now();
  if (state === 'failed') {
    dispatch.state = 'failed';
    dispatch.error = dispatch.error || toText(report).split('\n')[0];
  }
  pushHistory(dispatch, 'report', state === 'failed' ? '报告标记失败' : '报告');
  task.dispatch = dispatch;
  return dispatch;
}

export function acceptRun(store, taskId, options = {}) {
  const task = taskById(store, taskId);
  if (!task) return null;
  const dispatch = normalizeDispatch(task.dispatch);
  dispatch.state = 'accepted';
  dispatch.finishedAt = dispatch.finishedAt || Date.now();
  pushHistory(dispatch, 'accepted', toText(options.note));
  task.dispatch = dispatch;
  if (options.complete === true) setTaskDone(store, taskId, true);
  return dispatch;
}

/** Sends the task back with feedback; the next startRun keeps the feedback in history. */
export function rejectRun(store, taskId, feedback = '') {
  const task = taskById(store, taskId);
  if (!task) return null;
  const dispatch = normalizeDispatch(task.dispatch);
  dispatch.state = 'rework';
  dispatch.feedback = toText(feedback);
  pushHistory(dispatch, 'rework', dispatch.feedback);
  task.dispatch = dispatch;
  return dispatch;
}

export function runLabel(task) {
  const state = task?.dispatch?.state ?? 'none';
  return {
    none: null,
    queued: { text: '等待触发', tone: 'muted' },
    running: { text: '执行中', tone: 'accent' },
    review: { text: '待复核', tone: 'warning' },
    accepted: { text: '已验收', tone: 'success' },
    rework: { text: '待重做', tone: 'warning' },
    failed: { text: '执行失败', tone: 'danger' },
  }[state] ?? null;
}

export function isRunning(task) {
  return task?.dispatch?.state === 'running';
}

export function isWaitingReview(task) {
  return task?.dispatch?.state === 'review';
}

// ---------------------------------------------------------------- import planning

/** Plans an import without touching the store: which rows create tasks, which update one. */
export function planImport(store, items, options = {}) {
  const autoCreate = options.autoCreate !== false;
  const planned = [];
  let created = 0;
  let updated = 0;
  for (const item of items) {
    let project = null;
    const wanted = String(item.projectName ?? '').trim();
    if (wanted) {
      project = store.projects.find(entry => entry.name.toLowerCase() === wanted.toLowerCase())
        ?? store.projects.find(entry => entry.name.toLowerCase().includes(wanted.toLowerCase()))
        ?? null;
    }
    const projectId = project?.id ?? (wanted && autoCreate ? `new:${wanted}` : store.settings.defaultProjectId);
    const projectName2 = project?.name ?? (wanted && autoCreate ? wanted : projectOf(store, projectId).name);
    let existing = item.id ? taskById(store, item.id) : null;
    if (!existing) {
      existing = store.tasks.find(task => task.title === item.title && task.day === item.day
        && (task.projectId === projectId || (String(projectId).startsWith('new:') && projectOf(store, task.projectId).name === projectName2))) ?? null;
    }
    if (existing) updated += 1; else created += 1;
    planned.push({ ...item, projectId, projectName2, existingId: existing?.id ?? '' });
  }
  return { created, updated, planned };
}

/** Applies a plan from planImport; returns what changed. */
export function applyImport(store, plan) {
  let created = 0;
  let updated = 0;
  for (const item of plan?.planned ?? []) {
    let projectId = item.projectId;
    if (String(projectId).startsWith('new:')) {
      const project = addProject(store, item.projectName2);
      projectId = project?.id ?? store.settings.defaultProjectId;
    }
    const existing = item.existingId ? taskById(store, item.existingId) : null;
    if (existing) {
      updateTask(store, existing.id, {
        title: item.title,
        notes: item.notes,
        projectId,
        day: item.day,
        due: item.due,
        priority: item.priority,
        focus: item.focus,
        estimate: item.estimate,
        tags: item.tags,
      });
      setTaskDone(store, existing.id, item.done);
      if (item.carried) existing.carried = item.carried;
      if (item.createdAt) existing.createdAt = item.createdAt;
      updated += 1;
      continue;
    }
    const task = addTask(store, {
      title: item.title,
      notes: item.notes,
      projectId,
      day: item.day,
      due: item.due,
      priority: item.priority,
      focus: item.focus,
      createdAt: item.createdAt || undefined,
    });
    if (!task) continue;
    if (item.done) setTaskDone(store, task.id, true);
    if (item.carried) task.carried = item.carried;
    created += 1;
  }
  return { created, updated };
}

// ---------------------------------------------------------------- dispatch pool

export function emptyPoolTarget() {
  return {
    id: '',
    kind: 'agent',
    name: '',
    agentId: '',
    agentName: '',
    projectId: '',
    projectName: '',
    deviceKey: '',
    workspacePath: '',
    model: '',
    prompt: '',
    weight: 1,
    enabled: true,
    botId: '',
    botName: '',
  };
}

function normalizePool(raw) {
  const targets = [];
  const seen = new Set();
  for (const item of Array.isArray(raw) ? raw : []) {
    if (!item || typeof item !== 'object') continue;
    const kind = item.kind === 'bot' ? 'bot' : 'agent';
    const projectId = toText(item.projectId).trim();
    const agentId = toText(item.agentId).trim();
    const botId = toText(item.botId).trim();
    if (kind === 'agent' && (!projectId || !agentId)) continue;
    if (kind === 'bot' && !botId) continue;
    let id = toText(item.id).trim();
    if (!id || seen.has(id)) id = `d${targets.length + 1}${Date.now().toString(36).slice(-4)}`;
    seen.add(id);
    targets.push({
      ...emptyPoolTarget(),
      id,
      kind,
      name: toText(item.name).trim() || (kind === 'bot' ? botId : `${agentId} @ ${projectId}`),
      agentId,
      agentName: toText(item.agentName),
      projectId,
      projectName: toText(item.projectName),
      deviceKey: toText(item.deviceKey, 'local'),
      workspacePath: toText(item.workspacePath),
      model: toText(item.model),
      prompt: toText(item.prompt),
      weight: Math.max(1, Math.min(20, toNumber(item.weight, 1))),
      enabled: toBool(item.enabled, true),
      botId,
      botName: toText(item.botName),
    });
  }
  return targets;
}

export function poolTargets(store, options = {}) {
  const pool = store.settings.pool ?? [];
  return options.includeDisabled ? pool : pool.filter(target => target.enabled !== false);
}

export function addPoolTarget(store, input = {}) {
  const [target] = normalizePool([{ ...input, id: '' }]);
  if (!target) return null;
  target.id = `d${Date.now().toString(36)}${Math.floor(Math.random() * 1000)}`;
  store.settings.pool = [...(store.settings.pool ?? []), target];
  return target;
}

export function updatePoolTarget(store, targetId, patch = {}) {
  const target = (store.settings.pool ?? []).find(entry => entry.id === targetId);
  if (!target) return null;
  const merged = normalizePool([{ ...target, ...patch, id: target.id }]);
  if (!merged.length) return null;
  store.settings.pool = store.settings.pool.map(entry => (entry.id === targetId ? merged[0] : entry));
  return merged[0];
}

export function removePoolTarget(store, targetId) {
  const before = (store.settings.pool ?? []).length;
  store.settings.pool = (store.settings.pool ?? []).filter(entry => entry.id !== targetId);
  return store.settings.pool.length !== before;
}

export function runningTasks(store) {
  return store.tasks.filter(task => task.dispatch?.state === 'running');
}

export function runningTaskCount(store) {
  return runningTasks(store).length;
}

/** projectId|workspacePath of every running task, so parallel runs do not share a directory. */
export function busyWorkspaces(store) {
  const busy = new Set();
  for (const task of runningTasks(store)) {
    busy.add(`${task.dispatch?.projectId ?? ''}|${task.dispatch?.workspacePath ?? ''}`);
  }
  return busy;
}

export function targetBusyCount(store, target) {
  return runningTasks(store).filter(task => task.dispatch?.projectId === target.projectId
    && (task.dispatch?.workspacePath ?? '') === (target.workspacePath ?? '')).length;
}

function eligibleTargets(store, options = {}) {
  const excludedIds = new Set(options.excludeIds ?? []);
  const busy = options.excludeBusy === false ? new Set() : busyWorkspaces(store);
  return poolTargets(store).filter(target => {
    if (excludedIds.has(target.id)) return false;
    if (typeof options.eligible === 'function' && !options.eligible(target)) return false;
    if (target.kind === 'bot') return true;
    if (!target.projectId || !target.agentId) return false;
    const key = `${target.projectId}|${target.workspacePath ?? ''}`;
    if (busy.has(key)) return false;
    return !targetAtCapacity(store, target, options);
  });
}

function pickWeighted(targets, random) {
  const total = targets.reduce((sum, target) => sum + Math.max(1, target.weight ?? 1), 0);
  let roll = random() * total;
  for (const target of targets) {
    roll -= Math.max(1, target.weight ?? 1);
    if (roll < 0) return target;
  }
  return targets[targets.length - 1];
}

/**
 * One target for the next task. random (weighted, the default), leastBusy (fewest running tasks) or
 * roundRobin (settings.assignCursor). Targets whose project directory is already running are skipped.
 */
export function pickPoolTarget(store, options = {}) {
  const strategy = ASSIGN_STRATEGIES.includes(options.strategy) ? options.strategy : 'random';
  const random = typeof options.rng === 'function' ? options.rng : Math.random;
  const candidates = eligibleTargets(store, options);
  if (!candidates.length) return null;

  let target;
  if (strategy === 'leastBusy') {
    const scored = candidates.map(entry => ({ entry, busy: targetBusyCount(store, entry) }));
    const least = Math.min(...scored.map(item => item.busy));
    const pool = scored.filter(item => item.busy === least).map(item => item.entry);
    target = pool[Math.floor(random() * pool.length) % pool.length];
  } else if (strategy === 'roundRobin') {
    const cursor = Math.max(0, toNumber(store.settings.assignCursor, 0)) % candidates.length;
    target = candidates[cursor];
    if (options.dryRun !== true) store.settings.assignCursor = cursor + 1;
  } else {
    target = pickWeighted(candidates, random);
  }
  return target ? { ...target } : null;
}

/** Pairs tasks with targets without touching the store. */
export function planAssignments(store, tasks, options = {}) {
  const strategy = ASSIGN_STRATEGIES.includes(options.strategy) ? options.strategy : 'random';
  const used = [];
  const pairs = [];
  for (const task of tasks) {
    let target = pickPoolTarget(store, {
      strategy,
      rng: options.rng,
      excludeIds: used,
      dryRun: options.dryRun === true,
      eligible: options.eligibleForTask
        ? target => options.eligibleForTask(task, target)
        : options.eligible,
      maxPerAgent: options.maxPerAgent,
      maxPerProject: options.maxPerProject,
    });
    if (!target && options.eligibleForTask) {
      target = pickPoolTarget(store, {
        strategy,
        rng: options.rng,
        excludeIds: used,
        dryRun: options.dryRun === true,
        maxPerAgent: options.maxPerAgent,
        maxPerProject: options.maxPerProject,
      });
    }
    if (!target) break;
    used.push(target.id);
    pairs.push({ taskId: task.id, target });
  }
  const assigned = new Set(pairs.map(pair => pair.taskId));
  return { strategy, pairs, unassigned: tasks.filter(task => !assigned.has(task.id)) };
}

export function assignTask(store, taskId, target, strategy = 'manual') {
  const task = taskById(store, taskId);
  if (!task || !target) return null;
  const bot = target.kind === 'bot';
  updateDispatch(store, taskId, {
    state: 'queued',
    trigger: bot ? 'bot' : 'manual',
    agentId: target.agentId || '',
    agentName: target.agentName || target.agentId || '',
    projectId: target.projectId || '',
    projectName: target.projectName || '',
    deviceKey: target.deviceKey || '',
    workspacePath: target.workspacePath || '',
    model: target.model || '',
    prompt: target.prompt || '',
    botId: target.botId || '',
    botName: target.botName || '',
    assignment: { poolId: target.id, name: target.name, strategy, at: Date.now() },
  });
  return task.dispatch;
}

export function applyAssignments(store, pairs, strategy = 'manual') {
  let count = 0;
  for (const pair of pairs) {
    if (assignTask(store, pair.taskId, pair.target, strategy)) count += 1;
  }
  return count;
}

/** Today's open tasks that no run has claimed yet, focus and overdue first. */
export function autopilotCandidates(store, today = dayKey()) {
  const tasks = store.tasks.filter(task => !task.done
    && task.day === today
    && task.dispatch?.state !== 'running'
    && task.dispatch?.state !== 'queued'
    && task.dispatch?.state !== 'accepted'
    && task.execution !== 'manual'
    && !task.blocked);
  return tasks.sort((left, right) => {
    if (left.focus !== right.focus) return left.focus ? -1 : 1;
    const dueLeft = left.due || '9999-99-99';
    const dueRight = right.due || '9999-99-99';
    if (dueLeft !== dueRight) return dueLeft < dueRight ? -1 : 1;
    return left.order - right.order;
  });
}

/** Assigned agent tasks that are waiting for a launch (autopilot's second pass). */
export function queuedAgentTasks(store, today = dayKey()) {
  return store.tasks.filter(task => !task.done
    && task.day === today
    && task.dispatch?.state === 'queued'
    && (!task.dispatch?.botId)
    && task.dispatch?.agentId
    && task.dispatch?.projectId)
    .sort((left, right) => (left.dispatch?.assignment?.at ?? 0) - (right.dispatch?.assignment?.at ?? 0));
}

export function poolSummary(store) {
  const pool = poolTargets(store, { includeDisabled: true });
  return {
    total: pool.length,
    enabled: pool.filter(target => target.enabled !== false).length,
    agents: pool.filter(target => target.kind !== 'bot').length,
    bots: pool.filter(target => target.kind === 'bot').length,
  };
}

// ---------------------------------------------------------------- recurrence & quick add

function normalizeExternal(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const system = toText(raw.system).trim();
  const id = toText(raw.id).trim();
  if (!system || !id) return null;
  return {
    system,
    id,
    url: toText(raw.url),
    workspaceId: toText(raw.workspaceId),
    title: toText(raw.title),
    modified: toText(raw.modified),
  };
}

export function taskByExternal(store, system, id) {
  return store.tasks.find(task => task.external?.system === system && task.external?.id === String(id)) ?? null;
}

function normalizeChecklist(raw) {
  const list = [];
  for (const item of Array.isArray(raw) ? raw : []) {
    if (!item || typeof item !== 'object') continue;
    const text = toText(item.text).trim();
    if (!text) continue;
    list.push({
      id: toText(item.id) || `c${list.length + 1}`,
      text,
      done: toBool(item.done, false),
    });
    if (list.length >= 50) break;
  }
  return list;
}

/** The next planned day for a repeating task. */
export function nextOccurrence(day, repeat) {
  const base = isValidDay(day) ? day : dayKey();
  if (repeat === 'daily') return addDays(base, 1);
  if (repeat === 'weekdays') {
    let next = addDays(base, 1);
    while (weekdayIndex(next) >= 5) next = addDays(next, 1);
    return next;
  }
  if (repeat === 'weekly') return addDays(base, 7);
  if (repeat === 'monthly') {
    const date = parseDay(base);
    if (!date) return '';
    const nextMonth = new Date(date.getFullYear(), date.getMonth() + 1, 1);
    const lastDay = new Date(nextMonth.getFullYear(), nextMonth.getMonth() + 1, 0).getDate();
    return dayKey(new Date(nextMonth.getFullYear(), nextMonth.getMonth(), Math.min(date.getDate(), lastDay)));
  }
  return '';
}

const WEEKDAY_WORDS = { 一: 0, 二: 1, 三: 2, 四: 3, 五: 4, 六: 5, 日: 6, 天: 6 };

/** "今天 / 明天 / 周五 / 下周一 / 12-15 / 12月15日 / 2026-12-15" → day key, or ''. */
export function parseNaturalDate(token, today = dayKey()) {
  const text = String(token ?? '').trim();
  if (!text) return '';
  if (text === '今天' || text === '今日') return today;
  if (text === '明天' || text === '明日') return addDays(today, 1);
  if (text === '后天') return addDays(today, 2);
  if (text === '大后天') return addDays(today, 3);
  if (text === '昨天') return addDays(today, -1);

  let match = /^(下+)?(?:周|星期)([一二三四五六日天])$/.exec(text);
  if (match) {
    const weeks = match[1] ? match[1].length : 0;
    const target = WEEKDAY_WORDS[match[2]];
    if (weeks > 0) return addDays(weekStart(today), weeks * 7 + target);
    return addDays(today, (target - weekdayIndex(today) + 7) % 7);
  }
  match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(text);
  if (match) return validDateKey(Number(match[1]), Number(match[2]), Number(match[3]));
  match = /^(\d{1,2})[-/](\d{1,2})$/.exec(text);
  if (match) {
    const date = parseDay(today);
    const year = date ? date.getFullYear() : new Date().getFullYear();
    return validDateKey(year, Number(match[1]), Number(match[2]));
  }
  match = /^(\d{1,2})月(\d{1,2})日?$/.exec(text);
  if (match) {
    const date = parseDay(today);
    const year = date ? date.getFullYear() : new Date().getFullYear();
    return validDateKey(year, Number(match[1]), Number(match[2]));
  }
  return '';
}

function validDateKey(year, month, day) {
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return '';
  return dayKey(date);
}

/**
 * Quick capture: "写周报 明天 #工作 !重要 ~12-15 *".
 * Dates set the planned day (`~` sets the due date), `#name` the project, `!`/`!!` the priority,
 * `*` marks today's focus. Returns the cleaned title plus what it recognised.
 */
export function parseQuickAdd(text, options = {}) {
  const today = options.today ?? dayKey();
  const projects = options.projects ?? [];
  const result = { title: '', day: '', due: '', priority: 0, projectId: '', projectName: '', focus: false, estimate: 0 };
  const rest = [];
  for (const token of String(text ?? '').trim().split(/\s+/)) {
    if (!token) continue;
    if (token.startsWith('#') && token.length > 1) {
      result.projectName = token.slice(1);
      continue;
    }
    if (token === '*') {
      result.focus = true;
      continue;
    }
    if (/^!+$/.test(token)) {
      result.priority = Math.max(result.priority, token.length >= 2 ? 2 : 1);
      continue;
    }
    if (token.startsWith('!')) {
      const value = token.slice(1);
      if (/^(急|紧急|urgent|high|p0|p1)$/i.test(value)) result.priority = Math.max(result.priority, 2);
      else if (/^(重|重要|important|medium|p2)$/i.test(value)) result.priority = Math.max(result.priority, 1);
      else if (/^[012]$/.test(value)) result.priority = Math.max(result.priority, Number(value));
      else rest.push(token);
      continue;
    }
    if (token.startsWith('~')) {
      const due = parseNaturalDate(token.slice(1), today);
      if (due) {
        result.due = due;
        continue;
      }
    }
    if (!result.estimate && /^\d+(?:\.\d+)?(?:m|min|h|hr|分钟|小时)$/i.test(token)) {
      const minutes = parseEstimate(token);
      if (minutes) {
        result.estimate = minutes;
        continue;
      }
    }
    if (!result.day) {
      const day = parseNaturalDate(token, today);
      if (day) {
        result.day = day;
        continue;
      }
    }
    rest.push(token);
  }
  result.title = rest.join(' ').trim();
  if (result.projectName) {
    const project = projects.find(entry => entry.name === result.projectName)
      ?? projects.find(entry => entry.name.toLowerCase() === result.projectName.toLowerCase());
    if (project) result.projectId = project.id;
  }
  return result;
}

// ---------------------------------------------------------------- estimates, capacity, views

function clampEstimate(value) {
  const minutes = Math.round(toNumber(value, 0));
  if (!Number.isFinite(minutes) || minutes <= 0) return 0;
  return Math.min(1440, minutes);
}

/** "45" / "45m" / "1h" / "1.5h" / "90分钟" → minutes; '' / garbage → 0. */
export function parseEstimate(value) {
  if (typeof value === 'number') return clampEstimate(value);
  const text = String(value ?? '').trim().toLowerCase();
  if (!text) return 0;
  let match = /^(\d+(?:\.\d+)?)\s*(m|min|mins|分钟|分)$/.exec(text);
  if (match) return clampEstimate(Number(match[1]));
  match = /^(\d+(?:\.\d+)?)\s*(h|hr|hrs|hour|hours|小时|时)$/.exec(text);
  if (match) return clampEstimate(Number(match[1]) * 60);
  match = /^(\d+(?:\.\d+)?)$/.exec(text);
  if (match) return clampEstimate(Number(match[1]));
  return 0;
}

/** Compact duration: 0 → "", 45 → "45m", 90 → "1h30m", 120 → "2h". */
export function formatMinutes(minutes) {
  const total = Math.max(0, Math.round(Number(minutes) || 0));
  if (!total) return '';
  const hours = Math.floor(total / 60);
  const rest = total % 60;
  if (!hours) return `${rest}m`;
  return rest ? `${hours}h${rest}m` : `${hours}h`;
}

export function dayEstimate(store, day) {
  let planned = 0;
  let done = 0;
  let spent = 0;
  for (const task of store.tasks) {
    if (task.day !== day) continue;
    const minutes = Math.max(0, task.estimate || 0);
    planned += minutes;
    if (task.done) done += minutes;
    spent += elapsedSeconds(task) / 60;
  }
  return { planned, done, open: Math.max(0, planned - done), spent: Math.round(spent) };
}

/** How the planned minutes compare with the configured capacity. */
export function capacityState(store, day, capacityMinutes = store.settings.capacityMinutes) {
  const estimate = dayEstimate(store, day);
  const capacity = Math.max(0, Number(capacityMinutes) || 0);
  const ratio = capacity > 0 ? estimate.planned / capacity : 0;
  return {
    ...estimate,
    capacity,
    ratio,
    over: capacity > 0 && estimate.planned > capacity,
    overBy: capacity > 0 ? Math.max(0, estimate.planned - capacity) : 0,
  };
}

export function completeTasks(store, taskIds) {
  let count = 0;
  for (const id of taskIds ?? []) {
    const task = taskById(store, id);
    if (!task || task.done) continue;
    setTaskDone(store, id, true);
    count += 1;
  }
  return count;
}

export function moveTasksToDay(store, taskIds, day) {
  if (!isValidDay(day)) return 0;
  let count = 0;
  for (const id of taskIds ?? []) {
    const task = taskById(store, id);
    if (!task || task.day === day) continue;
    updateTask(store, id, { day });
    count += 1;
  }
  return count;
}

/** Deletes tasks and returns snapshots (id, index, task) so the UI can offer one undo. */
export function deleteTasks(store, taskIds) {
  const wanted = new Set(taskIds ?? []);
  const snapshots = [];
  store.tasks = store.tasks.filter((task, index) => {
    if (!wanted.has(task.id)) return true;
    snapshots.push({ index, task: { ...task } });
    return false;
  });
  return snapshots;
}

export function restoreTasks(store, snapshots) {
  const ordered = [...(snapshots ?? [])].sort((left, right) => left.index - right.index);
  for (const snapshot of ordered) {
    if (taskById(store, snapshot.task.id)) continue;
    store.tasks.splice(Math.max(0, Math.min(snapshot.index, store.tasks.length)), 0, snapshot.task);
  }
}

function normalizeViews(raw) {
  const views = [];
  const seen = new Set();
  for (const item of Array.isArray(raw) ? raw : []) {
    if (!item || typeof item !== 'object') continue;
    const name = toText(item.name).trim();
    if (!name) continue;
    let id = toText(item.id).trim();
    if (!id || seen.has(id)) id = `v${views.length + 1}${Date.now().toString(36).slice(-3)}`;
    seen.add(id);
    views.push({
      id,
      name,
      filter: ['open', 'all', 'done'].includes(item.filter) ? item.filter : 'open',
      projectId: toText(item.projectId) || 'all',
      query: toText(item.query),
      createdAt: toNumber(item.createdAt, Date.now()),
    });
    if (views.length >= 30) break;
  }
  return views;
}

export function addView(store, input = {}) {
  const views = normalizeViews([{ ...input, id: '' }]);
  if (!views.length) return null;
  const view = { ...views[0], id: `v${Date.now().toString(36)}${Math.floor(Math.random() * 1000)}` };
  store.settings.views = [...store.settings.views, view].slice(-30);
  return view;
}

export function removeView(store, viewId) {
  const before = store.settings.views.length;
  store.settings.views = store.settings.views.filter(view => view.id !== viewId);
  return store.settings.views.length !== before;
}

export function viewMatches(view, state = {}) {
  return (view.filter ?? 'open') === (state.filter ?? 'open')
    && (view.projectId ?? 'all') === (state.projectId ?? 'all')
    && (view.query ?? '') === (state.query ?? '');
}

// ---------------------------------------------------------------- capacity-aware queueing

/** Minutes still free today, and what is already planned. */
export function remainingCapacity(store, day, capacityMinutes = store.settings.capacityMinutes) {
  const state = capacityState(store, day, capacityMinutes);
  return {
    capacity: state.capacity,
    planned: state.planned,
    remaining: state.capacity > 0 ? Math.max(0, state.capacity - state.planned) : Infinity,
  };
}

/**
 * Today's tasks autopilot may start now: respects the run limit and, when `respectCapacity`, the
 * remaining minutes. Tasks without an estimate always pass (there is nothing to compare).
 */
export function planAutopilot(store, options = {}) {
  const day = options.today ?? dayKey();
  const respect = options.respectCapacity !== false;
  const capacity = Math.max(0, Number(options.capacityMinutes ?? store.settings.capacityMinutes) || 0);
  const limit = Math.max(1, Number(options.limit) || 1);
  const state = capacityState(store, day, capacity);
  // Capacity already consumed by finished work and runs that are in flight; the candidates below are not counted yet.
  const committed = store.tasks
    .filter(task => task.day === day && (task.done || ['running', 'queued'].includes(task.dispatch?.state)))
    .reduce((sum, task) => sum + Math.max(0, task.estimate || 0), 0);
  let remaining = capacity > 0 ? Math.max(0, capacity - committed) : Infinity;
  const tasks = [];
  const skipped = [];
  for (const task of autopilotCandidates(store, day)) {
    if (tasks.length >= limit) {
      skipped.push({ id: task.id, reason: 'limit' });
      continue;
    }
    const estimate = Math.max(0, task.estimate || 0);
    if (respect && capacity > 0 && estimate > remaining) {
      skipped.push({ id: task.id, reason: 'capacity' });
      continue;
    }
    tasks.push(task);
    if (Number.isFinite(remaining)) remaining = Math.max(0, remaining - estimate);
  }
  return {
    tasks,
    skipped,
    capacity,
    planned: state.planned,
    remaining: Number.isFinite(remaining) ? remaining : 0,
    capacitySkipped: skipped.filter(entry => entry.reason === 'capacity').map(entry => entry.id),
  };
}

/** Running count per pool target, for showing load in the pool dialog. */
export function poolLoad(store) {
  const load = new Map();
  for (const task of runningTasks(store)) {
    const key = `${task.dispatch?.projectId ?? ''}|${task.dispatch?.workspacePath ?? ''}`;
    load.set(key, (load.get(key) ?? 0) + 1);
  }
  return poolTargets(store, { includeDisabled: true }).map(target => ({
    id: target.id,
    name: target.name,
    running: load.get(`${target.projectId}|${target.workspacePath ?? ''}`) ?? 0,
  }));
}

// ---------------------------------------------------------------- code-project bindings & templates

/** Binds a todo project to an Octopus code project (and optionally one of its worktrees). */
export function setProjectBinding(store, projectId, binding = {}) {
  const project = store.projects.find(entry => entry.id === projectId);
  if (!project) return null;
  project.bindingProjectId = toText(binding.projectId);
  project.bindingProjectName = toText(binding.projectName);
  project.bindingWorkspacePath = toText(binding.workspacePath);
  return project;
}

function normalizeTemplates(raw) {
  const templates = [];
  const seen = new Set();
  for (const item of Array.isArray(raw) ? raw : []) {
    if (!item || typeof item !== 'object') continue;
    const title = toText(item.title).trim();
    const name = toText(item.name).trim() || title;
    if (!name) continue;
    let id = toText(item.id).trim();
    if (!id || seen.has(id)) id = `m${templates.length + 1}${Date.now().toString(36).slice(-3)}`;
    seen.add(id);
    templates.push({
      id,
      name,
      title,
      notes: toText(item.notes),
      projectId: toText(item.projectId),
      priority: [0, 1, 2].includes(toNumber(item.priority, 0)) ? toNumber(item.priority, 0) : 0,
      repeat: REPEAT_MODES.includes(item.repeat) ? item.repeat : '',
      execution: item.execution === 'manual' ? 'manual' : 'auto',
      estimate: clampEstimate(item.estimate),
      checklist: (Array.isArray(item.checklist) ? item.checklist : [])
        .map(entry => (typeof entry === 'string' ? entry.trim() : toText(entry?.text).trim()))
        .filter(Boolean)
        .slice(0, 50),
      createdAt: toNumber(item.createdAt, Date.now()),
    });
    if (templates.length >= 50) break;
  }
  return templates;
}

export function addTemplate(store, input = {}) {
  const [template] = normalizeTemplates([{ ...input, id: '' }]);
  if (!template) return null;
  const copy = { ...template, id: `m${Date.now().toString(36)}${Math.floor(Math.random() * 1000)}` };
  store.templates = [...(store.templates ?? []), copy].slice(-50);
  return copy;
}

export function removeTemplate(store, templateId) {
  const before = (store.templates ?? []).length;
  store.templates = (store.templates ?? []).filter(template => template.id !== templateId);
  return store.templates.length !== before;
}

/** addTask() input for a template, planned for `day` (defaults to today). */
export function templateToInput(template, options = {}) {
  return {
    title: template.title || template.name,
    notes: template.notes,
    projectId: options.projectId || template.projectId || undefined,
    day: options.day || dayKey(),
    due: options.due || '',
    priority: template.priority,
    repeat: template.repeat,
    execution: template.execution,
    estimate: template.estimate,
    checklist: (template.checklist ?? []).map(text => ({ text, done: false })),
  };
}

// ---------------------------------------------------------------- run reconciliation & load caps

/** Running count per agent and per code project, used to cap parallel work. */
export function runningLoad(store) {
  const byAgent = new Map();
  const byProject = new Map();
  for (const task of runningTasks(store)) {
    const agentId = task.dispatch?.agentId || '';
    const projectId = task.dispatch?.projectId || '';
    if (agentId) byAgent.set(agentId, (byAgent.get(agentId) ?? 0) + 1);
    if (projectId) byProject.set(projectId, (byProject.get(projectId) ?? 0) + 1);
  }
  return { byAgent, byProject };
}

/**
 * After an app/plugin restart or reload, a task may still say "running" although its session is gone.
 * Live sessions that are idle are treated as finished. Returns how many were repaired.
 */
export function reconcileRuns(store, liveSessionIds, options = {}) {
  const live = new Set(liveSessionIds ?? []);
  const idle = new Set(options.idleIds ?? []);
  let interrupted = 0;
  let recovered = 0;
  for (const task of store.tasks) {
    if (task.dispatch?.state !== 'running') continue;
    const sessionId = task.dispatch.sessionId;
    if (!sessionId || !live.has(sessionId)) {
      finishRun(store, task.id, {
        error: options.interruptedMessage || '应用重启后找不到这次执行的会话',
        stopReason: 'interrupted',
      });
      interrupted += 1;
    } else if (idle.has(sessionId)) {
      finishRun(store, task.id, { stopReason: 'recovered' });
      recovered += 1;
    }
  }
  return { interrupted, recovered };
}

/** True when the target's agent or project already reached its cap. */
export function targetAtCapacity(store, target, options = {}) {
  if (!target || target.kind === 'bot') return false;
  const load = runningLoad(store);
  const maxAgent = Number(options.maxPerAgent);
  const maxProject = Number(options.maxPerProject);
  if (Number.isFinite(maxAgent) && maxAgent > 0 && (load.byAgent.get(target.agentId) ?? 0) >= maxAgent) return true;
  if (Number.isFinite(maxProject) && maxProject > 0 && (load.byProject.get(target.projectId) ?? 0) >= maxProject) return true;
  return false;
}

// ---------------------------------------------------------------- tags, blocking and timers

function normalizeTags(raw) {
  const list = [];
  const source = typeof raw === 'string' ? raw.split(/[,，;；\s]+/) : Array.isArray(raw) ? raw : [];
  for (const entry of source) {
    const tag = toText(entry).trim().replace(/^#+/, '').trim();
    if (!tag || tag.length > 24) continue;
    if (list.some(existing => existing.toLowerCase() === tag.toLowerCase())) continue;
    list.push(tag);
    if (list.length >= 8) break;
  }
  return list;
}

/** Seconds tracked on a task, including the running segment. */
export function elapsedSeconds(task, now = Date.now()) {
  const base = Math.max(0, Number(task?.spentSeconds) || 0);
  if (!task?.timerStartedAt) return base;
  return base + Math.max(0, Math.floor((now - task.timerStartedAt) / 1000));
}

export function startTimer(store, taskId, at = Date.now()) {
  const task = taskById(store, taskId);
  if (!task || task.done || task.timerStartedAt) return task;
  task.timerStartedAt = at;
  return task;
}

export function pauseTimer(store, taskId, at = Date.now()) {
  const task = taskById(store, taskId);
  if (!task || !task.timerStartedAt) return task;
  task.spentSeconds = elapsedSeconds(task, at);
  task.timerStartedAt = 0;
  return task;
}

/** Stops every running timer (used on activation so a restart does not count idle hours). */
export function pauseAllTimers(store, at = Date.now()) {
  let paused = 0;
  for (const task of store.tasks) {
    if (!task.timerStartedAt) continue;
    task.spentSeconds = elapsedSeconds(task, at);
    task.timerStartedAt = 0;
    paused += 1;
  }
  return paused;
}

export function runningTimerCount(store) {
  return store.tasks.filter(task => task.timerStartedAt).length;
}

// ---------------------------------------------------------------- reminders & digest

/** Everything a daily reminder or a bot digest needs, in one shape. */
export function dailyDigest(store, today = dayKey()) {
  const stats = dayStats(store, today);
  const capacity = capacityState(store, today);
  return {
    day: today,
    stats,
    capacity,
    review: store.tasks.filter(task => task.dispatch?.state === 'review'),
    blocked: store.tasks.filter(task => !task.done && task.blocked),
    overdue: store.tasks.filter(task => !task.done && dueState(task, today).kind === 'overdue'),
    focus: tasksOn(store, today, { filter: 'open' }).filter(task => task.focus),
    queued: store.tasks.filter(task => task.dispatch?.state === 'queued' && !task.done),
  };
}

/** "09:30" → minutes since midnight, or null. */
export function parseClock(text) {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(text ?? '').trim());
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

/** True when the daily reminder is due and has not been shown today. */
export function reminderDue(store, now = new Date()) {
  const reminders = store.settings.reminders;
  if (!reminders?.enabled) return false;
  const today = dayKey(now);
  if (reminders.lastShownDay === today) return false;
  const target = parseClock(reminders.time);
  if (target === null) return false;
  return now.getHours() * 60 + now.getMinutes() >= target;
}

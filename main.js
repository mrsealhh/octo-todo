// Octo Todo — a calm, day-first personal to-do board for Octopus.
//
// Design notes live in docs/design.md: Things 3's quiet single-day focus, Todoist's fast capture and
// projects, Sunsama's daily roll-over ritual, Linear's compact rows and keyboard reach. Everything is
// stored as one JSON document in ctx.globalState, so the board survives restarts with no external service.

import * as octopus from 'octopus';
import {
  PRIORITIES,
  PROJECT_COLORS,
  addDays,
  addProject,
  addTask,
  createdLabel,
  createStore,
  dayKey,
  dayNumber,
  dayStats,
  deleteProject,
  deleteTask,
  dueState,
  duplicateTask,
  formatFullDate,
  groupByProject,
  isValidDay,
  normalizeStore,
  relativeDayLabel,
  renameProject,
  reorderTask,
  rollover,
  rolloverCandidates,
  setDefaultProject,
  setProjectColor,
  setTaskDone,
  summarize,
  taskById,
  tasksOn,
  toAgentJson,
  updateTask,
  weekdayIndex as weekdayOf,
  WEEKDAY_SHORT,
  weekDays,
} from './core.js';

const {
  agents,
  commands,
  config,
  env,
  mcp,
  panels,
  sidebar,
  statusBar,
  ui,
  views,
  workspace,
} = octopus;

const PLUGIN_ID = 'mrsealhh.todo';
const VIEW_ID = `${PLUGIN_ID}.board`;
const PANEL_ID = `${PLUGIN_ID}.panel`;
const SECTION_ID = `${PLUGIN_ID}.sidebar`;
const STATUS_ID = `${PLUGIN_ID}.status`;
const DATA_KEY = 'todo.data.v1';

const KEY = {
  showCompleted: `${PLUGIN_ID}.showCompleted`,
  rollover: `${PLUGIN_ID}.rollover`,
};

const CMD = {
  openBoard: `${PLUGIN_ID}.openBoard`,
  openPanel: `${PLUGIN_ID}.openPanel`,
  quickAdd: `${PLUGIN_ID}.quickAdd`,
  addToToday: `${PLUGIN_ID}.addToToday`,
};

const ROLLOVER_MODES = ['ask', 'auto', 'off'];
const PANEL_LIMIT = 8;
const SIDEBAR_LIMIT = 3;
const MAX_FOCUS = 3;

// ---------------------------------------------------------------- state

let ctx = null;
let store = createStore();
let ready = false;
let statusItem = null;
let saveTimer = null;
const surfaces = new Set();

const uiState = {
  day: dayKey(),
  followToday: true,
  filter: 'open',
  project: 'all',
  query: '',
  showDone: true,
  composer: { text: '', projectId: '', due: '', rev: 0 },
};

function t(zh, en) {
  return String(env.language ?? '').startsWith('zh') ? zh : en;
}

function effectiveDay() {
  return uiState.followToday ? dayKey() : uiState.day;
}

function defaultProjectId() {
  const wanted = store.settings.defaultProjectId;
  return store.projects.some(project => project.id === wanted) ? wanted : 'inbox';
}

function projectName(projectId) {
  return (store.projects.find(project => project.id === projectId) ?? store.projects[0])?.name ?? '';
}

function projectColor(projectId) {
  return (store.projects.find(project => project.id === projectId) ?? store.projects[0])?.color ?? 'secondary';
}

function projectOptions() {
  return store.projects.map(project => ({ value: project.id, label: project.name }));
}

const DUE_OPTIONS = [
  { value: '', label: '不设截止' },
  { value: 'today', label: '今天截止' },
  { value: 'tomorrow', label: '明天截止' },
  { value: 'week', label: '一周后截止' },
];

/** The host's date picker has no label slot, so pair it with a caption. */
function labeled(label, control) {
  return ui.column({ gap: 0.2 }, [
    ui.text(label, { variant: 'caption', color: 'muted' }),
    control,
  ]);
}

function projectDot(color) {
  return ui.column({ width: 8, height: 8, radius: 999, background: color });
}

// ---------------------------------------------------------------- persistence

async function loadStore() {
  try {
    const raw = await ctx.globalState.get(DATA_KEY);
    store = normalizeStore(raw);
  } catch (error) {
    ctx.log?.warn?.(`load failed: ${error?.message ?? error}`);
    store = createStore();
  }
  if (!uiState.composer.projectId) uiState.composer.projectId = defaultProjectId();
  ready = true;
}

function saveSoon(delay = 350) {
  if (!ctx || !ready) return;
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    void persist();
  }, delay);
}

async function persist() {
  try {
    await ctx.globalState.set(DATA_KEY, store);
  } catch (error) {
    ui.toast(t(`保存失败：${error?.message ?? error}`, `Could not save: ${error?.message ?? error}`), { kind: 'error' });
  }
}

function commit(options = {}) {
  saveSoon();
  if (options.toast) ui.toast(options.toast, { kind: options.kind ?? 'success' });
  refreshSurfaces();
}

function readSettings() {
  const show = config.get(KEY.showCompleted);
  store.settings.showCompleted = show === undefined ? store.settings.showCompleted !== false : !!show;
  const mode = config.get(KEY.rollover);
  if (ROLLOVER_MODES.includes(mode)) store.settings.rollover = mode;
}

// ---------------------------------------------------------------- board data

function currentGroups() {
  const day = effectiveDay();
  const all = tasksOn(store, day, {
    projectId: uiState.project,
    filter: 'all',
    query: uiState.query,
  });
  const open = all.filter(task => !task.done);
  const done = all.filter(task => task.done);
  const groups = groupByProject(store, uiState.filter === 'done' ? done : uiState.filter === 'all' ? all : open);
  return { day, groups, doneTasks: uiState.filter === 'open' ? done : [] };
}

// ---------------------------------------------------------------- activate

export async function activate(pluginCtx) {
  ctx = pluginCtx;
  await loadStore();
  readSettings();

  ctx.subscriptions.push(boardRegistration, panelRegistration, sectionRegistration);

  ctx.subscriptions.push(commands.register(CMD.openBoard, () => openBoard()));
  ctx.subscriptions.push(commands.register(CMD.openPanel, () => panels.open(PANEL_ID)));
  ctx.subscriptions.push(commands.register(CMD.quickAdd, () => void quickAddDialog()));
  ctx.subscriptions.push(commands.register(CMD.addToToday, () => openEditor(null, dayKey())));

  ctx.subscriptions.push(config.onDidChange(guarded('config change', () => {
    readSettings();
    refreshSurfaces();
  })));

  ctx.subscriptions.push(registerTools());
  ctx.subscriptions.push(registerContextProvider());

  statusItem = statusBar.create(STATUS_ID);
  statusItem.onClick = () => void openBoard();
  ctx.subscriptions.push(statusItem);

  await maybeRollover();
  store.settings.lastOpenedDay = dayKey();
  saveSoon(0);
  updateStatusBar();
  refreshSurfaces();

  // First run: open the board once, so the entry point is obvious even with the status bar hidden.
  try {
    if ((await ctx.globalState.get('openedOnce')) !== true) {
      await ctx.globalState.set('openedOnce', true);
      setTimeout(() => { void openBoard(); }, 1500);
    }
  } catch {
    // no storage: the board is still reachable from the status bar and sidebar
  }
}

export function deactivate() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = null;
  surfaces.clear();
  statusItem = null;
}

async function maybeRollover() {
  const today = dayKey();
  const candidates = rolloverCandidates(store, today);
  if (!candidates.length) return;
  if (store.settings.rollover === 'auto') {
    const moved = rollover(store, today);
    if (moved) {
      saveSoon();
      ui.toast(t(`已把 ${moved} 项未完成顺延到今天`, `Carried ${moved} unfinished task(s) to today`), { kind: 'info' });
    }
  }
  // "ask": the board shows a roll-over banner until the user decides.
}

// ---------------------------------------------------------------- status bar & panel badge

function updateStatusBar() {
  try {
    if (!statusItem) return;
    const today = dayKey();
    const stats = dayStats(store, today);
    const overdue = stats.overdue;
    statusItem.update({
      visible: true,
      icon: 'lucide:list-todo',
      text: stats.open === 0 ? t('今天已清空', 'Today clear') : `${stats.open} 项待办`,
      level: stats.open === 0 ? 'success' : overdue > 0 ? 'warning' : 'default',
      tooltip: t(
        `${summarize(store, today)}\n点击打开今日待办`,
        `${summarize(store, today)}\nClick to open today's list`,
      ),
    });
    panels.setBadge(PANEL_ID, stats.open > 0 ? String(stats.open) : null, {
      color: overdue > 0 ? 'warning' : 'accent',
      tooltip: t('今日待办', "Today's tasks"),
    });
  } catch (error) {
    ctx?.log?.warn?.(`status bar failed: ${error?.message ?? error}`);
  }
}

function refreshSurfaces() {
  updateStatusBar();
  for (const surface of surfaces) {
    try {
      surface.invalidate();
    } catch {
      // the view was closed while we were updating
    }
  }
}

function guarded(label, callback) {
  return (...args) => {
    try {
      const result = callback(...args);
      if (result && typeof result.then === 'function') {
        result.catch(error => ctx?.log?.warn?.(`${label} failed: ${error?.message ?? error}`));
      }
      return result;
    } catch (error) {
      ctx?.log?.warn?.(`${label} failed: ${error?.message ?? error}`);
    }
  };
}

function safeRender(label, render) {
  return () => {
    try {
      return render();
    } catch (error) {
      return ui.column({ gap: 0.8, padding: 1.5 }, [
        ui.alert({
          kind: 'danger',
          title: t('界面渲染失败', 'The board failed to render'),
          description: String(error?.message ?? error),
        }),
        ui.button({ label: t('重试', 'Retry'), size: 'sm', onClick: () => refreshSurfaces() }),
      ]);
    }
  };
}

async function openBoard() {
  try {
    await workspace.openView(VIEW_ID);
  } catch (error) {
    ui.toast(t(`无法打开待办面板：${error?.message ?? error}`, `Could not open the todo board: ${error?.message ?? error}`), {
      kind: 'error',
    });
  }
}

// ---------------------------------------------------------------- surfaces

function openSurface(kind, viewCtx) {
  const surface = { kind, invalidate: () => viewCtx.invalidate() };
  surfaces.add(surface);
  const disposable = viewCtx.onDidChangeVisibility(guarded('visibility', visible => {
    if (visible) refreshSurfaces();
  }));
  const resized = kind === 'board'
    ? viewCtx.onDidResize(guarded('resize', () => viewCtx.invalidate()))
    : null;
  return {
    render: safeRender(kind, () => {
      if (!ready) return renderLoading();
      return kind === 'panel' ? renderPanel() : kind === 'sidebar' ? renderSidebar() : renderBoard(viewCtx);
    }),
    dispose() {
      disposable?.dispose?.();
      resized?.dispose?.();
      surfaces.delete(surface);
    },
  };
}

const boardRegistration = views.register(VIEW_ID, { open: viewCtx => openSurface('board', viewCtx) });
const panelRegistration = panels.register(PANEL_ID, { open: viewCtx => openSurface('panel', viewCtx) });
const sectionRegistration = sidebar.registerSection(SECTION_ID, { open: viewCtx => openSurface('sidebar', viewCtx) });

// ---------------------------------------------------------------- board

function renderLoading() {
  return ui.column({ gap: 1, padding: 2 }, [
    ui.skeleton({ lines: 3 }),
    ui.skeleton({ lines: 5 }),
  ]);
}

function renderBoard(viewCtx) {
  const width = Number(viewCtx?.size?.width ?? 0);
  const compact = width > 0 && width < 660;
  const wide = width === 0 || width >= 1000;
  const day = effectiveDay();
  const today = dayKey();
  const stats = dayStats(store, day);
  const { groups, doneTasks } = currentGroups();

  const body = ui.column({
    gap: compact ? 1.2 : 1.6,
    padding: compact ? [1.5, 1.25] : [2.5, 3],
    width: wide ? 880 : 'fill',
    grow: wide ? 0 : 1,
  }, [
    boardHeader(day, today, stats, compact),
    weekStrip(day, today),
    statsRow(stats, compact),
    rolloverBanner(day, today),
    composerCard(compact),
    filtersRow(compact),
    groups.length === 0 && doneTasks.length === 0
      ? emptyBoard(day)
      : ui.column({ gap: compact ? 1 : 1.3 }, groups.map(group => groupBlock(group, compact))),
    uiState.filter === 'open'
      ? completedSection(doneTasks)
      : null,
    boardFooter(),
  ]);

  return ui.scroll({ direction: 'vertical' }, ui.row({ justify: 'center', align: 'start' }, body));
}

function boardHeader(day, today, stats, compact) {
  const isToday = day === today;
  const title = isToday ? t('今天', 'Today') : relativeDayLabel(day, today);
  const subtitle = [
    formatFullDate(day),
    stats.open > 0 ? t(`${stats.open} 项待办`, `${stats.open} open`) : t('没有待办', 'nothing open'),
    stats.done > 0 ? t(`已完成 ${stats.done}`, `${stats.done} done`) : null,
    stats.overdue > 0 ? t(`${stats.overdue} 项逾期`, `${stats.overdue} overdue`) : null,
  ].filter(Boolean).join(' · ');

  return ui.column({ gap: 0.9 }, [
    ui.row({ gap: 0.75, align: 'center', wrap: false }, [
      ui.column({ gap: 0.3, grow: 1 }, [
        ui.row({ gap: 0.5, align: 'center' }, [
          ui.text(title, { variant: 'title' }),
          isToday && stats.total > 0 ? ui.badge(`${stats.done}/${stats.total}`, { color: stats.open === 0 ? 'success' : 'accent' }) : null,
          stats.focus > 0 ? ui.icon('lucide:flag', { size: 'xs', color: 'warning', tooltip: t('有今日焦点', 'focus set') }) : null,
        ]),
        ui.text(subtitle, { variant: 'caption', color: 'secondary', truncate: true }),
      ]),
      ui.iconButton({
        icon: 'lucide:chevron-left',
        size: 'sm',
        tooltip: t('前一天', 'Previous day'),
        onClick: () => goDay(addDays(day, -1)),
      }),
      ui.iconButton({
        icon: 'lucide:chevron-right',
        size: 'sm',
        tooltip: t('后一天', 'Next day'),
        onClick: () => goDay(addDays(day, 1)),
      }),
      isToday ? null : ui.button({ label: t('回今天', 'Today'), variant: 'ghost', size: 'sm', onClick: () => goToday() }),
      ui.button({
        label: compact ? '' : t('新建', 'New'),
        icon: 'lucide:plus',
        variant: 'primary',
        size: 'sm',
        tooltip: t('新建待办', 'New task'),
        onClick: () => openEditor(null, day),
      }),
    ]),
  ]);
}

function weekStrip(day, today) {
  const days = weekDays(day);
  return ui.row({ gap: 0.4 }, days.map(date => {
    const selected = date === day;
    const isToday = date === today;
    const stats = dayStats(store, date);
    return ui.column({
      key: `day:${date}`,
      gap: 0.15,
      padding: [0.55, 0.1],
      radius: 8,
      align: 'center',
      grow: 1,
      background: selected ? 'surfaceMuted' : undefined,
      border: isToday ? 'accent' : undefined,
      onClick: () => goDay(date),
      tooltip: stats.total ? t(`${stats.open} 项待办`, `${stats.open} open`) : '',
    }, [
      ui.text(WEEKDAY_SHORT[weekdayOf(date)], {
        variant: 'caption',
        align: 'center',
        color: selected || isToday ? 'accent' : 'muted',
      }),
      ui.text(String(dayNumber(date)), {
        variant: isToday ? 'heading' : 'body',
        align: 'center',
        color: selected ? 'default' : 'secondary',
      }),
      ui.text(stats.open > 0 ? '•' : '·', {
        variant: 'caption',
        align: 'center',
        color: stats.open > 0 ? 'accent' : 'muted',
      }),
    ]);
  }));
}

function statsRow(stats, compact) {
  if (stats.total === 0) return null;
  const done = stats.done;
  const total = stats.total;
  const pct = Math.round((done / total) * 100);
  return ui.row({ gap: 0.75, align: 'center' }, [
    ui.progress({
      max: total,
      value: done,
      height: 4,
      level: done === total ? 'success' : 'accent',
      grow: 1,
    }),
    ui.text(compact ? `${done}/${total}` : t(`${done}/${total} 完成 · ${pct}%`, `${done}/${total} · ${pct}%`), {
      variant: 'caption',
      color: 'muted',
    }),
  ]);
}

function rolloverBanner(day, today) {
  if (day !== today) return null;
  if (store.settings.dismissedRollover === today) return null;
  const candidates = rolloverCandidates(store, today);
  if (!candidates.length) return null;
  return ui.row({
    gap: 0.6,
    align: 'center',
    wrap: true,
    padding: [0.7, 0.9],
    radius: 10,
    background: 'surfaceMuted',
    border: 'subtle',
  }, [
    ui.icon('lucide:corner-down-right', { size: 'sm', color: 'accent' }),
    ui.text(
      t(`${candidates.length} 项还留在之前的日子`, `${candidates.length} task(s) left on earlier days`),
      { variant: 'caption', color: 'secondary', grow: 1 },
    ),
    ui.button({ label: t('顺延到今天', 'Carry to today'), size: 'sm', variant: 'primary', onClick: () => carryAll() }),
    ui.button({ label: t('先不管', 'Later'), size: 'sm', variant: 'ghost', onClick: () => dismissRollover() }),
  ]);
}

function composerCard(compact) {
  const composer = uiState.composer;
  const projectId = store.projects.some(project => project.id === composer.projectId)
    ? composer.projectId
    : defaultProjectId();
  const placeholder = t(`添加到「${projectName(projectId)}」，回车创建`, `Add to "${projectName(projectId)}", press Enter`);
  return ui.column({ gap: 0.45, padding: compact ? 0.85 : 1, radius: 10, background: 'surfaceMuted' }, [
    ui.row({ gap: 0.5, align: 'center' }, [
      ui.icon('lucide:plus', { size: 'sm', color: 'muted' }),
      ui.input({
        placeholder,
        value: composer.text,
        rev: composer.rev,
        grow: 1,
        onChange: value => { composer.text = value; },
        onSubmit: value => { composer.text = value; submitComposer(); },
      }),
      ui.button({
        label: t('添加', 'Add'),
        variant: 'primary',
        size: 'sm',
        disabled: !String(composer.text ?? '').trim(),
        onClick: () => submitComposer(),
      }),
    ]),
    ui.row({ gap: 0.5, align: 'center', wrap: true }, [
      ui.select({
        options: projectOptions(),
        value: projectId,
        width: compact ? 128 : 148,
        onChange: value => { composer.projectId = value; refreshSurfaces(); },
      }),
      ui.select({
        options: DUE_OPTIONS,
        value: composer.due,
        width: compact ? 112 : 128,
        onChange: value => { composer.due = value; },
      }),
      ui.row({ grow: 1 }),
      ui.row({ gap: 0.35, align: 'center' }, [
        ui.kbd(['Enter']),
        ui.text(t('创建', 'create'), { variant: 'caption', color: 'muted' }),
      ]),
    ]),
  ]);
}

function composerDueDate() {
  const value = uiState.composer.due;
  const today = dayKey();
  if (value === 'today') return today;
  if (value === 'tomorrow') return addDays(today, 1);
  if (value === 'week') return addDays(today, 7);
  return '';
}

function submitComposer() {
  const text = String(uiState.composer.text ?? '').trim();
  if (!text) return;
  const task = addTask(store, {
    title: text,
    projectId: uiState.composer.projectId,
    day: effectiveDay(),
    due: composerDueDate(),
  });
  uiState.composer.text = '';
  uiState.composer.rev += 1;
  commit({ toast: t(`已添加「${task.title}」`, `Added "${task.title}"`), kind: 'success' });
}

function filtersRow(compact) {
  const day = effectiveDay();
  const counts = (() => {
    const map = Object.create(null);
    for (const task of tasksOn(store, day, { filter: uiState.filter, query: uiState.query })) {
      map[task.projectId] = (map[task.projectId] ?? 0) + 1;
    }
    return map;
  })();
  const allCount = tasksOn(store, day, { filter: uiState.filter, query: uiState.query }).length;

  return ui.row({ gap: 0.6, align: 'center', wrap: true }, [
    ui.segmented({
      options: [
        { value: 'open', label: t('待办', 'Open') },
        { value: 'all', label: t('全部', 'All') },
        { value: 'done', label: t('完成', 'Done') },
      ],
      value: uiState.filter,
      onChange: value => { uiState.filter = value; refreshSurfaces(); },
    }),
    ui.row({ gap: 0.4, align: 'center', wrap: true, grow: 1 }, [
      projectChip('all', t('全部', 'All'), allCount, 'secondary', uiState.project === 'all'),
      ...store.projects.map(project => projectChip(
        project.id,
        project.name,
        counts[project.id] ?? 0,
        project.color,
        uiState.project === project.id,
      )),
      ui.row({
        gap: 0.3,
        align: 'center',
        padding: [0.25, 0.55],
        radius: 999,
        border: 'subtle',
        onClick: () => openProjectsDialog(),
        tooltip: t('管理项目', 'Manage projects'),
      }, [
        ui.icon('lucide:plus', { size: 'xs', color: 'muted' }),
        ui.text(t('项目', 'Project'), { variant: 'caption', color: 'muted' }),
      ]),
    ]),
    compact ? null : ui.search({
      placeholder: t('搜索', 'Search'),
      value: uiState.query,
      width: 150,
      onChange: value => { uiState.query = value; refreshSurfaces(); },
    }),
  ]);
}

function projectChip(projectId, name, count, color, selected) {
  return ui.row({
    key: `chip:${projectId}`,
    gap: 0.35,
    align: 'center',
    padding: [0.25, 0.6],
    radius: 999,
    border: selected ? 'accent' : 'subtle',
    background: selected ? 'surfaceMuted' : undefined,
    onClick: () => { uiState.project = projectId; refreshSurfaces(); },
  }, [
    projectDot(color),
    ui.text(name, { variant: 'caption', color: selected ? 'default' : 'secondary' }),
    count > 0 ? ui.text(String(count), { variant: 'caption', color: 'muted' }) : null,
  ]);
}

function groupBlock(group, compact) {
  return ui.column({ key: `group:${group.project.id}`, gap: 0.2 }, [
    ui.row({ gap: 0.5, align: 'center', padding: [0.2, 0.5] }, [
      projectDot(group.project.color),
      ui.text(group.project.name, { variant: 'caption', color: 'secondary' }),
      ui.text(`${group.open}${group.done ? ` · ${t(`${group.done} 已完成`, `${group.done} done`)}` : ''}`, {
        variant: 'caption',
        color: 'muted',
      }),
      ui.row({ grow: 1 }),
      ui.iconButton({
        icon: 'lucide:plus',
        size: 'sm',
        tooltip: t(`在「${group.project.name}」里添加`, `Add to "${group.project.name}"`),
        onClick: () => { uiState.composer.projectId = group.project.id; openEditor(null, effectiveDay(), group.project.id); },
      }),
    ]),
    ...group.tasks.map(task => taskRow(task, { grouped: true, compact })),
  ]);
}

function taskRow(task, options = {}) {
  const today = dayKey();
  const due = dueState(task, today);
  const done = task.done;

  const meta = [];
  if (!options.grouped) {
    meta.push(ui.row({ gap: 0.3, align: 'center' }, [
      projectDot(projectColor(task.projectId)),
      ui.text(projectName(task.projectId), { variant: 'caption', color: 'secondary' }),
    ]));
  }
  if (due.kind !== 'none') {
    meta.push(ui.text(due.label, { variant: 'caption', color: done ? 'muted' : due.tone }));
  }
  meta.push(ui.text(createdLabel(task.createdAt), { variant: 'caption', color: 'muted' }));
  if (!done && task.carried > 0) {
    meta.push(ui.text(t(`顺延 ${task.carried} 次`, `carried ${task.carried}×`), { variant: 'caption', color: 'warning' }));
  }
  if (task.notes) {
    meta.push(ui.icon('lucide:notebook-pen', { size: 'xs', color: 'muted', tooltip: t('有备注', 'has notes') }));
  }

  return ui.row({
    key: `task:${task.id}`,
    gap: 0.6,
    align: 'center',
    padding: [0.55, 0.5],
    radius: 6,
    dragId: done ? undefined : task.id,
    onDrop: done ? undefined : draggedId => onTaskDropped(draggedId, task.id),
  }, [
    ui.row({
      padding: 0.25,
      radius: 999,
      tooltip: done ? t('标记未完成', 'Mark as open') : t('完成', 'Complete'),
      onClick: () => toggleTask(task.id),
    }, [
      ui.icon(done ? 'lucide:check-circle-2' : 'lucide:circle', {
        size: 'sm',
        color: done ? 'success' : 'muted',
      }),
    ]),
    ui.column({
      gap: 0.15,
      grow: 1,
      onClick: () => openEditor(task.id, task.day),
      tooltip: task.notes ? task.notes : '',
    }, [
      ui.row({ gap: 0.4, align: 'center' }, [
        task.focus && !done ? ui.icon('lucide:flag', { size: 'xs', color: 'warning', tooltip: t('今日焦点', 'Focus') }) : null,
        ui.text(task.title, {
          variant: 'body',
          truncate: true,
          color: done ? 'muted' : 'default',
        }),
        task.priority > 0 && !done
          ? ui.badge(t(task.priority === 2 ? '紧急' : '重要', task.priority === 2 ? 'urgent' : 'important'), {
            color: task.priority === 2 ? 'danger' : 'warning',
          })
          : null,
      ]),
      meta.length
        ? ui.row({ gap: 0.5, align: 'center', wrap: true }, meta)
        : null,
    ]),
    taskActions(task, done),
  ]);
}

function taskActions(task, done) {
  const today = dayKey();
  const items = [
    { label: t('编辑', 'Edit'), icon: 'lucide:pencil', onSelect: () => openEditor(task.id, task.day) },
    {
      label: task.focus ? t('取消焦点', 'Clear focus') : t('设为今日焦点', 'Set as focus'),
      icon: 'lucide:flag',
      onSelect: () => toggleFocus(task),
    },
    {
      label: t('移到明天', 'Move to tomorrow'),
      icon: 'lucide:sunrise',
      onSelect: () => moveTaskTo(task, addDays(today, 1)),
    },
    { label: t('复制一份', 'Duplicate'), icon: 'lucide:copy', onSelect: () => copyTask(task) },
    done
      ? { label: t('重新打开', 'Reopen'), icon: 'lucide:rotate-ccw', onSelect: () => toggleTask(task.id) }
      : null,
    { label: t('删除', 'Delete'), icon: 'lucide:trash-2', danger: true, separatorBefore: true, onSelect: () => removeTask(task) },
  ].filter(Boolean);

  return ui.menu({ items }, ui.iconButton({
    icon: 'lucide:more-horizontal',
    size: 'sm',
    tooltip: t('更多操作', 'More actions'),
  }));
}

function completedSection(doneTasks) {
  if (!doneTasks.length) return null;
  if (store.settings.showCompleted === false) return null;
  return ui.section({
    title: t('已完成', 'Completed'),
    badge: String(doneTasks.length),
    icon: 'lucide:check-circle-2',
    expanded: uiState.showDone,
    onToggle: value => { uiState.showDone = value !== false; },
  }, doneTasks.map(task => taskRow(task, { grouped: true })));
}

function emptyBoard(day) {
  const today = dayKey();
  const isToday = day === today;
  return ui.column({ padding: [3, 1], align: 'center' }, [
    ui.emptyState({
      icon: isToday ? 'lucide:coffee' : 'lucide:calendar-days',
      title: uiState.query
        ? t('没有匹配的待办', 'No tasks match')
        : isToday ? t('今天还是一张白纸', 'A blank page today') : t('这一天还没有计划', 'Nothing planned for this day'),
      description: uiState.query
        ? t('换个关键词，或清空搜索看看全部。', 'Try another keyword, or clear the search.')
        : isToday
          ? t('写下今天最想完成的一件事，剩下的慢慢来。', 'Write down the one thing that matters most today.')
          : t('提前排一两件事，到时候会轻松很多。', 'Plan one or two things ahead of time.'),
      actions: uiState.query
        ? [{ label: t('清空搜索', 'Clear search'), onClick: () => { uiState.query = ''; refreshSurfaces(); } }]
        : [{ label: t('添加第一项', 'Add the first task'), onClick: () => openEditor(null, day) }],
    }),
  ]);
}

function boardFooter() {
  return ui.row({ gap: 0.6, align: 'center', wrap: true, padding: [0.5, 0] }, [
    ui.text(
      t('每天只计划当天的事，杂活放进「杂活」。', 'Plan only today; keep chores in the Inbox project.'),
      { variant: 'caption', color: 'muted', grow: 1 },
    ),
    ui.iconButton({ icon: 'lucide:folder', size: 'sm', tooltip: t('管理项目', 'Manage projects'), onClick: () => openProjectsDialog() }),
    ui.iconButton({ icon: 'lucide:settings-2', size: 'sm', tooltip: t('设置', 'Settings'), onClick: () => openSettingsDialog() }),
  ]);
}

// ---------------------------------------------------------------- panel & sidebar

function renderPanel() {
  const today = dayKey();
  const stats = dayStats(store, today);
  const list = tasksOn(store, today, { filter: uiState.filter === 'done' ? 'done' : 'open', query: '' });
  const composer = uiState.composer;
  const projectId = store.projects.some(project => project.id === composer.projectId)
    ? composer.projectId
    : defaultProjectId();

  return ui.column({ gap: 0.6, padding: 0.8 }, [
    ui.row({ gap: 0.4, align: 'center' }, [
      ui.icon('lucide:list-todo', { size: 'sm', color: 'accent' }),
      ui.text(t('今日待办', "Today's tasks"), { variant: 'heading', grow: 1 }),
      stats.open > 0 ? ui.badge(String(stats.open), { color: stats.overdue > 0 ? 'warning' : 'accent' }) : null,
      ui.iconButton({ icon: 'lucide:plus', size: 'sm', tooltip: t('新建', 'New'), onClick: () => openEditor(null, today, projectId) }),
      ui.iconButton({ icon: 'lucide:external-link', size: 'sm', tooltip: t('打开面板', 'Open board'), onClick: () => void openBoard() }),
    ]),
    stats.total > 0
      ? ui.row({ gap: 0.5, align: 'center' }, [
        ui.progress({ max: stats.total, value: stats.done, height: 3, level: stats.open === 0 ? 'success' : 'accent', grow: 1 }),
        ui.text(`${stats.done}/${stats.total}`, { variant: 'caption', color: 'muted' }),
      ])
      : null,
    ui.row({ gap: 0.4, align: 'center' }, [
      ui.input({
        placeholder: t('快速添加，回车创建', 'Quick add, press Enter'),
        value: composer.text,
        rev: composer.rev,
        grow: 1,
        onChange: value => { composer.text = value; },
        onSubmit: value => { composer.text = value; submitComposer(); },
      }),
    ]),
    list.length === 0
      ? ui.column({ padding: [1.5, 0.5], align: 'center', gap: 0.4 }, [
        ui.icon('lucide:coffee', { size: 'lg', color: 'muted' }),
        ui.text(t('今天没有待办了', 'Nothing left today'), { variant: 'caption', color: 'muted' }),
        ui.button({ label: t('加一件', 'Add one'), size: 'sm', variant: 'ghost', onClick: () => openEditor(null, today, projectId) }),
      ])
      : ui.column({ gap: 0.1 }, list.slice(0, PANEL_LIMIT).map(task => ui.row({
        key: `panel:${task.id}`,
        gap: 0.4,
        align: 'center',
        padding: [0.3, 0.3],
        radius: 6,
      }, [
        ui.row({
          padding: 0.2,
          radius: 999,
          onClick: () => toggleTask(task.id),
          tooltip: t('完成', 'Complete'),
        }, [ui.icon(task.done ? 'lucide:check-circle-2' : 'lucide:circle', { size: 'xs', color: task.done ? 'success' : 'muted' })]),
        ui.column({ gap: 0.1, grow: 1, onClick: () => openEditor(task.id, task.day) }, [
          ui.text(task.title, { variant: 'caption', truncate: true, color: task.done ? 'muted' : 'default' }),
          ui.row({ gap: 0.35, align: 'center' }, [
            projectDot(projectColor(task.projectId)),
            ui.text(projectName(task.projectId), { variant: 'caption', color: 'muted' }),
            dueState(task, today).kind !== 'none'
              ? ui.text(dueState(task, today).label, { variant: 'caption', color: dueState(task, today).tone })
              : null,
          ]),
        ]),
      ]))),
    list.length > PANEL_LIMIT
      ? ui.button({
        label: t(`还有 ${list.length - PANEL_LIMIT} 项，查看全部`, `${list.length - PANEL_LIMIT} more — open board`),
        size: 'sm',
        variant: 'ghost',
        onClick: () => void openBoard(),
      })
      : null,
    ui.row({ gap: 0.4, align: 'center' }, [
      ui.text(t('逾期', 'Overdue'), { variant: 'caption', color: 'muted' }),
      ui.text(String(stats.overdue), { variant: 'caption', color: stats.overdue ? 'warning' : 'muted' }),
      ui.row({ grow: 1 }),
      ui.text(t('点击标题编辑', 'Click a title to edit'), { variant: 'caption', color: 'muted' }),
    ]),
  ]);
}

function renderSidebar() {
  const today = dayKey();
  const stats = dayStats(store, today);
  const list = tasksOn(store, today, { filter: 'open' }).slice(0, SIDEBAR_LIMIT);
  return ui.column({ gap: 0.35, padding: [0.15, 0.3] }, [
    ui.row({ gap: 0.35, align: 'center' }, [
      ui.text(t(`今日待办 ${stats.open}`, `${stats.open} open today`), { variant: 'caption', color: 'secondary', grow: 1 }),
      stats.overdue > 0 ? ui.badge(String(stats.overdue), { color: 'warning' }) : null,
      ui.iconButton({ icon: 'lucide:plus', size: 'sm', tooltip: t('新建', 'New'), onClick: () => openEditor(null, today) }),
      ui.iconButton({ icon: 'lucide:external-link', size: 'sm', tooltip: t('打开面板', 'Open board'), onClick: () => void openBoard() }),
    ]),
    ...list.map(task => ui.row({
      key: `side:${task.id}`,
      gap: 0.35,
      align: 'center',
      padding: [0.15, 0.2],
      radius: 5,
    }, [
      ui.row({ padding: 0.15, radius: 999, onClick: () => toggleTask(task.id), tooltip: t('完成', 'Complete') }, [
        ui.icon('lucide:circle', { size: 'xs', color: 'muted' }),
      ]),
      ui.text(task.title, { variant: 'caption', truncate: true, grow: 1, onClick: () => openEditor(task.id, task.day) }),
    ])),
    list.length === 0
      ? ui.text(t('今天清空了', 'All clear today'), { variant: 'caption', color: 'muted' })
      : null,
    ui.button({ label: t('查看全部', 'Open board'), size: 'sm', variant: 'ghost', onClick: () => void openBoard() }),
  ]);
}

// ---------------------------------------------------------------- actions

function goDay(day) {
  if (!isValidDay(day)) return;
  uiState.day = day;
  uiState.followToday = day === dayKey();
  refreshSurfaces();
}

function goToday() {
  uiState.day = dayKey();
  uiState.followToday = true;
  refreshSurfaces();
}

function toggleTask(taskId) {
  const task = taskById(store, taskId);
  if (!task) return;
  const nowDone = !task.done;
  setTaskDone(store, taskId, nowDone);
  if (nowDone) {
    ui.toast(t(`完成「${task.title}」`, `Done: ${task.title}`), {
      kind: 'success',
      actions: [{ label: t('撤销', 'Undo'), onClick: () => { setTaskDone(store, taskId, false); commit(); } }],
    });
  }
  commit();
}

function toggleFocus(task) {
  const focused = store.tasks.filter(item => item.focus && !item.done && item.id !== task.id).length;
  if (!task.focus && focused >= MAX_FOCUS) {
    ui.toast(t(`今日焦点最多 ${MAX_FOCUS} 项，先取消一个`, `Up to ${MAX_FOCUS} focus tasks — clear one first`), { kind: 'warning' });
    return;
  }
  updateTask(store, task.id, { focus: !task.focus });
  commit();
}

function moveTaskTo(task, day) {
  updateTask(store, task.id, { day });
  commit({ toast: t(`已移到${relativeDayLabel(day, dayKey())}`, `Moved to ${relativeDayLabel(day, dayKey())}`), kind: 'info' });
}

function copyTask(task) {
  const copy = duplicateTask(store, task.id, effectiveDay());
  if (copy) commit({ toast: t(`已复制「${copy.title}」`, `Duplicated "${copy.title}"`), kind: 'success' });
}

function removeTask(task) {
  const snapshot = { ...task };
  const index = store.tasks.findIndex(item => item.id === task.id);
  deleteTask(store, task.id);
  saveSoon();
  ui.toast(t(`已删除「${task.title}」`, `Deleted "${task.title}"`), {
    kind: 'info',
    actions: [{
      label: t('撤销', 'Undo'),
      onClick: () => {
        if (!taskById(store, snapshot.id)) store.tasks.splice(Math.max(0, Math.min(index, store.tasks.length)), 0, snapshot);
        commit();
      },
    }],
  });
  refreshSurfaces();
}

function carryAll() {
  const today = dayKey();
  const before = store.tasks.map(task => ({ id: task.id, day: task.day, carried: task.carried, order: task.order }));
  const moved = rollover(store, today);
  if (!moved) {
    refreshSurfaces();
    return;
  }
  store.settings.dismissedRollover = today;
  saveSoon();
  ui.toast(t(`已顺延 ${moved} 项到今天`, `Carried ${moved} task(s) to today`), {
    kind: 'success',
    actions: [{
      label: t('撤销', 'Undo'),
      onClick: () => {
        for (const snapshot of before) {
          const task = taskById(store, snapshot.id);
          if (!task) continue;
          task.day = snapshot.day;
          task.carried = snapshot.carried;
          task.order = snapshot.order;
        }
        commit();
      },
    }],
  });
  refreshSurfaces();
}

function dismissRollover() {
  store.settings.dismissedRollover = dayKey();
  commit();
}

function onTaskDropped(draggedId, targetId) {
  if (!draggedId) return;
  if (reorderTask(store, effectiveDay(), draggedId, targetId)) commit();
}

// ---------------------------------------------------------------- dialogs

function openEditor(taskId, day, presetProjectId) {
  const existing = taskId ? taskById(store, taskId) : null;
  const draft = {
    title: existing?.title ?? '',
    notes: existing?.notes ?? '',
    projectId: existing?.projectId ?? presetProjectId ?? (uiState.composer.projectId || defaultProjectId()),
    day: existing?.day ?? day ?? effectiveDay(),
    due: existing?.due ?? '',
    priority: existing?.priority ?? 0,
    focus: !!existing?.focus,
    rev: 0,
    error: '',
  };
  if (!store.projects.some(project => project.id === draft.projectId)) draft.projectId = defaultProjectId();

  const save = close => {
    const title = draft.title.trim();
    if (!title) {
      draft.error = t('先写一句要做什么', 'Add a title first');
      draft.rev += 1;
      return false;
    }
    if (existing) {
      updateTask(store, existing.id, {
        title,
        notes: draft.notes,
        projectId: draft.projectId,
        day: draft.day,
        due: draft.due,
        priority: draft.priority,
        focus: draft.focus,
      });
      commit({ toast: t('已保存', 'Saved'), kind: 'success' });
    } else {
      const task = addTask(store, {
        title,
        notes: draft.notes,
        projectId: draft.projectId,
        day: draft.day,
        due: draft.due,
        priority: draft.priority,
        focus: draft.focus,
      });
      if (task) commit({ toast: t(`已添加「${task.title}」`, `Added "${task.title}"`), kind: 'success' });
    }
    close(true);
    return true;
  };

  void ui.showDialog({
    title: existing ? t('编辑待办', 'Edit task') : t('新建待办', 'New task'),
    size: 'md',
    render: ({ close, invalidate }) => ui.column({ gap: 1, height: 470, width: 'fill' }, [
      ui.scroll({ direction: 'vertical', grow: 1 }, ui.column({ gap: 1 }, [
        ui.input({
          label: t('标题', 'Title'),
          placeholder: t('今天要做什么？', 'What needs doing?'),
          value: draft.title,
          rev: draft.rev,
          onChange: value => { draft.title = value; draft.error = ''; },
          onSubmit: () => save(close),
        }),
        ui.textarea({
          label: t('备注', 'Notes'),
          placeholder: t('背景、验收标准、链接（可选）', 'Context, acceptance criteria, links (optional)'),
          value: draft.notes,
          rev: draft.rev,
          rows: 3,
          onChange: value => { draft.notes = value; },
        }),
        ui.row({ gap: 1, align: 'center', wrap: true }, [
          ui.select({
            label: t('项目', 'Project'),
            options: projectOptions(),
            value: draft.projectId,
            width: 200,
            onChange: value => { draft.projectId = value; },
          }),
          ui.select({
            label: t('优先级', 'Priority'),
            options: PRIORITIES.map(item => ({ value: String(item.value), label: t(item.label, item.id) })),
            value: String(draft.priority),
            width: 150,
            onChange: value => { draft.priority = Number(value) || 0; },
          }),
        ]),
        ui.row({ gap: 1, align: 'end', wrap: true }, [
          labeled(t('计划日期', 'Planned for'), ui.datePicker({
            value: draft.day,
            onChange: value => { draft.day = value || dayKey(); },
          })),
          labeled(t('截止日期', 'Due'), ui.datePicker({
            value: draft.due,
            onChange: value => { draft.due = value; },
          })),
          ui.button({
            label: t('清除截止', 'Clear due'),
            size: 'sm',
            variant: 'ghost',
            disabled: !draft.due,
            onClick: () => { draft.due = ''; draft.rev += 1; invalidate(); },
          }),
        ]),
        ui.switch({
          label: t('设为今日焦点', 'Set as today’s focus'),
          description: t(`焦点最多 ${MAX_FOCUS} 项，用于提醒今天最重要的事。`, `Up to ${MAX_FOCUS} focus tasks.`),
          value: draft.focus,
          onChange: value => { draft.focus = value === true; },
        }),
        draft.error ? ui.alert({ kind: 'warning', title: draft.error }) : null,
      ])),
      ui.row({ gap: 0.5, align: 'center' }, [
        existing
          ? ui.button({
            label: t('删除', 'Delete'),
            size: 'sm',
            variant: 'ghost',
            icon: 'lucide:trash-2',
            onClick: () => { close(false); removeTask(existing); },
          })
          : null,
        ui.row({ grow: 1 }),
        ui.button({ label: t('取消', 'Cancel'), size: 'sm', onClick: () => close(false) }),
        ui.button({ label: t('保存', 'Save'), size: 'sm', variant: 'primary', onClick: () => save(close) }),
      ]),
    ]),
  });
}

function openProjectsDialog() {
  let draftName = '';
  let rev = 0;
  void ui.showDialog({
    title: t('项目', 'Projects'),
    size: 'md',
    render: ({ close, invalidate }) => ui.column({ gap: 1, height: 460, width: 'fill' }, [
      ui.row({ gap: 0.5, align: 'center' }, [
        ui.input({
          placeholder: t('新项目名称', 'New project name'),
          value: draftName,
          rev,
          grow: 1,
          onChange: value => { draftName = value; },
          onSubmit: value => createProject(value, invalidate, assign => { draftName = assign; rev += 1; }),
        }),
        ui.button({
          label: t('创建', 'Create'),
          size: 'sm',
          variant: 'primary',
          disabled: !draftName.trim(),
          onClick: () => createProject(draftName, invalidate, assign => { draftName = assign; rev += 1; }),
        }),
      ]),
      ui.divider(),
      ui.scroll({ direction: 'vertical', grow: 1 }, ui.column({ gap: 0.4 }, store.projects.map(project => ui.column({
        key: `proj:${project.id}`,
        gap: 0.35,
        padding: [0.55, 0.6],
        radius: 8,
        background: project.id === store.settings.defaultProjectId ? 'surfaceMuted' : undefined,
      }, [
        ui.row({ gap: 0.5, align: 'center' }, [
          projectDot(project.color),
          ui.text(project.name, { variant: 'body', grow: 1, truncate: true }),
          project.id === store.settings.defaultProjectId
            ? ui.badge(t('默认', 'default'), { color: 'accent' })
            : null,
          ui.text(t(`${store.tasks.filter(task => task.projectId === project.id && !task.done).length} 项待办`, `${store.tasks.filter(task => task.projectId === project.id && !task.done).length} open`), {
            variant: 'caption',
            color: 'muted',
          }),
          ui.iconButton({
            icon: 'lucide:pencil',
            size: 'sm',
            tooltip: t('重命名', 'Rename'),
            onClick: () => void renameProjectDialog(project, invalidate),
          }),
          project.system
            ? null
            : ui.iconButton({
              icon: 'lucide:trash-2',
              size: 'sm',
              tooltip: t('删除项目（任务移到默认项目）', 'Delete (tasks move to the default project)'),
              onClick: () => void removeProject(project, invalidate),
            }),
        ]),
        ui.row({ gap: 0.35, align: 'center' }, [
          ...PROJECT_COLORS.map(color => ui.column({
            key: `color:${project.id}:${color}`,
            width: 14,
            height: 14,
            radius: 999,
            background: color,
            border: project.color === color ? 'strong' : undefined,
            tooltip: color,
            onClick: () => {
              setProjectColor(store, project.id, color);
              commit();
            },
          })),
          ui.row({ grow: 1 }),
          project.id === store.settings.defaultProjectId
            ? null
            : ui.button({
              label: t('设为默认', 'Make default'),
              size: 'sm',
              variant: 'ghost',
              onClick: () => {
                setDefaultProject(store, project.id);
                uiState.composer.projectId = project.id;
                commit({ toast: t(`默认项目已设为「${project.name}」`, `Default project: ${project.name}`), kind: 'success' });
              },
            }),
        ]),
      ])))),
      ui.row({ gap: 0.5, align: 'center' }, [
        ui.text(t('「杂活」是默认项目，杂事随手丢进去。', 'The Inbox project catches miscellaneous work.'), {
          variant: 'caption',
          color: 'muted',
          grow: 1,
        }),
        ui.button({ label: t('完成', 'Done'), size: 'sm', variant: 'primary', onClick: () => close(true) }),
      ]),
    ]),
  });
}

function createProject(rawName, invalidate, assignName) {
  const name = String(rawName ?? '').trim();
  if (!name) return;
  const project = addProject(store, name);
  if (!project) return;
  assignName('');
  commit({ toast: t(`已创建项目「${project.name}」`, `Created project "${project.name}"`), kind: 'success' });
  invalidate();
}

async function renameProjectDialog(project, invalidate) {
  const value = await ui.prompt({
    title: t('重命名项目', 'Rename project'),
    value: project.name,
    placeholder: t('项目名称', 'Project name'),
  });
  if (value === null || value === undefined) return;
  if (!renameProject(store, project.id, value)) return;
  commit();
  invalidate();
}

async function removeProject(project, invalidate) {
  const ok = await ui.confirm({
    title: t('删除项目', 'Delete project'),
    message: t(
      `项目「${project.name}」里的待办会移到默认项目，不会删除。`,
      `Tasks in "${project.name}" move to the default project.`,
    ),
    confirmLabel: t('删除', 'Delete'),
    danger: true,
  });
  if (!ok) return;
  deleteProject(store, project.id);
  commit({ toast: t(`已删除项目「${project.name}」`, `Deleted project "${project.name}"`), kind: 'info' });
  invalidate();
}

function openSettingsDialog() {
  const draft = {
    showCompleted: store.settings.showCompleted !== false,
    rollover: store.settings.rollover,
    defaultProjectId: defaultProjectId(),
  };
  void ui.showDialog({
    title: t('待办设置', 'Todo settings'),
    size: 'sm',
    render: ({ close, invalidate }) => ui.column({ gap: 1, width: 'fill' }, [
      ui.switch({
        label: t('显示已完成分组', 'Show completed section'),
        value: draft.showCompleted,
        onChange: value => { draft.showCompleted = value === true; },
      }),
      ui.select({
        label: t('打开时如何处理昨天的未完成', 'Unfinished tasks from earlier days'),
        options: [
          { value: 'ask', label: t('问我：显示顺延提示', 'Ask: show a carry-over banner') },
          { value: 'auto', label: t('自动顺延到今天', 'Carry to today automatically') },
          { value: 'off', label: t('不处理', 'Leave them where they are') },
        ],
        value: draft.rollover,
        onChange: value => { draft.rollover = value; },
      }),
      ui.select({
        label: t('默认项目', 'Default project'),
        options: projectOptions(),
        value: draft.defaultProjectId,
        onChange: value => { draft.defaultProjectId = value; },
      }),
      ui.divider(),
      ui.row({ gap: 0.5, align: 'center', wrap: true }, [
        ui.text(t(`共 ${store.tasks.length} 项，其中 ${store.tasks.filter(task => task.done).length} 项已完成`, `${store.tasks.length} tasks, ${store.tasks.filter(task => task.done).length} done`), {
          variant: 'caption',
          color: 'muted',
          grow: 1,
        }),
        ui.button({
          label: t('清空已完成', 'Clear completed'),
          size: 'sm',
          variant: 'ghost',
          icon: 'lucide:eraser',
          onClick: () => void clearCompleted(invalidate),
        }),
      ]),
      ui.row({ gap: 0.5, align: 'center' }, [
        ui.row({ grow: 1 }),
        ui.button({ label: t('取消', 'Cancel'), size: 'sm', onClick: () => close(false) }),
        ui.button({
          label: t('保存', 'Save'),
          size: 'sm',
          variant: 'primary',
          onClick: () => {
            store.settings.showCompleted = draft.showCompleted;
            store.settings.rollover = draft.rollover;
            setDefaultProject(store, draft.defaultProjectId);
            uiState.composer.projectId = draft.defaultProjectId;
            void config.set(KEY.showCompleted, draft.showCompleted);
            void config.set(KEY.rollover, draft.rollover);
            commit({ toast: t('设置已保存', 'Settings saved'), kind: 'success' });
            close(true);
          },
        }),
      ]),
    ]),
  });
}

async function clearCompleted(invalidate) {
  const ok = await ui.confirm({
    title: t('清空已完成', 'Clear completed'),
    message: t(`会永久删除 ${store.tasks.filter(task => task.done).length} 项已完成的待办。`, `This permanently deletes ${store.tasks.filter(task => task.done).length} completed task(s).`),
    confirmLabel: t('清空', 'Clear'),
    danger: true,
  });
  if (!ok) return;
  const before = store.tasks.filter(task => task.done);
  store.tasks = store.tasks.filter(task => !task.done);
  commit({ toast: t(`已清空 ${before.length} 项`, `Cleared ${before.length}`), kind: 'info' });
  invalidate();
}

async function quickAddDialog() {
  const value = await ui.prompt({
    title: t('快速添加待办', 'Quick add task'),
    placeholder: t('要做什么？回车直接加到今天', 'What needs doing? Enter adds it to today'),
    validate: text => (String(text ?? '').trim() ? undefined : t('写点什么', 'Type something')),
  });
  if (value === null || value === undefined) return;
  const title = String(value).trim();
  if (!title) return;
  const task = addTask(store, { title, projectId: defaultProjectId(), day: effectiveDay() });
  if (task) commit({ toast: t(`已添加「${task.title}」`, `Added "${task.title}"`), kind: 'success' });
}

// ---------------------------------------------------------------- MCP tools

function resolveProject(value) {
  const needle = String(value ?? '').trim().toLowerCase();
  if (!needle) return null;
  return store.projects.find(project => project.id.toLowerCase() === needle)
    ?? store.projects.find(project => project.name.toLowerCase() === needle)
    ?? store.projects.find(project => project.name.toLowerCase().includes(needle))
    ?? null;
}

function toolText(payload) {
  return { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }] };
}

function toolError(message) {
  return { content: [{ type: 'text', text: message }], isError: true };
}

function registerTools() {
  const disposables = [];

  disposables.push(mcp.registerTool(`${PLUGIN_ID}.tools.list`, {
    async execute(args = {}) {
      const day = isValidDay(args.day) ? args.day : dayKey();
      const project = args.project ? resolveProject(args.project) : null;
      if (args.project && !project) return toolError(`No project matches "${args.project}".`);
      const filter = args.includeDone === true ? 'all' : 'open';
      const list = tasksOn(store, day, { projectId: project?.id ?? 'all', filter, query: args.query ?? '' });
      return toolText({
        day,
        summary: summarize(store, day),
        count: list.length,
        tasks: list.map(task => toAgentJson(task, store, day)),
      });
    },
  }));

  disposables.push(mcp.registerTool(`${PLUGIN_ID}.tools.add`, {
    async execute(args = {}) {
      const title = String(args.title ?? '').trim();
      if (!title) return toolError('`title` is required.');
      const project = args.project ? resolveProject(args.project) : null;
      if (args.project && !project) return toolError(`No project matches "${args.project}".`);
      const task = addTask(store, {
        title,
        notes: args.notes,
        projectId: project?.id ?? defaultProjectId(),
        day: isValidDay(args.day) ? args.day : dayKey(),
        due: isValidDay(args.due) ? args.due : '',
        priority: Number(args.priority) || 0,
        focus: args.focus === true,
      });
      if (!task) return toolError('Could not add the task.');
      commit();
      return toolText({ ok: true, task: toAgentJson(task, store) });
    },
  }));

  disposables.push(mcp.registerTool(`${PLUGIN_ID}.tools.update`, {
    async execute(args = {}) {
      const task = taskById(store, String(args.id ?? ''));
      if (!task) return toolError(`No task with id "${args.id}".`);
      const project = args.project ? resolveProject(args.project) : null;
      if (args.project && !project) return toolError(`No project matches "${args.project}".`);
      const patch = {};
      if (args.title !== undefined) patch.title = args.title;
      if (args.notes !== undefined) patch.notes = args.notes;
      if (project) patch.projectId = project.id;
      if (args.day !== undefined) {
        if (!isValidDay(args.day)) return toolError('`day` must be YYYY-MM-DD.');
        patch.day = args.day;
      }
      if (args.due !== undefined) {
        if (args.due !== '' && !isValidDay(args.due)) return toolError('`due` must be YYYY-MM-DD or empty.');
        patch.due = args.due;
      }
      if (args.priority !== undefined) patch.priority = Number(args.priority) || 0;
      if (args.focus !== undefined) patch.focus = args.focus === true;
      if (args.done !== undefined) patch.done = args.done === true;
      updateTask(store, task.id, patch);
      commit();
      return toolText({ ok: true, task: toAgentJson(task, store) });
    },
  }));

  disposables.push(mcp.registerTool(`${PLUGIN_ID}.tools.complete`, {
    async execute(args = {}) {
      const ids = Array.isArray(args.ids) ? args.ids.map(String) : args.id ? [String(args.id)] : [];
      if (!ids.length) return toolError('Pass `id` or `ids`.');
      const done = [];
      const missing = [];
      for (const id of ids) {
        const task = taskById(store, id);
        if (!task) { missing.push(id); continue; }
        setTaskDone(store, id, true);
        done.push(toAgentJson(task, store));
      }
      if (done.length) commit();
      return toolText({ ok: done.length > 0, completed: done, missing });
    },
  }));

  disposables.push(mcp.registerTool(`${PLUGIN_ID}.tools.projects`, {
    async execute() {
      return toolText({
        defaultProject: projectName(defaultProjectId()),
        projects: store.projects.map(project => ({
          id: project.id,
          name: project.name,
          color: project.color,
          default: project.id === defaultProjectId(),
          open: store.tasks.filter(task => task.projectId === project.id && !task.done).length,
        })),
      });
    },
  }));

  return {
    dispose() {
      for (const disposable of disposables) {
        try { disposable?.dispose?.(); } catch { /* already gone */ }
      }
    },
  };
}

function registerContextProvider() {
  return agents.registerContextProvider(`${PLUGIN_ID}.context`, {
    async query(text) {
      const needle = String(text ?? '').trim().toLowerCase();
      const today = dayKey();
      return tasksOn(store, today, { filter: 'open' })
        .filter(task => !needle || task.title.toLowerCase().includes(needle) || String(task.notes ?? '').toLowerCase().includes(needle))
        .slice(0, 12)
        .map(task => ({
          id: task.id,
          label: task.title,
          detail: [
            projectName(task.projectId),
            dueState(task, today).kind === 'none' ? null : dueState(task, today).label,
            task.focus ? t('今日焦点', 'focus') : null,
          ].filter(Boolean).join(' · '),
          badge: '@todo',
        }));
    },
    async resolve(taskId) {
      const task = taskById(store, taskId);
      if (!task) return { title: taskId, content: t('找不到这条待办。', 'No such task.') };
      const today = dayKey();
      const lines = [
        `# ${task.title}`,
        '',
        `- ${t('项目', 'Project')}: ${projectName(task.projectId)}`,
        `- ${t('计划日期', 'Planned')}: ${task.day}`,
        `- ${t('截止', 'Due')}: ${task.due || t('无', 'none')}`,
        `- ${t('状态', 'Status')}: ${task.done ? t('已完成', 'done') : t('待办', 'open')}`,
        `- ${t('优先级', 'Priority')}: ${PRIORITIES[task.priority]?.label ?? '普通'}`,
        `- ${t('创建于', 'Created')}: ${new Date(task.createdAt).toISOString()}`,
      ];
      if (task.carried > 0) lines.push(`- ${t('顺延次数', 'Carried')}: ${task.carried}`);
      if (task.focus) lines.push(`- ${t('今日焦点', 'Focus')}: yes`);
      if (task.notes) lines.push('', task.notes);
      return { title: task.title, content: lines.join('\n') };
    },
  });
}

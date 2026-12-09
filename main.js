// Octo Todo — a calm, day-first personal to-do board for Octopus.
//
// Design notes live in docs/design.md: Things 3's quiet single-day focus, Todoist's fast capture and
// projects, Sunsama's daily roll-over ritual, Linear's compact rows and keyboard reach. Everything is
// stored as one JSON document in ctx.globalState, so the board survives restarts with no external service.

import * as octopus from 'octopus';
import {
  ASSIGN_STRATEGIES,
  PRIORITIES,
  PROJECT_COLORS,
  acceptRun,
  addDays,
  capacityState,
  completeTasks,
  addPoolTarget,
  addProject,
  addView,
  addTask,
  applyAssignments,
  applyImport,
  assignTask,
  attachRunSession,
  autopilotCandidates,
  createdLabel,
  createStore,
  dailyDigest,
  dayKey,
  dayNumber,
  dayStats,
  deleteTasks,
  elapsedSeconds,
  deleteProject,
  deleteTask,
  dueState,
  duplicateTask,
  finishRun,
  formatFullDate,
  formatMinutes,
  formatMonthDay,
  groupByProject,
  isRunning,
  isValidDay,
  normalizeStore,
  parseEstimate,
  parseQuickAdd,
  reminderDue,
  pauseAllTimers,
  pauseTimer,
  planAutopilot,
  reconcileRuns,
  poolLoad,
  pickPoolTarget,
  planAssignments,
  planImport,
  poolTargets,
  queuedAgentTasks,
  rejectRun,
  relativeDayLabel,
  removePoolTarget,
  removeView,
  renameProject,
  reorderTask,
  rollover,
  rolloverCandidates,
  restoreTasks,
  runLabel,
  runningTaskCount,
  runningTimerCount,
  setDefaultProject,
  setProjectBinding,
  setProjectColor,
  setTaskDone,
  startRun,
  startTimer,
  submitReport,
  summarize,
  moveTasksToDay,
  templateToInput,
  addTemplate,
  removeTemplate,
  viewMatches,
  taskById,
  taskByExternal,
  tasksOn,
  toAgentJson,
  updateDispatch,
  updatePoolTarget,
  updateTask,
  weekdayIndex as weekdayOf,
  WEEKDAY_SHORT,
  weekDays,
} from './core.js';
import {
  FORMATS,
  parseCsv,
  parseJsonRows,
  parseMarkdown,
  readXlsx,
  rowsToImport,
  taskToRow,
  toCsv,
  toJson,
  toMarkdown,
  toXlsx,
  parseFlexibleDate,
} from './portability.js';
import { renderWeekBoard as renderWeekBoardView } from './week.js';
import {
  STORY_LIST_PATH,
  TAPD_HOST,
  buildStoryListBody,
  dscTokenOf,
  parseStoryList,
  storyNote,
  storyUrl,
} from './tapd.js';

const proc = octopus.process;

const {
  agents,
  bots,
  commands,
  config,
  env,
  fs,
  mcp,
  notifications,
  panels,
  projects,
  secrets,
  shell,
  sessions,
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
  dispatchAgent: `${PLUGIN_ID}.dispatchAgent`,
  dispatchProject: `${PLUGIN_ID}.dispatchProject`,
  autopilot: `${PLUGIN_ID}.autopilot`,
  autopilotLimit: `${PLUGIN_ID}.autopilotLimit`,
  autopilotStrategy: `${PLUGIN_ID}.autopilotStrategy`,
  coordinatorBot: `${PLUGIN_ID}.coordinatorBot`,
  defaultExecution: `${PLUGIN_ID}.defaultExecution`,
  capacityGuard: `${PLUGIN_ID}.capacityGuard`,
  tapdWorkspaceId: `${PLUGIN_ID}.tapdWorkspaceId`,
  tapdMe: `${PLUGIN_ID}.tapdMe`,
};

const CMD = {
  openBoard: `${PLUGIN_ID}.openBoard`,
  openPanel: `${PLUGIN_ID}.openPanel`,
  quickAdd: `${PLUGIN_ID}.quickAdd`,
  addToToday: `${PLUGIN_ID}.addToToday`,
  data: `${PLUGIN_ID}.importExport`,
  tapd: `${PLUGIN_ID}.tapdImport`,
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
  selectMode: false,
  selected: [],
  viewMode: 'day',
  composer: { text: '', projectId: '', due: '', rev: 0 },
};

function t(zh, en) {
  return String(env.language ?? '').startsWith('zh') ? zh : en;
}

function effectiveDay() {
  return uiState.followToday ? dayKey() : uiState.day;
}

function defaultExecution() {
  const value = config.get(KEY.defaultExecution);
  return value === 'manual' ? 'manual' : 'auto';
}

function dispatchCaps() {
  return {
    maxPerAgent: store.settings.autopilot?.maxPerAgent ?? 2,
    maxPerProject: store.settings.autopilot?.maxPerProject ?? 2,
  };
}

/** Tasks in a todo project bound to a code project only want targets of that project. */
function eligibleForTask(task, target) {
  if (!task || !target) return true;
  if (target.kind === 'bot') return true;
  const todoProject = store.projects.find(project => project.id === task.projectId);
  const bound = todoProject?.bindingProjectId;
  if (!bound) return true;
  return target.projectId === bound;
}

async function reconcileRunsOnStart() {
  const running = store.tasks.filter(task => task.dispatch?.state === 'running');
  if (!running.length) return;
  let list;
  try {
    list = await sessions.list();
  } catch {
    return;
  }
  const live = [];
  const idle = [];
  for (const session of Array.isArray(list) ? list : []) {
    const itemId = session?.itemId;
    if (!itemId) continue;
    live.push(itemId);
    if (session.isTurnActive !== true) idle.push(itemId);
  }
  const result = reconcileRuns(store, live, {
    idleIds: idle,
    interruptedMessage: t('应用重启后找不到这次执行的会话', 'The session is gone after a restart'),
  });
  if (result.interrupted || result.recovered) {
    saveSoon(0);
    ui.toast(
      t(`恢复执行状态：中断 ${result.interrupted}，转为待复核 ${result.recovered}`,
        `Recovered runs: ${result.interrupted} interrupted, ${result.recovered} ready for review`),
      { kind: result.interrupted ? 'warning' : 'info' },
    );
  }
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

function toggleSelect(taskId) {
  const selected = uiState.selected;
  const index = selected.indexOf(taskId);
  if (index >= 0) selected.splice(index, 1);
  else selected.push(taskId);
  refreshSurfaces();
}

function selectedVisibleIds() {
  const { groups, doneTasks } = currentGroups();
  return [...groups.flatMap(group => group.tasks), ...doneTasks]
    .filter(task => !task.done)
    .map(task => task.id);
}

function clearSelection() {
  uiState.selected = [];
  refreshSurfaces();
}

function exitSelectMode() {
  uiState.selectMode = false;
  uiState.selected = [];
  refreshSurfaces();
}

function selectionBar() {
  if (!uiState.selectMode) return null;
  const count = uiState.selected.length;
  const visible = selectedVisibleIds();
  return ui.row({
    gap: 0.5,
    align: 'center',
    wrap: true,
    padding: [0.55, 0.75],
    radius: 10,
    background: 'surfaceMuted',
    border: 'accent',
  }, [
    ui.icon('lucide:check-check', { size: 'sm', color: 'accent' }),
    ui.text(count ? t(`已选 ${count} 项`, `${count} selected`) : t('勾选要批量处理的待办', 'Select tasks to batch them'), {
      variant: 'caption',
      color: 'secondary',
      grow: 1,
    }),
    ui.button({
      label: t('全选', 'Select all'),
      size: 'sm',
      variant: 'ghost',
      disabled: visible.length === 0,
      onClick: () => {
        uiState.selected = visible.slice(0, 200);
        refreshSurfaces();
      },
    }),
    ui.button({
      label: t('完成', 'Complete'),
      size: 'sm',
      disabled: count === 0,
      onClick: () => {
        const done = completeTasks(store, [...uiState.selected]);
        uiState.selected = [];
        commit({ toast: t(`已完成 ${done} 项`, `Completed ${done}`), kind: 'success' });
      },
    }),
    ui.button({
      label: t('顺延…', 'Move…'),
      size: 'sm',
      icon: 'lucide:sunrise',
      disabled: count === 0,
      onClick: () => void moveTasksDialog([...uiState.selected]),
    }),
    ui.button({
      label: t('分配', 'Assign'),
      size: 'sm',
      icon: 'lucide:shuffle',
      disabled: count === 0,
      onClick: () => {
        const ids = [...uiState.selected];
        uiState.selected = [];
        refreshSurfaces();
        void openAutoAssignDialog(ids);
      },
    }),
    ui.button({
      label: t('删除', 'Delete'),
      size: 'sm',
      variant: 'ghost',
      icon: 'lucide:trash-2',
      disabled: count === 0,
      onClick: async () => {
        const ids = [...uiState.selected];
        const ok = await ui.confirm({
          title: t('删除选中', 'Delete selected'),
          message: t(`会删除 ${ids.length} 项待办。`, `This deletes ${ids.length} task(s).`),
          confirmLabel: t('删除', 'Delete'),
          danger: true,
        });
        if (!ok) return;
        const snapshots = deleteTasks(store, ids);
        uiState.selected = [];
        saveSoon();
        refreshSurfaces();
        ui.toast(t(`已删除 ${snapshots.length} 项`, `Deleted ${snapshots.length}`), {
          kind: 'info',
          actions: [{ label: t('撤销', 'Undo'), onClick: () => { restoreTasks(store, snapshots); commit(); } }],
        });
      },
    }),
    ui.iconButton({ icon: 'lucide:x', size: 'sm', tooltip: t('退出多选', 'Exit selection'), onClick: () => exitSelectMode() }),
  ]);
}

function repeatOptions() {
  return [
    { value: '', label: t('不重复', 'No repeat') },
    { value: 'daily', label: t('每天', 'Every day') },
    { value: 'weekdays', label: t('工作日', 'Weekdays') },
    { value: 'weekly', label: t('每周', 'Every week') },
    { value: 'monthly', label: t('每月', 'Every month') },
  ];
}

function blockedOptions() {
  return [
    { value: '', label: t('正常', 'Ready') },
    { value: 'waiting', label: t('等待别人', 'Waiting on someone') },
    { value: 'review', label: t('等评审', 'Waiting for review') },
    { value: 'blocked', label: t('被阻塞', 'Blocked') },
  ];
}

function blockedLabel(value) {
  return blockedOptions().find(option => option.value === value)?.label ?? '';
}

function repeatLabel(value) {
  return repeatOptions().find(option => option.value === value)?.label ?? '';
}

function addChecklistItem(draft, text) {
  const clean = String(text ?? '').trim();
  if (!clean) return;
  draft.checklist.push({
    id: `c${Date.now().toString(36)}${draft.checklist.length}`,
    text: clean,
    done: false,
  });
  draft.checklistText = '';
  draft.checklistRev += 1;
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

  const guard = config.get(KEY.capacityGuard);
  if (typeof guard === 'boolean') store.settings.capacityGuard = guard;
  const autopilot = config.get(KEY.autopilot);
  if (autopilot === 'auto' || autopilot === 'off') store.settings.autopilot.mode = autopilot;
  const limit = Number(config.get(KEY.autopilotLimit));
  if (Number.isFinite(limit) && limit > 0) store.settings.autopilot.limit = Math.max(1, Math.min(10, Math.round(limit)));
  const strategy = config.get(KEY.autopilotStrategy);
  if (ASSIGN_STRATEGIES.includes(strategy) && strategy !== 'manual') store.settings.autopilot.strategy = strategy;

  readDispatchDefaults();
}

async function saveDraftAsTemplate(draft) {
  const title = String(draft.title ?? '').trim();
  if (!title) {
    ui.toast(t('先写标题再存模板', 'Add a title first'), { kind: 'info' });
    return;
  }
  const name = await ui.prompt({
    title: t('存为模板', 'Save as template'),
    placeholder: t('模板名称', 'Template name'),
    value: title,
  });
  if (name === null || name === undefined) return;
  const template = addTemplate(store, {
    name: String(name).trim() || title,
    title,
    notes: draft.notes,
    projectId: draft.projectId,
    priority: draft.priority,
    repeat: draft.repeat,
    execution: draft.execution,
    estimate: draft.estimate,
    checklist: (draft.checklist ?? []).map(item => item.text),
  });
  if (!template) return;
  commit({ toast: t(`已存为模板「${template.name}」`, `Saved template "${template.name}"`), kind: 'success' });
}

function openTemplatesDialog() {
  let name = '';
  let rev = 0;
  void ui.showDialog({
    title: t('任务模板', 'Task templates'),
    size: 'sm',
    render: ({ close, invalidate }) => {
      const templates = store.templates ?? [];
      return ui.column({ gap: 0.9, height: 480, width: 'fill' }, [
        ui.row({ gap: 0.5, align: 'center' }, [
          ui.icon('lucide:layout-template', { size: 'sm', color: 'accent' }),
          ui.text(t('任务模板', 'Task templates'), { variant: 'heading', grow: 1 }),
          ui.text(`${templates.length}`, { variant: 'caption', color: 'muted' }),
        ]),
        ui.text(
          t('模板保存标题、项目、优先级、重复、工时和检查项；套用时计划在今天，可以再改。',
            'A template keeps title, project, priority, repeat, estimate and checklist; it lands today and stays editable.'),
          { variant: 'caption', color: 'muted' },
        ),
        ui.scroll({ direction: 'vertical', grow: 1 }, ui.column({ gap: 0.3 }, templates.length
          ? templates.map(template => ui.column({
            key: `template:${template.id}`,
            gap: 0.15,
            padding: [0.45, 0.55],
            radius: 8,
            background: 'surfaceMuted',
          }, [
            ui.row({ gap: 0.4, align: 'center' }, [
              ui.text(template.name, { variant: 'body', grow: 1, truncate: true }),
              ui.button({
                label: t('使用', 'Use'),
                size: 'sm',
                variant: 'primary',
                onClick: () => {
                  const projectId = store.projects.some(entry => entry.id === template.projectId)
                    ? template.projectId
                    : uiState.composer.projectId;
                  const task = addTask(store, templateToInput(template, { day: effectiveDay(), projectId }));
                  if (!task) return;
                  commit({ toast: t(`已用模板新建「${task.title}」`, `Created "${task.title}" from a template`), kind: 'success' });
                  close(true);
                },
              }),
              ui.iconButton({
                icon: 'lucide:trash-2',
                size: 'sm',
                tooltip: t('删除模板', 'Delete template'),
                onClick: () => { removeTemplate(store, template.id); commit(); invalidate(); },
              }),
            ]),
            ui.text(
              [
                template.projectId ? projectName(template.projectId) : '',
                template.repeat ? repeatLabel(template.repeat) : '',
                template.estimate ? formatMinutes(template.estimate) : '',
                template.checklist?.length ? t(`${template.checklist.length} 个检查项`, `${template.checklist.length} checklist`) : '',
              ].filter(Boolean).join(' · ') || t('无附加设置', 'No extra settings'),
              { variant: 'caption', color: 'muted', truncate: true },
            ),
          ]))
          : [ui.text(t('还没有模板。在编辑待办时点「存为模板」，或把当前输入存下来。', 'No templates yet. Save one from the editor or below.'), { variant: 'caption', color: 'muted' })])),
        ui.divider(),
        ui.text(t('把快速输入框里的内容存为模板', 'Save the quick-capture text as a template'), { variant: 'caption', color: 'secondary' }),
        ui.row({ gap: 0.5, align: 'center' }, [
          ui.input({
            placeholder: t('模板名称', 'Template name'),
            value: name,
            rev,
            grow: 1,
            onChange: value => { name = value; invalidate(); },
            onSubmit: value => { name = value; save(); },
          }),
          ui.button({
            label: t('保存当前输入', 'Save composer'),
            size: 'sm',
            variant: 'primary',
            icon: 'lucide:save',
            disabled: !String(uiState.composer.text ?? '').trim() || !String(name ?? '').trim(),
            onClick: () => save(),
          }),
        ]),
        ui.row({ gap: 0.5, align: 'center' }, [
          ui.row({ grow: 1 }),
          ui.button({ label: t('关闭', 'Close'), size: 'sm', onClick: () => close(undefined) }),
        ]),
      ]);

      function save() {
        const raw = String(uiState.composer.text ?? '').trim();
        const clean = String(name ?? '').trim();
        if (!raw || !clean) return;
        const parsed = parseQuickAdd(raw, { today: dayKey(), projects: store.projects });
        addTemplate(store, {
          name: clean,
          title: parsed.title || raw,
          projectId: parsed.projectId || uiState.composer.projectId,
          priority: parsed.priority,
          estimate: parsed.estimate,
        });
        name = '';
        rev += 1;
        commit({ toast: t(`已保存模板「${clean}」`, `Saved template "${clean}"`), kind: 'success' });
        invalidate();
      }
    },
  });
}

function openViewsDialog() {
  let name = '';
  let rev = 0;
  void ui.showDialog({
    title: t('保存的筛选', 'Saved filters'),
    size: 'sm',
    render: ({ close, invalidate }) => {
      const views = store.settings.views ?? [];
      const projectLabel = value => value === 'all' ? t('全部项目', 'All projects') : projectName(value);
      const filterLabel = value => ({ open: t('待办', 'Open'), all: t('全部', 'All'), done: t('完成', 'Done') }[value] ?? value);
      return ui.column({ gap: 0.9, height: 460, width: 'fill' }, [
        ui.row({ gap: 0.5, align: 'center' }, [
          ui.icon('lucide:list-filter', { size: 'sm', color: 'accent' }),
          ui.text(t('保存的筛选', 'Saved filters'), { variant: 'heading', grow: 1 }),
          ui.text(`${views.length}`, { variant: 'caption', color: 'muted' }),
        ]),
        ui.text(
          t('把当前的筛选（状态 / 项目 / 搜索）存成一个视图，下次一键切回。',
            'Store the current filter (state, project, search) as a view and switch back in one click.'),
          { variant: 'caption', color: 'muted' },
        ),
        ui.scroll({ direction: 'vertical', grow: 1 }, ui.column({ gap: 0.3 }, views.length
          ? views.map(view => ui.column({
            key: `view:${view.id}`,
            gap: 0.15,
            padding: [0.45, 0.55],
            radius: 8,
            background: viewMatches(view, uiState) ? 'surfaceMuted' : undefined,
          }, [
            ui.row({ gap: 0.4, align: 'center' }, [
              ui.text(view.name, { variant: 'body', grow: 1, truncate: true }),
              ui.button({
                label: t('应用', 'Apply'),
                size: 'sm',
                onClick: () => {
                  uiState.filter = view.filter;
                  uiState.project = view.projectId;
                  uiState.query = view.query;
                  uiState.selected = [];
                  refreshSurfaces();
                  close(true);
                },
              }),
              ui.iconButton({
                icon: 'lucide:trash-2',
                size: 'sm',
                tooltip: t('删除视图', 'Delete view'),
                onClick: () => { removeView(store, view.id); commit(); invalidate(); },
              }),
            ]),
            ui.text(
              [filterLabel(view.filter), projectLabel(view.projectId), view.query ? `“${view.query}”` : ''].filter(Boolean).join(' · '),
              { variant: 'caption', color: 'muted', truncate: true },
            ),
          ]))
          : [ui.text(t('还没有保存的视图。', 'No saved views yet.'), { variant: 'caption', color: 'muted' })])),
        ui.divider(),
        ui.row({ gap: 0.5, align: 'center' }, [
          ui.input({
            placeholder: t('给当前筛选起个名字', 'Name the current filter'),
            value: name,
            rev,
            grow: 1,
            onChange: value => { name = value; invalidate(); },
            onSubmit: value => { name = value; save(); },
          }),
          ui.button({
            label: t('保存当前', 'Save current'),
            size: 'sm',
            variant: 'primary',
            icon: 'lucide:save',
            disabled: !String(name ?? '').trim(),
            onClick: () => save(),
          }),
        ]),
        ui.row({ gap: 0.5, align: 'center' }, [
          ui.text(t(`当前：${filterLabel(uiState.filter)} · ${projectLabel(uiState.project)}${uiState.query ? ` · ${uiState.query}` : ''}`,
            `Now: ${filterLabel(uiState.filter)} · ${projectLabel(uiState.project)}${uiState.query ? ` · ${uiState.query}` : ''}`), {
            variant: 'caption',
            color: 'muted',
            grow: 1,
          }),
          ui.button({ label: t('关闭', 'Close'), size: 'sm', onClick: () => close(undefined) }),
        ]),
      ]);

      function save() {
        const clean = String(name ?? '').trim();
        if (!clean) return;
        addView(store, {
          name: clean,
          filter: uiState.filter,
          projectId: uiState.project,
          query: uiState.query,
        });
        name = '';
        rev += 1;
        commit({ toast: t(`已保存视图「${clean}」`, `Saved view "${clean}"`), kind: 'success' });
        invalidate();
      }
    },
  });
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
  ctx.subscriptions.push(commands.register(CMD.data, () => openDataDialog()));
  ctx.subscriptions.push(commands.register(CMD.tapd, () => void openTapdImportDialog()));

  ctx.subscriptions.push(config.onDidChange(guarded('config change', () => {
    readSettings();
    startAutopilotTimer();
    refreshSurfaces();
  })));

  ctx.subscriptions.push(registerTools());
  ctx.subscriptions.push(registerContextProvider());
  ctx.subscriptions.push(sessions.onDidFinishTurn(guarded('run finished', handleTurnFinished)));
  if (typeof sessions.onDidEndSession === 'function') {
    ctx.subscriptions.push(sessions.onDidEndSession(guarded('run session ended', handleSessionEnded)));
  }

  statusItem = statusBar.create(STATUS_ID);
  statusItem.onClick = () => void openBoard();
  ctx.subscriptions.push(statusItem);

  await reconcileRunsOnStart();
  if (pauseAllTimers(store)) saveSoon(0);
  startTimerTicker();
  startReminderTimer();
  setTimeout(() => { void checkDailyReminder(); }, 2000)?.unref?.();
  await maybeRollover();
  store.settings.lastOpenedDay = dayKey();
  saveSoon(0);
  updateStatusBar();
  refreshSurfaces();
  startAutopilotTimer();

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

function startReminderTimer() {
  if (reminderTimer) clearInterval(reminderTimer);
  reminderTimer = setInterval(() => { void checkDailyReminder(); }, 5 * 60 * 1000);
  reminderTimer?.unref?.();
}

function digestText(digest) {
  const c = digest.capacity;
  const lines = [
    t(`${digest.stats.open} 项待办 · ${digest.stats.done} 项完成 · ${digest.review.length} 项待复核`,
      `${digest.stats.open} open · ${digest.stats.done} done · ${digest.review.length} to review`),
    t(
      `预计 ${formatMinutes(c.planned) || '0m'} / 容量 ${formatMinutes(c.capacity) || '不限'}${c.over ? `（超出 ${formatMinutes(c.overBy)}）` : ''}${c.spent ? ` · 实际 ${formatMinutes(c.spent)}` : ''}`,
      `est. ${formatMinutes(c.planned) || '0m'} / ${formatMinutes(c.capacity) || 'no limit'}${c.over ? ` (${formatMinutes(c.overBy)} over)` : ''}${c.spent ? ` · tracked ${formatMinutes(c.spent)}` : ''}`,
    ),
    digest.overdue.length ? t(`逾期 ${digest.overdue.length} 项`, `${digest.overdue.length} overdue`) : '',
    digest.blocked.length ? t(`阻塞 ${digest.blocked.length} 项`, `${digest.blocked.length} blocked`) : '',
    digest.focus.length
      ? t(`今日焦点：${digest.focus.map(task => task.title).join('、')}`, `Focus: ${digest.focus.map(task => task.title).join(', ')}`)
      : '',
  ];
  return lines.filter(Boolean).join('\n');
}

function digestMarkdown(digest) {
  const lines = [
    `# ${t('今日待办', 'Today')} · ${formatFullDate(digest.day)}`,
    '',
    digestText(digest).split('\n').map(line => `- ${line}`).join('\n'),
  ];
  const section = (title, tasks) => {
    if (!tasks.length) return;
    lines.push('', `## ${title}`, ...tasks.slice(0, 10).map(task => `- ${task.title}`));
  };
  section(t('待复核', 'Waiting for review'), digest.review);
  section(t('逾期', 'Overdue'), digest.overdue);
  section(t('阻塞', 'Blocked'), digest.blocked);
  section(t('今日焦点', 'Focus'), digest.focus);
  section(t('排队中', 'Queued'), digest.queued);
  return lines.join('\n');
}

async function checkDailyReminder() {
  if (!ready || !reminderDue(store)) return;
  const digest = dailyDigest(store, dayKey());
  store.settings.reminders.lastShownDay = dayKey();
  saveSoon(0);
  try {
    await notifications.show(t('今日待办', 'Today’s tasks'), digestText(digest));
  } catch {
    // notifications are optional; a denied permission must not break the day
  }
}

function startTimerTicker() {
  if (timerTicker) clearInterval(timerTicker);
  timerTicker = setInterval(() => {
    if (runningTimerCount(store) > 0) refreshSurfaces();
  }, 30_000);
  timerTicker?.unref?.();
}

export function deactivate() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = null;
  if (timerTicker) clearInterval(timerTicker);
  timerTicker = null;
  if (reminderTimer) clearInterval(reminderTimer);
  reminderTimer = null;
  if (autopilotTimer) clearInterval(autopilotTimer);
  autopilotTimer = null;
  if (autopilotStart) clearTimeout(autopilotStart);
  autopilotStart = null;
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
  if (uiState.viewMode === 'week') return renderWeekBoard();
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
    selectionBar(),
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
      ui.iconButton({
        icon: 'lucide:calendar-days',
        size: 'sm',
        tooltip: t('周视图', 'Week view'),
        onClick: () => { uiState.viewMode = 'week'; refreshSurfaces(); },
      }),
      ui.iconButton({
        icon: 'lucide:check-check',
        size: 'sm',
        tooltip: uiState.selectMode ? t('退出多选', 'Exit selection') : t('多选', 'Select tasks'),
        onClick: () => {
          if (uiState.selectMode) exitSelectMode();
          else { uiState.selectMode = true; uiState.selected = []; refreshSurfaces(); }
        },
      }),
      ui.iconButton({
        icon: 'lucide:shuffle',
        size: 'sm',
        tooltip: t('随机分配今日待办', 'Distribute today’s tasks'),
        onClick: () => void openAutoAssignDialog(),
      }),
      ui.iconButton({
        icon: 'lucide:calendar-days',
        size: 'sm',
        tooltip: t('周视图', 'Week view'),
        onClick: () => { uiState.viewMode = 'week'; refreshSurfaces(); },
      }),
      ui.iconButton({
        icon: 'lucide:check-check',
        size: 'sm',
        tooltip: uiState.selectMode ? t('退出多选', 'Exit selection') : t('多选', 'Select tasks'),
        onClick: () => {
          if (uiState.selectMode) exitSelectMode();
          else { uiState.selectMode = true; uiState.selected = []; refreshSurfaces(); }
        },
      }),
      ui.iconButton({
        icon: 'lucide:shuffle',
        size: 'sm',
        tooltip: t('随机分配今日待办', 'Distribute today’s tasks'),
        onClick: () => void openAutoAssignDialog(),
      }),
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
  const capacity = capacityState(store, effectiveDay(), store.settings.capacityMinutes);
  const queue = queuedAgentTasks(store, effectiveDay()).length;
  const queuePlan = planAutopilot(store, {
    limit: Math.max(1, store.settings.autopilot.limit),
    capacityMinutes: store.settings.capacityMinutes,
    respectCapacity: store.settings.capacityGuard !== false,
  });
  const capacityWaiting = queuePlan.capacitySkipped.length;
  const capacityText = capacity.planned
    ? t(
      `预计 ${formatMinutes(capacity.planned)}${capacity.capacity ? ` / ${formatMinutes(capacity.capacity)}` : ''}${capacity.over ? ` · 超出 ${formatMinutes(capacity.overBy)}` : capacity.capacity ? ` · 剩余 ${formatMinutes(Math.max(0, capacity.capacity - capacity.planned))}` : ''}${capacity.spent ? ` · 实际 ${formatMinutes(capacity.spent)}` : ''}${queue ? ` · 队列 ${queue}${capacityWaiting ? `（容量 ${capacityWaiting}）` : ''}` : ''}`,
      `est. ${formatMinutes(capacity.planned)}${capacity.capacity ? ` / ${formatMinutes(capacity.capacity)}` : ''}${capacity.over ? ` · ${formatMinutes(capacity.overBy)} over` : capacity.capacity ? ` · ${formatMinutes(Math.max(0, capacity.capacity - capacity.planned))} left` : ''}${capacity.spent ? ` · tracked ${formatMinutes(capacity.spent)}` : ''}${queue ? ` · queue ${queue}${capacityWaiting ? ` (capacity ${capacityWaiting})` : ''}` : ''}`,
    )
    : '';
  return ui.column({ gap: 0.35 }, [
    ui.row({ gap: 0.75, align: 'center' }, [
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
    ]),
    capacityText
      ? ui.row({ gap: 0.35, align: 'center' }, [
        ui.icon('lucide:clock-3', { size: 'xs', color: capacity.over ? 'warning' : 'muted' }),
        ui.text(capacityText, { variant: 'caption', color: capacity.over ? 'warning' : 'muted' }),
      ])
      : null,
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
  const placeholder = t(
    `添加到「${projectName(projectId)}」· 支持 明天 / #项目 / !重要 / ~截止`,
    `Add to "${projectName(projectId)}" · try tomorrow / #project / !important / ~due`,
  );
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
  const task = createFromText(text, {
    projectId: uiState.composer.projectId,
    day: effectiveDay(),
    due: composerDueDate(),
  });
  if (!task) {
    ui.toast(t('写点什么，例如「写周报 明天 #工作 !重要」', 'Type something like "write report tomorrow #work !important"'), { kind: 'info' });
    return;
  }
  uiState.composer.text = '';
  uiState.composer.rev += 1;
  commit({ toast: t(`已添加「${task.title}」`, `Added "${task.title}"`), kind: 'success' });
}

/** Quick capture: understands "明天 / 周五 / #项目 / !重要 / ~截止日期 / *焦点". */
function createFromText(text, defaults = {}) {
  const parsed = parseQuickAdd(text, { today: dayKey(), projects: store.projects });
  const title = parsed.title || (defaults.fallbackTitle === false ? '' : String(text ?? '').trim());
  if (!title) return null;
  return addTask(store, {
    title,
    projectId: parsed.projectId || defaults.projectId || defaultProjectId(),
    day: parsed.day || defaults.day || effectiveDay(),
    due: parsed.due || defaults.due || '',
    priority: parsed.priority || 0,
    focus: parsed.focus === true,
    estimate: parsed.estimate || defaults.estimate || 0,
    execution: defaults.execution || defaultExecution(),
  });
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
      onChange: value => { uiState.filter = value; uiState.selected = []; refreshSurfaces(); },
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
      onChange: value => { uiState.query = value; uiState.selected = []; refreshSurfaces(); },
    }),
    ui.iconButton({
      icon: 'lucide:list-filter',
      size: 'sm',
      tooltip: t('保存的筛选', 'Saved filters'),
      onClick: () => openViewsDialog(),
    }),
    ui.iconButton({
      icon: 'lucide:layout-template',
      size: 'sm',
      tooltip: t('任务模板', 'Task templates'),
      onClick: () => openTemplatesDialog(),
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
    onClick: () => { uiState.project = projectId; uiState.selected = []; refreshSurfaces(); },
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
      group.project.bindingProjectId
        ? ui.iconButton({
          icon: 'lucide:link-2',
          size: 'sm',
          tooltip: t(`切换到代码项目「${group.project.bindingProjectName || group.project.bindingProjectId}」`, `Switch to ${group.project.bindingProjectName || group.project.bindingProjectId}`),
          onClick: () => void switchToBoundProject(group.project.id),
        })
        : null,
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
  const run = runLabel(task);
  const selecting = uiState.selectMode;
  const selected = selecting && uiState.selected.includes(task.id);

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
  if (task.repeat) {
    meta.push(ui.text(repeatLabel(task.repeat), { variant: 'caption', color: 'muted' }));
  }
  if (task.estimate) {
    meta.push(ui.text(formatMinutes(task.estimate), { variant: 'caption', color: 'muted' }));
  }
  if (task.tags?.length) {
    meta.push(ui.text(task.tags.map(tag => `#${tag}`).join(' '), { variant: 'caption', color: 'muted', truncate: true }));
  }
  if (task.blocked) {
    meta.push(ui.badge(blockedLabel(task.blocked), { color: task.blocked === 'blocked' ? 'danger' : 'warning' }));
  }
  const tracked = elapsedSeconds(task);
  if (tracked > 0 || task.timerStartedAt) {
    meta.push(ui.row({ gap: 0.2, align: 'center' }, [
      ui.icon('lucide:timer', { size: 'xs', color: task.timerStartedAt ? 'accent' : 'muted' }),
      ui.text(formatMinutes(Math.round(tracked / 60)), { variant: 'caption', color: task.timerStartedAt ? 'accent' : 'muted' }),
    ]));
  }
  if (task.checklist?.length) {
    const checked = task.checklist.filter(item => item.done).length;
    meta.push(ui.row({ gap: 0.2, align: 'center' }, [
      ui.icon('lucide:list-checks', { size: 'xs', color: 'muted', tooltip: t('检查项', 'checklist') }),
      ui.text(`${checked}/${task.checklist.length}`, { variant: 'caption', color: 'muted' }),
    ]));
  }
  if (task.execution === 'manual') {
    meta.push(ui.text(t('仅手动', 'manual'), { variant: 'caption', color: 'muted' }));
  }
  if (task.dispatch?.assignment?.name && (task.dispatch.state === 'none' || task.dispatch.state === 'queued')) {
    meta.push(ui.text(`→ ${task.dispatch.assignment.name}`, { variant: 'caption', color: 'muted' }));
  }
  if (run) {
    meta.push(ui.badge(run.text, { color: run.tone }));
  } else if (task.dispatch?.assignment?.name && !done) {
    meta.push(ui.text(`→ ${task.dispatch.assignment.name}`, { variant: 'caption', color: 'muted', truncate: true }));
  }

  return ui.column({ key: `task:${task.id}`, gap: 0.15 }, [
    ui.row({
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
        tooltip: selecting
          ? (selected ? t('取消选择', 'Deselect') : t('选择', 'Select'))
          : (done ? t('标记未完成', 'Mark as open') : t('完成', 'Complete')),
        onClick: () => (selecting ? toggleSelect(task.id) : toggleTask(task.id)),
      }, [
        selecting
          ? ui.icon(selected ? 'lucide:check' : 'lucide:square', {
            size: 'sm',
            color: selected ? 'accent' : 'muted',
          })
          : ui.icon(done ? 'lucide:check-circle-2' : 'lucide:circle', {
            size: 'sm',
            color: done ? 'success' : 'muted',
          }),
      ]),
      ui.column({
        gap: 0.15,
        grow: 1,
        onClick: () => (selecting ? toggleSelect(task.id) : openEditor(task.id, task.day)),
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
          task.external?.url
            ? ui.row({
              padding: 0.15,
              radius: 4,
              tooltip: task.external.url,
              onClick: () => { void shell.open(task.external.url).catch(() => {}); },
            }, [ui.icon('lucide:external-link', { size: 'xs', color: 'accent' })])
            : null,
        ]),
        meta.length
          ? ui.row({ gap: 0.5, align: 'center', wrap: true }, meta)
          : null,
      ]),
      !done && isRunnable(task)
        ? ui.iconButton({
          icon: 'lucide:play',
          size: 'sm',
          tooltip: t('派发执行', 'Run with an agent'),
          onClick: () => startTask(task.id),
        })
        : null,
      taskActions(task, done),
    ]),
    runRow(task),
  ]);
}

/** A compact strip under the row: what the automation is doing and the review actions. */
function runRow(task) {
  const dispatch = task.dispatch;
  const label = runLabel(task);
  if (!label || !dispatch) return null;
  const actions = [];
  if (dispatch.state === 'running') {
    actions.push(ui.button({
      label: t('取消执行', 'Cancel'),
      size: 'sm',
      variant: 'ghost',
      icon: 'lucide:x',
      onClick: () => cancelTask(task.id),
    }));
  } else if (dispatch.state === 'review') {
    actions.push(
      ui.button({ label: t('通过', 'Accept'), size: 'sm', variant: 'primary', icon: 'lucide:check', onClick: () => acceptTask(task.id) }),
      ui.button({ label: t('打回', 'Send back'), size: 'sm', icon: 'lucide:rotate-ccw', onClick: () => void openRejectDialog(task.id) }),
    );
  } else if (dispatch.state === 'failed' || dispatch.state === 'rework') {
    actions.push(ui.button({ label: t('重试', 'Retry'), size: 'sm', icon: 'lucide:rotate-ccw', onClick: () => startTask(task.id) }));
  }
  if (dispatch.report) {
    actions.unshift(ui.button({ label: t('报告', 'Report'), size: 'sm', variant: 'ghost', icon: 'lucide:file-text', onClick: () => openReportDialog(task.id) }));
  }
  const detail = dispatch.state === 'failed'
    ? (dispatch.error || t('执行失败', 'Run failed'))
    : dispatch.state === 'accepted'
      ? t(`${dispatch.agentName || 'Agent'} · 已验收`, `${dispatch.agentName || 'Agent'} · accepted`)
      : t(`${dispatch.agentName || 'Agent'} · 第 ${dispatch.attempts} 次`, `${dispatch.agentName || 'Agent'} · attempt ${dispatch.attempts}`);
  return ui.row({
    gap: 0.5,
    align: 'center',
    wrap: true,
    padding: [0.15, 0.5],
  }, [
    ui.row({ gap: 0.35, align: 'center', grow: 1 }, [
      ui.icon(
        dispatch.state === 'running' ? 'lucide:loader' : dispatch.state === 'review' ? 'lucide:flask-conical' : 'lucide:corner-down-right',
        { size: 'xs', color: label.tone === 'danger' ? 'danger' : label.tone === 'success' ? 'success' : 'accent' },
      ),
      ui.text(detail, { variant: 'caption', color: dispatch.state === 'failed' ? 'danger' : 'secondary', truncate: true }),
    ]),
    ...actions,
  ]);
}

function isRunnable(task) {
  const state = task.dispatch?.state ?? 'none';
  return state === 'none' || state === 'queued' || state === 'accepted' || state === 'failed' || state === 'rework';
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
    {
      label: t('移到日期…', 'Move to date…'),
      icon: 'lucide:calendar-days',
      onSelect: () => void moveTasksDialog([task.id]),
    },
    task.timerStartedAt
      ? { label: t('暂停计时', 'Pause timer'), icon: 'lucide:pause', onSelect: () => { pauseTimer(store, task.id); commit({ toast: t('已暂停计时', 'Timer paused'), kind: 'info' }); } }
      : { label: t('开始计时', 'Start timer'), icon: 'lucide:play', onSelect: () => { startTimer(store, task.id); commit(); } },
    {
      label: t(`状态：${blockedLabel(task.blocked) || t('正常', 'Ready')}`, 'Change state'),
      icon: 'lucide:circle-dot',
      children: blockedOptions().map(option => ({
        label: option.label,
        icon: option.value === task.blocked ? 'lucide:check' : 'lucide:circle',
        onSelect: () => {
          updateTask(store, task.id, { blocked: option.value });
          commit({ toast: t(`已标记为「${option.label}」`, `Marked as ${option.label}`), kind: 'info' });
        },
      })),
    },
    { label: t('复制一份', 'Duplicate'), icon: 'lucide:copy', onSelect: () => copyTask(task) },
    done ? null : {
      label: t('派发给 Agent…', 'Run with an agent…'),
      icon: 'lucide:play',
      onSelect: () => void openDispatchDialog(task.id),
    },
    done ? null : {
      label: t('执行设置', 'Run settings'),
      icon: 'lucide:settings-2',
      onSelect: () => void openDispatchDialog(task.id, { configureOnly: true }),
    },
    done ? null : { label: t('从执行池随机分配', 'Assign from the pool'), icon: 'lucide:shuffle', onSelect: () => openAssignTask(task.id) },
    { label: t('执行池…', 'Assignment pool…'), icon: 'lucide:layers', onSelect: () => openPoolDialog() },
    done ? null : {
      label: t('按执行池随机分配', 'Assign from the pool'),
      icon: 'lucide:shuffle',
      onSelect: () => openAssignTask(task.id),
    },
    done ? null : {
      label: task.execution === 'manual'
        ? t('允许自动执行', 'Allow autopilot')
        : t('改为仅手动', 'Manual only'),
      icon: 'lucide:workflow',
      onSelect: () => {
        updateTask(store, task.id, { execution: task.execution === 'manual' ? 'auto' : 'manual' });
        commit({ toast: t(task.execution === 'manual' ? '已改为仅手动' : '已允许自动执行', task.execution === 'manual' ? 'Manual only' : 'Autopilot allowed'), kind: 'info' });
      },
    },
    task.dispatch?.report
      ? { label: t('查看执行报告', 'View run report'), icon: 'lucide:file-text', onSelect: () => openReportDialog(task.id) }
      : null,
    task.dispatch?.state === 'review'
      ? { label: t('通过复核', 'Accept run'), icon: 'lucide:check', onSelect: () => acceptTask(task.id) }
      : null,
    task.dispatch?.state === 'review'
      ? { label: t('打回重做', 'Send back'), icon: 'lucide:rotate-ccw', onSelect: () => void openRejectDialog(task.id) }
      : null,
    task.dispatch?.state === 'running'
      ? { label: t('取消执行', 'Cancel run'), icon: 'lucide:x', onSelect: () => cancelTask(task.id) }
      : null,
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

async function moveTasksDialog(taskIds) {
  const ids = [...(taskIds ?? [])].filter(Boolean);
  if (!ids.length) return;
  const draft = { day: addDays(dayKey(), 1), rev: 0 };
  void ui.showDialog({
    title: t('移到日期', 'Move to date'),
    size: 'sm',
    render: ({ close, invalidate }) => ui.column({ gap: 0.9, width: 'fill' }, [
      ui.text(t(`移动 ${ids.length} 项待办`, `Move ${ids.length} task(s)`), { variant: 'heading' }),
      ui.row({ gap: 0.5, align: 'center', wrap: true }, [
        ui.button({
          label: t('明天', 'Tomorrow'),
          size: 'sm',
          onClick: () => { draft.day = addDays(dayKey(), 1); draft.rev += 1; invalidate(); },
        }),
        ui.button({
          label: t('下周一', 'Next Monday'),
          size: 'sm',
          onClick: () => { draft.day = addDays(weekStart(dayKey()), 7); draft.rev += 1; invalidate(); },
        }),
        ui.button({
          label: t('本周六', 'This Saturday'),
          size: 'sm',
          onClick: () => { draft.day = addDays(weekStart(dayKey()), 5); draft.rev += 1; invalidate(); },
        }),
      ]),
      labeled(t('目标日期', 'Target day'), ui.datePicker({
        value: draft.day,
        rev: draft.rev,
        onChange: value => { draft.day = value || dayKey(); },
      })),
      ui.row({ gap: 0.5, align: 'center' }, [
        ui.row({ grow: 1 }),
        ui.button({ label: t('取消', 'Cancel'), size: 'sm', onClick: () => close(false) }),
        ui.button({
          label: t('移动', 'Move'),
          size: 'sm',
          variant: 'primary',
          onClick: () => {
            const moved = moveTasksToDay(store, ids, draft.day);
            uiState.selected = [];
            commit({ toast: t(`已移动 ${moved} 项到 ${draft.day}`, `Moved ${moved} to ${draft.day}`), kind: 'info' });
            close(true);
          },
        }),
      ]),
    ]),
  });
}

function renderWeekBoard() {
  return renderWeekBoardView({
    ui,
    t,
    store,
    uiState,
    dayKey,
    weekDays,
    formatMonthDay,
    WEEKDAY_SHORT,
    weekdayOf,
    dayNumber,
    dayStats,
    tasksOn,
    updateTask,
    taskById,
    commit,
    openEditor,
    goDay,
    goToday,
    refreshSurfaces,
    boardFooter,
  });
}

function boardFooter() {
  return ui.row({ gap: 0.6, align: 'center', wrap: true, padding: [0.5, 0] }, [
    ui.text(
      t('每天只计划当天的事，杂活放进「杂活」。', 'Plan only today; keep chores in the Inbox project.'),
      { variant: 'caption', color: 'muted', grow: 1 },
    ),
    ui.iconButton({ icon: 'lucide:layers', size: 'sm', tooltip: t('执行池', 'Assignment pool'), onClick: () => openPoolDialog() }),
    ui.iconButton({ icon: 'lucide:shuffle', size: 'sm', tooltip: t('随机分配今日待办', 'Distribute today’s tasks'), onClick: () => void openAutoAssignDialog() }),
    ui.iconButton({ icon: 'lucide:import', size: 'sm', tooltip: t('从 TAPD 导入需求', 'Import TAPD stories'), onClick: () => void openTapdImportDialog() }),
    ui.iconButton({ icon: 'lucide:arrow-left-right', size: 'sm', tooltip: t('导入 / 导出', 'Import / export'), onClick: () => openDataDialog() }),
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
  uiState.selected = [];
  uiState.day = day;
  uiState.followToday = day === dayKey();
  refreshSurfaces();
}

function goToday() {
  uiState.selected = [];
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
    repeat: existing?.repeat ?? '',
    execution: existing?.execution ?? defaultExecution(),
    checklist: (existing?.checklist ?? []).map(item => ({ ...item })),
    estimate: existing?.estimate ?? 0,
    tags: [...(existing?.tags ?? [])],
    blocked: existing?.blocked ?? '',
    checklistText: '',
    checklistRev: 0,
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
        repeat: draft.repeat,
        execution: draft.execution,
        estimate: draft.estimate,
        tags: draft.tags,
        blocked: draft.blocked,
        checklist: draft.checklist.filter(item => item.text.trim()),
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
        repeat: draft.repeat,
        execution: draft.execution,
        estimate: draft.estimate,
        tags: draft.tags,
        blocked: draft.blocked,
        checklist: draft.checklist.filter(item => item.text.trim()),
      });
      if (task) commit({ toast: t(`已添加「${task.title}」`, `Added "${task.title}"`), kind: 'success' });
    }
    close(true);
    return true;
  };

  void ui.showDialog({
    title: existing ? t('编辑待办', 'Edit task') : t('新建待办', 'New task'),
    size: 'md',
    render: ({ close, invalidate }) => ui.column({ gap: 1, height: 560, width: 'fill' }, [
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
          ui.select({
            label: t('重复', 'Repeat'),
            options: repeatOptions(),
            value: draft.repeat,
            width: 150,
            onChange: value => { draft.repeat = value; },
          }),
          ui.numberField({
            label: t('预计分钟', 'Estimate (min)'),
            value: draft.estimate,
            min: 0,
            max: 1440,
            step: 15,
            width: 140,
            onChange: value => { draft.estimate = Number(value) || 0; },
          }),
        ]),
        ui.row({ gap: 1, align: 'end', wrap: true }, [
          ui.tagInput({
            label: t('标签', 'Tags'),
            placeholder: t('回车添加，最多 8 个', 'Enter to add, up to 8'),
            value: draft.tags,
            grow: 1,
            onChange: value => { draft.tags = Array.isArray(value) ? value.map(String) : []; },
          }),
          ui.select({
            label: t('状态', 'State'),
            options: blockedOptions(),
            value: draft.blocked,
            width: 160,
            onChange: value => { draft.blocked = value; },
          }),
        ]),
        existing && (existing.spentSeconds || existing.timerStartedAt)
          ? ui.row({ gap: 0.35, align: 'center' }, [
            ui.icon('lucide:timer', { size: 'xs', color: existing.timerStartedAt ? 'accent' : 'muted' }),
            ui.text(t(`已计时 ${formatMinutes(Math.round(elapsedSeconds(existing) / 60))}`, `Tracked ${formatMinutes(Math.round(elapsedSeconds(existing) / 60))}`), {
              variant: 'caption',
              color: existing.timerStartedAt ? 'accent' : 'muted',
            }),
          ])
          : null,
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
        ui.divider(),
        ui.text(t('检查项', 'Checklist'), { variant: 'caption', color: 'secondary' }),
        ...draft.checklist.map((item, index) => ui.row({ key: `check:${item.id}`, gap: 0.4, align: 'center' }, [
          ui.checkbox({
            value: item.done === true,
            onChange: value => { item.done = value === true; },
          }),
          ui.input({
            value: item.text,
            grow: 1,
            onChange: value => { item.text = value; },
          }),
          ui.iconButton({
            icon: 'lucide:x',
            size: 'sm',
            tooltip: t('删除检查项', 'Remove item'),
            onClick: () => { draft.checklist.splice(index, 1); invalidate(); },
          }),
        ])),
        ui.row({ gap: 0.4, align: 'center' }, [
          ui.input({
            placeholder: t('添加检查项，回车', 'Add a checklist item, press Enter'),
            value: draft.checklistText,
            rev: draft.checklistRev,
            grow: 1,
            onChange: value => { draft.checklistText = value; },
            onSubmit: value => {
              addChecklistItem(draft, value);
              invalidate();
            },
          }),
          ui.button({
            label: t('添加', 'Add'),
            size: 'sm',
            onClick: () => { addChecklistItem(draft, draft.checklistText); invalidate(); },
          }),
        ]),
        ui.switch({
          label: t('允许自动执行', 'Allow autopilot to pick it'),
          description: t('关闭后只有你手动点 ▶ 才会执行；自动执行只处理开启的任务。', 'When off, only your ▶ starts it; autopilot skips it.'),
          value: draft.execution !== 'manual',
          onChange: value => { draft.execution = value === true ? 'auto' : 'manual'; },
        }),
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
        ui.button({
          label: t('存为模板', 'Save as template'),
          size: 'sm',
          variant: 'ghost',
          icon: 'lucide:layout-template',
          onClick: () => void saveDraftAsTemplate(draft),
        }),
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
  void (async () => {
    try {
      await loadDispatchTargets();
    } catch {
      // binding still works, the select just stays empty
    }
    void ui.showDialog({
    title: t('项目', 'Projects'),
    size: 'md',
    render: ({ close, invalidate }) => ui.column({ gap: 1, height: 600, width: 'fill' }, [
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
        ui.row({ gap: 0.5, align: 'end', wrap: true }, [
          ui.select({
            label: t('绑定代码项目', 'Code project'),
            options: [{ value: '', label: t('不绑定', 'Not bound') }, ...projectTargetOptions()],
            value: project.bindingProjectId || '',
            width: 250,
            onChange: value => {
              const target = projectRecord(value);
              setProjectBinding(store, project.id, {
                projectId: value,
                projectName: target?.name ?? '',
                workspacePath: '',
              });
              commit();
              invalidate();
            },
          }),
          project.bindingProjectId
            ? ui.select({
              label: t('工作区', 'Workspace'),
              options: workspaceOptions(project.bindingProjectId),
              value: project.bindingWorkspacePath || '',
              width: 180,
              onChange: value => {
                setProjectBinding(store, project.id, {
                  projectId: project.bindingProjectId,
                  projectName: project.bindingProjectName,
                  workspacePath: value,
                });
                commit();
              },
            })
            : null,
          project.bindingProjectId
            ? ui.button({
              label: t('切换过去', 'Switch to it'),
              size: 'sm',
              icon: 'lucide:external-link',
              onClick: () => void switchToBoundProject(project.id),
            })
            : null,
        ]),
      ])))),
      ui.row({ gap: 0.5, align: 'center' }, [
        ui.text(t('「杂活」是默认项目，杂事随手丢进去；绑定代码项目后可直接切换过去。', 'The Inbox project catches chores; bind a code project to switch to it.'), {
          variant: 'caption',
          color: 'muted',
          grow: 1,
        }),
        ui.button({ label: t('完成', 'Done'), size: 'sm', variant: 'primary', onClick: () => close(true) }),
      ]),
    ]),
  });
  })();
}

async function switchToBoundProject(todoProjectId) {
  const project = store.projects.find(entry => entry.id === todoProjectId);
  if (!project?.bindingProjectId) {
    ui.toast(t('这个项目还没有绑定代码项目', 'No code project is bound to it'), { kind: 'warning' });
    return;
  }
  try {
    await projects.select(project.bindingProjectId);
    if (!await waitForProject(project.bindingProjectId)) throw new Error(t('切换超时', 'Switch timed out'));
    ui.toast(
      t(`已切换到「${project.bindingProjectName || project.bindingProjectId}」${project.bindingWorkspacePath ? ` · ${baseName(project.bindingWorkspacePath)}` : ''}`,
        `Switched to ${project.bindingProjectName || project.bindingProjectId}`),
      { kind: 'success' },
    );
  } catch (error) {
    ui.toast(t(`切换失败：${error?.message ?? error}`, `Switch failed: ${error?.message ?? error}`), { kind: 'error' });
  }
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
    autopilot: store.settings.autopilot.mode,
    autopilotLimit: store.settings.autopilot.limit,
    autopilotStrategy: store.settings.autopilot.strategy,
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
      ui.text(t('自动执行（Bot / 执行池）', 'Automation (bots & pool)'), { variant: 'caption', color: 'secondary' }),
      ui.select({
        label: t('自动执行今天的待办', 'Run today’s tasks automatically'),
        options: [
          { value: 'off', label: t('关闭', 'Off') },
          { value: 'auto', label: t('开启：每次打开/每 15 分钟', 'On: on open and every 15 min') },
        ],
        value: draft.autopilotMode,
        onChange: value => { draft.autopilotMode = value; },
      }),
      ui.row({ gap: 0.75, align: 'end', wrap: true }, [
        ui.select({
          label: t('并发上限', 'Concurrency'),
          options: [1, 2, 3, 4, 5].map(count => ({ value: String(count), label: String(count) })),
          value: draft.autopilotLimit,
          width: 120,
          onChange: value => { draft.autopilotLimit = value; },
        }),
        ui.numberField({
          label: t('每 Agent 并发', 'Per agent'),
          value: Number(draft.maxPerAgent) || 1,
          min: 1,
          max: 10,
          step: 1,
          width: 120,
          onChange: value => { draft.maxPerAgent = String(Number(value) || 1); },
        }),
        ui.numberField({
          label: t('每项目并发', 'Per project'),
          value: Number(draft.maxPerProject) || 1,
          min: 1,
          max: 10,
          step: 1,
          width: 120,
          onChange: value => { draft.maxPerProject = String(Number(value) || 1); },
        }),
        ui.select({
          label: t('分配策略', 'Strategy'),
          options: [
            { value: 'random', label: t('随机', 'Random') },
            { value: 'leastBusy', label: t('最闲', 'Least busy') },
            { value: 'roundRobin', label: t('轮流', 'Round robin') },
          ],
          value: draft.autopilotStrategy,
          width: 150,
          onChange: value => { draft.autopilotStrategy = value; },
        }),
        ui.numberField({
          label: t('每日容量（分钟）', 'Daily capacity (minutes)'),
          value: Number(draft.capacityMinutes) || 0,
          min: 0,
          max: 1440,
          step: 30,
          width: 150,
          onChange: value => { draft.capacityMinutes = String(Number(value) || 0); },
        }),
        ui.switch({
          label: t('自动执行遵守容量', 'Autopilot respects capacity'),
          value: draft.capacityGuard,
          onChange: value => { draft.capacityGuard = value === true; },
        }),
        ui.select({
          label: t('新任务默认', 'New tasks default to'),
          options: [
            { value: 'auto', label: t('允许自动执行', 'Autopilot allowed') },
            { value: 'manual', label: t('仅手动', 'Manual only') },
          ],
          value: draft.defaultExecution,
          width: 150,
          onChange: value => { draft.defaultExecution = value; },
        }),
        ui.select({
          label: t('协调 Bot', 'Coordinator bot'),
          options: [{ value: '', label: t('不指定', 'None') }, ...botCache.list.map(bot => ({ value: bot.id, label: bot.name }))],
          value: draft.coordinatorBot,
          width: 170,
          onChange: value => { draft.coordinatorBot = value; },
        }),
        ui.button({
          label: t('执行池…', 'Pool…'),
          size: 'sm',
          variant: 'ghost',
          icon: 'lucide:layers',
          onClick: () => openPoolDialog(),
        }),
      ]),
      ui.divider(),
      ui.row({ gap: 0.5, align: 'center' }, [
        ui.icon('lucide:shuffle', { size: 'sm', color: 'accent' }),
        ui.text(t('随机分配 / 自动执行', 'Random assignment / autopilot'), { variant: 'caption', color: 'secondary', grow: 1 }),
        ui.button({
          label: t('执行池…', 'Pool…'),
          size: 'sm',
          variant: 'ghost',
          icon: 'lucide:layers',
          onClick: () => { close(false); void openPoolDialog(); },
        }),
      ]),
      ui.row({ gap: 0.75, align: 'end', wrap: true }, [
        ui.select({
          label: t('自动执行今天的待办', 'Autopilot for today'),
          options: [
            { value: 'off', label: t('关闭', 'Off') },
            { value: 'auto', label: t('开启（每 15 分钟补位）', 'On (top up every 15 min)') },
          ],
          value: draft.autopilot,
          width: 210,
          onChange: value => { draft.autopilot = value; },
        }),
        ui.select({
          label: t('并发上限', 'Concurrency'),
          options: [1, 2, 3, 4, 5].map(limit => ({ value: String(limit), label: String(limit) })),
          value: String(draft.autopilotLimit),
          width: 100,
          onChange: value => { draft.autopilotLimit = Number(value) || 1; },
        }),
        ui.select({
          label: t('默认策略', 'Strategy'),
          options: [
            { value: 'random', label: t('随机', 'Random') },
            { value: 'leastBusy', label: t('最闲', 'Least busy') },
            { value: 'roundRobin', label: t('轮流', 'Round robin') },
          ],
          value: draft.autopilotStrategy,
          width: 120,
          onChange: value => { draft.autopilotStrategy = value; },
        }),
      ]),
      ui.divider(),
      ui.divider(),
      ui.text(t('每日提醒', 'Daily reminder'), { variant: 'caption', color: 'secondary' }),
      ui.row({ gap: 0.75, align: 'end', wrap: true }, [
        ui.switch({
          label: t('到点提醒今日概览', 'Remind me of today'),
          value: draft.reminderEnabled,
          onChange: value => { draft.reminderEnabled = value === true; },
        }),
        ui.input({
          label: t('时间（HH:MM）', 'Time (HH:MM)'),
          placeholder: '09:00',
          value: draft.reminderTime,
          width: 120,
          onChange: value => { draft.reminderTime = value; },
        }),
      ]),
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
            store.settings.autopilot.mode = draft.autopilotMode;
            store.settings.autopilot.limit = Number(draft.autopilotLimit) || 2;
            store.settings.autopilot.strategy = draft.autopilotStrategy;
            store.settings.autopilot.maxPerAgent = Number(draft.maxPerAgent) || 1;
            store.settings.autopilot.maxPerProject = Number(draft.maxPerProject) || 1;
            store.settings.capacityMinutes = Number(draft.capacityMinutes) || 0;
            store.settings.capacityGuard = draft.capacityGuard !== false;
            store.settings.reminders.enabled = draft.reminderEnabled !== false;
            store.settings.reminders.time = /^([01]\d|2[0-3]):[0-5]\d$/.test(String(draft.reminderTime ?? ''))
              ? draft.reminderTime
              : store.settings.reminders.time;
            void config.set(KEY.capacityGuard, draft.capacityGuard !== false);
            void checkDailyReminder();
            coordinatorBot = draft.coordinatorBot;
            setDefaultProject(store, draft.defaultProjectId);
            uiState.composer.projectId = draft.defaultProjectId;
            store.settings.autopilot.mode = draft.autopilot;
            store.settings.autopilot.limit = draft.autopilotLimit;
            store.settings.autopilot.strategy = draft.autopilotStrategy;
            void config.set(KEY.showCompleted, draft.showCompleted);
            void config.set(KEY.rollover, draft.rollover);
            void config.set(KEY.autopilot, draft.autopilotMode);
            void config.set(KEY.autopilotLimit, Number(draft.autopilotLimit) || 2);
            void config.set(KEY.autopilotStrategy, draft.autopilotStrategy);
            void config.set(KEY.coordinatorBot, draft.coordinatorBot);
            void config.set(KEY.defaultExecution, draft.defaultExecution);
            startAutopilotTimer();
            void config.set(KEY.autopilot, draft.autopilot);
            void config.set(KEY.autopilotLimit, draft.autopilotLimit);
            void config.set(KEY.autopilotStrategy, draft.autopilotStrategy);
            startAutopilotTimer();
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
  const task = createFromText(String(value), { projectId: defaultProjectId(), day: effectiveDay() });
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

function findDispatchProject(value) {
  const needle = String(value ?? '').trim().toLowerCase();
  if (!needle) return null;
  return dispatchCache.projects.find(project => project.id.toLowerCase() === needle)
    ?? dispatchCache.projects.find(project => project.name.toLowerCase() === needle)
    ?? dispatchCache.projects.find(project => project.name.toLowerCase().includes(needle))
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
        repeat: args.repeat,
        execution: args.execution,
        checklist: Array.isArray(args.checklist)
          ? args.checklist.map(text => ({ text: String(text), done: false }))
          : undefined,
        estimate: args.estimate !== undefined ? parseEstimate(args.estimate) : undefined,
        tags: Array.isArray(args.tags) ? args.tags : undefined,
        blocked: args.blocked,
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
      if (args.repeat !== undefined) patch.repeat = String(args.repeat);
      if (args.execution !== undefined) patch.execution = args.execution === 'manual' ? 'manual' : 'auto';
      if (Array.isArray(args.checklist)) {
        patch.checklist = args.checklist.map(text => ({ text: String(text), done: false }));
      }
      if (args.estimate !== undefined) patch.estimate = parseEstimate(args.estimate);
      if (args.tags !== undefined) patch.tags = Array.isArray(args.tags) ? args.tags : String(args.tags);
      if (args.blocked !== undefined) patch.blocked = String(args.blocked);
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

  disposables.push(mcp.registerTool(`${PLUGIN_ID}.tools.dispatch`, {
    async execute(args = {}) {
      const ids = Array.isArray(args.ids) ? args.ids.map(String) : args.id ? [String(args.id)] : [];
      if (!ids.length) return toolError('Pass `id` or `ids`.');
      try {
        await loadDispatchTargets();
      } catch (error) {
        return toolError(`Could not list projects/agents: ${error?.message ?? error}`);
      }
      const overrides = {};
      if (args.agent) {
        const needle = String(args.agent).toLowerCase();
        const agent = dispatchCache.agents.find(item => item.id.toLowerCase() === needle || item.name.toLowerCase() === needle);
        if (!agent) return toolError(`No agent matches "${args.agent}".`);
        overrides.agentId = agent.id;
        overrides.agentName = agent.name;
      }
      if (args.project) {
        const project = findDispatchProject(args.project);
        if (!project) return toolError(`No project matches "${args.project}".`);
        overrides.projectId = project.id;
        overrides.projectName = project.name;
        overrides.deviceKey = project.deviceKey;
      }
      if (args.model) overrides.model = String(args.model);
      if (args.prompt) overrides.prompt = String(args.prompt);
      const results = [];
      for (const id of ids) {
        const result = await startTask(id, {
          trigger: args.trigger === 'manual' ? 'manual' : 'bot',
          silent: true,
          config: overrides,
        });
        results.push({ id, ...result });
      }
      return toolText({ results });
    },
  }));

  disposables.push(mcp.registerTool(`${PLUGIN_ID}.tools.report`, {
    async execute(args = {}) {
      const task = taskById(store, String(args.id ?? ''));
      if (!task) return toolError(`No task with id "${args.id}".`);
      if (!task.dispatch || task.dispatch.state === 'none') return toolError('This task has no run to report on.');
      const parts = [];
      if (args.summary) parts.push(String(args.summary));
      if (Array.isArray(args.files) && args.files.length) {
        parts.push('', '**改动文件**', ...args.files.map(file => `- ${file}`));
      }
      if (args.tests) parts.push('', '**验证**', String(args.tests));
      if (args.risks) parts.push('', '**遗留风险**', String(args.risks));
      if (!parts.length) return toolError('Pass `summary` (and optionally files, tests, risks).');
      const dispatch = submitReport(store, task.id, parts.join('\n'), args.failed === true ? 'failed' : '');
      commit();
      return toolText({ ok: true, id: task.id, state: dispatch.state });
    },
  }));

  disposables.push(mcp.registerTool(`${PLUGIN_ID}.tools.digest`, {
    async execute(args = {}) {
      const day = isValidDay(args.day) ? args.day : dayKey();
      const digest = dailyDigest(store, day);
      return toolText({
        day,
        text: digestMarkdown(digest),
        open: digest.stats.open,
        done: digest.stats.done,
        review: digest.review.length,
        overdue: digest.overdue.length,
        blocked: digest.blocked.length,
        queued: digest.queued.length,
        plannedMinutes: digest.capacity.planned,
        capacityMinutes: digest.capacity.capacity,
        spentMinutes: digest.capacity.spent,
      });
    },
  }));

  disposables.push(mcp.registerTool(`${PLUGIN_ID}.tools.autopilot`, {
    async execute(args = {}) {
      const result = await runAutopilot({
        limit: args.count,
        strategy: args.strategy,
        dryRun: args.dryRun === true,
        source: 'bot',
        silent: true,
      });
      if (result.error) return toolError(`Autopilot: ${result.error}`);
      result.note = 'Agent targets start now; bot targets wait for todo_claim. Use todo_dispatch({ id }) to launch an assigned task.';
      if (args.bot) result.bot = String(args.bot);
      return toolText(result);
    },
  }));

  disposables.push(mcp.registerTool(`${PLUGIN_ID}.tools.claim`, {
    async execute(args = {}) {
      const count = Math.max(1, Math.min(10, Number(args.count) || 1));
      const needle = String(args.bot ?? '').trim().toLowerCase();
      if (!needle) return toolError('Pass `bot` (a bot id or name).');
      try {
        await loadBots();
      } catch {
        // claiming still works when the bot is configured in the pool
      }
      let target = store.settings.pool.find(entry => entry.kind === 'bot'
        && ((entry.botId || '').toLowerCase() === needle || (entry.botName || '').toLowerCase() === needle));
      if (!target) {
        const bot = botCache.list.find(entry => entry.id.toLowerCase() === needle || entry.name.toLowerCase() === needle);
        if (!bot) return toolError(`No bot matches "${args.bot}". Add it to the assignment pool first.`);
        target = {
          id: `claim:${bot.id}`,
          kind: 'bot',
          name: `Bot · ${bot.name}`,
          botId: bot.id,
          botName: bot.name,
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
        };
      }
      let tasks = store.tasks.filter(task => !task.done
        && task.dispatch?.state === 'queued'
        && task.dispatch?.botId === target.botId);
      if (tasks.length < count && args.takeUnassigned !== false) {
        const extra = autopilotCandidates(store, dayKey())
          .filter(task => !task.dispatch?.assignment)
          .slice(0, count - tasks.length);
        for (const task of extra) assignTask(store, task.id, target, 'claim');
        if (extra.length) commit();
        tasks = store.tasks.filter(task => !task.done
          && task.dispatch?.state === 'queued'
          && task.dispatch?.botId === target.botId);
      }
      return toolText({
        bot: target.botName || target.botId,
        count: Math.min(tasks.length, count),
        tasks: tasks.slice(0, count).map(task => ({
          id: task.id,
          title: task.title,
          day: task.day,
          due: task.due || null,
          project: task.dispatch?.projectName || '',
          brief: buildBrief(task),
        })),
        hint: 'Run one with todo_dispatch({ id }) and submit the report with todo_report({ id, summary }).',
      });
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

// ---------------------------------------------------------------- automated runs

const dispatchCache = { projects: [], agents: [], loadedAt: 0 };
const dispatchDefaults = { agentId: '', projectId: '' };
const botCache = { list: [], loadedAt: 0 };
let autopilotTimer = null;
let autopilotStart = null;
let coordinatorBot = '';
let timerTicker = null;
let reminderTimer = null;
function readDispatchDefaults() {
  const agentId = config.get(KEY.dispatchAgent);
  if (typeof agentId === 'string' && agentId) dispatchDefaults.agentId = agentId;
  const projectId = config.get(KEY.dispatchProject);
  if (typeof projectId === 'string' && projectId) dispatchDefaults.projectId = projectId;
  const bot = config.get(KEY.coordinatorBot);
  coordinatorBot = typeof bot === 'string' ? bot : '';
}

async function loadDispatchTargets(force = false) {
  if (!force && dispatchCache.loadedAt && Date.now() - dispatchCache.loadedAt < 60_000) return dispatchCache;
  const [allProjects, allAgents] = await Promise.all([projects.all(), agents.list()]);
  dispatchCache.projects = (Array.isArray(allProjects) ? allProjects : []).map(item => ({
    id: String(item.id),
    name: String(item.name ?? item.path ?? item.id),
    path: String(item.path ?? ''),
    deviceKey: String(item.deviceKey ?? 'local'),
    locationKind: String(item.locationKind ?? 'local'),
    sshHost: item.sshHost ?? '',
    remoteHost: item.remoteHost ?? '',
    workspaces: Array.isArray(item.workspaces) ? item.workspaces.map(path => String(path)) : [],
  }));
  dispatchCache.agents = (Array.isArray(allAgents) ? allAgents : [])
    .filter(agent => agent && agent.id)
    .map(agent => ({ id: String(agent.id), name: String(agent.name ?? agent.id), installed: agent.installed !== false }));
  dispatchCache.loadedAt = Date.now();
  return dispatchCache;
}

function locationLabel(project) {
  if (project.locationKind === 'remote') return t(`云主机 ${project.remoteHost || ''}`.trim(), `Cloud ${project.remoteHost || ''}`.trim());
  if (project.locationKind === 'ssh') return `SSH ${project.sshHost || ''}`.trim();
  return t('本机', 'Local');
}

function projectTargetOptions() {
  return dispatchCache.projects.map(project => ({
    value: project.id,
    label: `${locationLabel(project)} · ${project.name}`,
  }));
}

function agentOptions() {
  const installed = dispatchCache.agents.filter(agent => agent.installed);
  if (installed.length) return installed.map(agent => ({ value: agent.id, label: agent.name }));
  return dispatchCache.agents.map(agent => ({ value: agent.id, label: agent.name }));
}

function projectRecord(projectId) {
  return dispatchCache.projects.find(project => project.id === projectId) ?? null;
}

function resolveDispatchConfig(task) {
  const dispatch = task.dispatch ?? {};
  const fallbackAgent = dispatchCache.agents.find(agent => agent.installed) ?? dispatchCache.agents[0] ?? null;
  const todoProject = store.projects.find(entry => entry.id === task.projectId);
  const bound = todoProject?.bindingProjectId ? projectRecord(todoProject.bindingProjectId) : null;
  const project = projectRecord(dispatch.projectId) ?? bound ?? projectRecord(dispatchDefaults.projectId)
    ?? (projects.current ? projectRecord(projects.current.id) : null)
    ?? dispatchCache.projects[0]
    ?? null;
  const agentId = dispatch.agentId || dispatchDefaults.agentId || fallbackAgent?.id || '';
  return {
    agentId,
    agentName: dispatch.agentName || dispatchCache.agents.find(agent => agent.id === agentId)?.name || '',
    projectId: project?.id ?? '',
    projectName: project?.name ?? '',
    deviceKey: project?.deviceKey ?? '',
    model: dispatch.model || '',
    prompt: dispatch.prompt || '',
    workspacePath: dispatch.workspacePath || (bound ? todoProject.bindingWorkspacePath : '') || '',
  };
}

function agentNameOf(agentId) {
  return dispatchCache.agents.find(agent => agent.id === agentId)?.name ?? agentId;
}

function buildBrief(task) {
  const dispatch = task.dispatch ?? {};
  const project = projectName(task.projectId);
  const lines = [
    `# 待办任务：${task.title}`,
    '',
    `- 任务 ID：${task.id}（提交报告时使用）`,
    `- 待办项目：${project}`,
    `- 计划日期：${task.day}`,
    `- 截止日期：${task.due || t('未设置', 'none')}`,
    `- 优先级：${PRIORITIES[task.priority]?.label ?? '普通'}`,
  ];
  if (task.notes) lines.push('', '## 任务描述', task.notes);
  if (dispatch.feedback) lines.push('', '## 上一轮被打回的原因（本次必须解决）', dispatch.feedback);
  if (dispatch.prompt) lines.push('', '## 额外要求', dispatch.prompt);
  lines.push(
    '',
    '## 执行要求',
    '1. 开始前用 2-4 行复述你的理解与计划；需求不明确时先列出待确认项，不要猜着大改。',
    `2. 完成后调用 MCP 工具 \`todo_report\`，参数 id 填上面的任务 ID（${task.id}），提交：做了什么、改了哪些文件、如何验证、遗留风险。`,
    '3. 只改与本任务相关的代码，不要顺手重构无关文件。',
    '4. 报告是给人复核用的：写清楚结论和可验证的证据（命令、日志、链接）。',
  );
  return lines.join('\n');
}

function findTaskBySession(itemId) {
  if (!itemId) return null;
  return store.tasks.find(task => task.dispatch?.sessionId === itemId) ?? null;
}

async function waitForProject(projectId, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (projects.current?.id === projectId) return true;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  return projects.current?.id === projectId;
}

async function startTask(taskId, options = {}) {
  const task = taskById(store, taskId);
  if (!task) return { ok: false, error: 'not found' };
  if (isRunning(task)) return { ok: false, error: 'already running' };
  const config = { ...resolveDispatchConfig(task), ...(options.config ?? {}) };
  if (!config.agentId || (!config.projectId && !projects.current)) {
    if (!options.silent) await openDispatchDialog(taskId);
    return { ok: false, error: 'not configured' };
  }
  return runTask(taskId, { trigger: options.trigger ?? 'manual', silent: options.silent, config: options.config });
}

async function runTask(taskId, options = {}) {
  const task = taskById(store, taskId);
  if (!task) return { ok: false, error: 'not found' };
  if (isRunning(task)) return { ok: false, error: 'already running' };
  const config = { ...resolveDispatchConfig(task), ...(options.config ?? {}) };
  if (!config.agentId) return { ok: false, error: 'no agent' };

  try {
    if (config.projectId && projects.current?.id !== config.projectId) {
      await projects.select(config.projectId);
      if (!await waitForProject(config.projectId)) {
        throw new Error(t('无法切换到目标项目，请先在 Octopus 里打开它', 'Could not switch to the target project'));
      }
    }
  } catch (error) {
    const message = error?.message ?? String(error);
    finishRun(store, task.id, { error: message });
    if (!options.silent) ui.toast(t(`执行失败：${message}`, `Run failed: ${message}`), { kind: 'error' });
    commit();
    return { ok: false, error: message };
  }

  const project = projectRecord(config.projectId);
  // Build the brief before startRun() consumes the rejection feedback into history.
  const brief = buildBrief(task);
  startRun(store, task.id, {
    trigger: options.trigger ?? 'manual',
    agentId: config.agentId,
    agentName: agentNameOf(config.agentId),
    projectId: config.projectId,
    projectName: project?.name ?? config.projectName,
    deviceKey: project?.deviceKey ?? '',
    model: config.model,
    prompt: config.prompt,
    workspacePath: config.workspacePath,
  });
  commit();
  if (!options.silent) ui.toast(t(`已派发给 ${agentNameOf(config.agentId)}`, `Sent to ${agentNameOf(config.agentId)}`), { kind: 'info' });

  try {
    const itemId = await agents.launch(config.agentId, {
      workingDirectory: config.workspacePath || project?.path || undefined,
      model: config.model || undefined,
      prompt: brief,
    });
    attachRunSession(store, task.id, itemId);
    saveSoon(0);
    refreshSurfaces();
    return { ok: true, itemId, taskId: task.id };
  } catch (error) {
    const message = error?.message ?? String(error);
    finishRun(store, task.id, { error: message });
    commit();
    if (!options.silent) ui.toast(t(`启动失败：${message}`, `Launch failed: ${message}`), { kind: 'error' });
    return { ok: false, error: message };
  }
}

function handleTurnFinished(payload) {
  const task = findTaskBySession(payload?.itemId);
  if (!task || task.dispatch?.state !== 'running') return;
  finishRun(store, task.id, {
    error: payload?.error,
    stopReason: payload?.cancelled ? 'cancelled' : payload?.stopReason,
    durationSeconds: payload?.durationSeconds,
    totalTokens: payload?.totalTokens,
  });
  const failed = task.dispatch.state === 'failed';
  saveSoon();
  refreshSurfaces();
  scheduleAutopilotTopUp();
  ui.toast(
    failed
      ? t(`「${task.title}」执行失败`, `"${task.title}" failed`)
      : t(`「${task.title}」执行完成，等待复核`, `"${task.title}" finished — review it`),
    {
      kind: failed ? 'error' : 'success',
      actions: [{
        label: failed ? t('查看', 'Details') : t('复核', 'Review'),
        onClick: () => openReportDialog(task.id),
      }],
    },
  );
}

function handleSessionEnded(payload) {
  const task = findTaskBySession(payload?.itemId);
  if (!task || task.dispatch?.state !== 'running') return;
  finishRun(store, task.id, {
    error: t('Agent 会话已结束', 'The agent session ended'),
    stopReason: 'session-ended',
  });
  saveSoon();
  refreshSurfaces();
}

function acceptTask(taskId, options = {}) {
  const task = taskById(store, taskId);
  if (!task) return;
  acceptRun(store, taskId, { complete: options.complete === true, note: options.note });
  commit({ toast: t(`「${task.title}」已通过复核`, `"${task.title}" accepted`), kind: 'success' });
  scheduleAutopilotTopUp();
}

async function openRejectDialog(taskId) {
  const task = taskById(store, taskId);
  if (!task) return;
  const feedback = await ui.prompt({
    title: t('打回重做', 'Send back'),
    description: t('写清楚哪里不对、需要怎么改；下一轮会带着这段反馈重新执行。', 'What is wrong, and what should change? The next run starts with this note.'),
    placeholder: t('例如：导出字段顺序错了，应该按模板顺序', 'e.g. the exported columns are in the wrong order'),
    confirmLabel: t('打回并重做', 'Send back and rerun'),
  });
  if (feedback === null || feedback === undefined) return;
  rejectRun(store, taskId, String(feedback));
  commit();
  await startTask(taskId, { trigger: 'manual' });
}

function cancelTask(taskId) {
  const task = taskById(store, taskId);
  if (!task) return;
  const itemId = task.dispatch?.sessionId;
  if (itemId) {
    void sessions.cancel(itemId).catch(error => ctx?.log?.warn?.(`cancel failed: ${error?.message ?? error}`));
  }
  finishRun(store, taskId, { error: t('已取消', 'Cancelled'), stopReason: 'cancelled' });
  commit({ toast: t('已取消执行', 'Run cancelled'), kind: 'info' });
}

function openReportDialog(taskId) {
  const task = taskById(store, taskId);
  if (!task) return;
  const dispatch = task.dispatch ?? {};
  const label = runLabel(task);
  const meta = [
    dispatch.agentName || dispatch.agentId,
    dispatch.projectName,
    dispatch.state === 'review' ? t('待复核', 'review') : label?.text,
    dispatch.durationSeconds ? `${Math.round(dispatch.durationSeconds)}s` : '',
    dispatch.totalTokens ? `${dispatch.totalTokens} tokens` : '',
    dispatch.attempts ? t(`第 ${dispatch.attempts} 次`, `attempt ${dispatch.attempts}`) : '',
  ].filter(Boolean).join(' · ');
  void ui.showDialog({
    title: t(`执行报告 · ${task.title}`, `Run report · ${task.title}`),
    size: 'md',
    render: ({ close }) => ui.column({ gap: 0.9, height: 520, width: 'fill' }, [
      ui.text(meta, { variant: 'caption', color: 'secondary', truncate: true }),
      dispatch.feedback ? ui.alert({ kind: 'warning', title: t('上一轮打回原因', 'Last rejection'), description: dispatch.feedback }) : null,
      dispatch.error ? ui.alert({ kind: 'danger', title: t('错误', 'Error'), description: dispatch.error }) : null,
      ui.scroll({ direction: 'vertical', grow: 1 }, dispatch.report
        ? ui.markdown(dispatch.report)
        : ui.column({ gap: 0.5 }, [
          ui.text(t('这一轮没有提交报告。', 'No report was submitted for this run.'), { variant: 'caption', color: 'muted' }),
          ui.text(t('可以打开 Agent 会话看看它做了什么，或者直接打回重做。', 'Open the agent session to see what happened, or send it back.'), { variant: 'caption', color: 'muted' }),
        ])),
      ui.row({ gap: 0.5, align: 'center', wrap: true }, [
        task.dispatch?.sessionId
          ? ui.button({
            label: t('打开会话', 'Open session'),
            size: 'sm',
            variant: 'ghost',
            icon: 'lucide:external-link',
            onClick: () => { void workspace.activate(task.dispatch.sessionId).catch(() => {}); },
          })
          : null,
        ui.row({ grow: 1 }),
        dispatch.state === 'review'
          ? ui.button({ label: t('打回', 'Send back'), size: 'sm', icon: 'lucide:rotate-ccw', onClick: () => { close(false); void openRejectDialog(task.id); } })
          : null,
        dispatch.state === 'review'
          ? ui.button({ label: t('通过', 'Accept'), size: 'sm', variant: 'primary', onClick: () => { acceptTask(task.id); close(true); } })
          : ui.button({ label: t('关闭', 'Close'), size: 'sm', onClick: () => close(undefined) }),
      ]),
    ]),
  });
}

async function openDispatchDialog(taskId, options = {}) {
  const task = taskById(store, taskId);
  if (!task) return;
  try {
    await loadDispatchTargets(true);
  } catch (error) {
    ui.toast(t(`读取项目/Agent 失败：${error?.message ?? error}`, `Could not list projects/agents: ${error?.message ?? error}`), { kind: 'error' });
    return;
  }
  if (!dispatchCache.projects.length) {
    ui.toast(t('还没有打开过任何项目', 'No projects yet'), { kind: 'warning' });
    return;
  }
  if (!dispatchCache.agents.length) {
    ui.toast(t('没有可用的 Agent', 'No agents available'), { kind: 'warning' });
    return;
  }

  const current = resolveDispatchConfig(task);
  const draft = {
    agentId: current.agentId || agentOptions()[0]?.value || '',
    projectId: current.projectId || projectTargetOptions()[0]?.value || '',
    model: current.model,
    prompt: current.prompt,
    rev: 0,
  };

  void ui.showDialog({
    title: t('派发执行', 'Run with an agent'),
    size: 'md',
    render: ({ close }) => ui.column({ gap: 1, height: 430, width: 'fill' }, [
      ui.text(task.title, { variant: 'heading', truncate: true }),
      ui.text(
        t('Agent 会在选定的项目里执行这条待办，完成后用 todo_report 提交报告，你在待办里复核。',
          'The agent works in the chosen project, then submits a report through todo_report; you review it here.'),
        { variant: 'caption', color: 'muted' },
      ),
      ui.scroll({ direction: 'vertical', grow: 1 }, ui.column({ gap: 1 }, [
        ui.select({
          label: t('执行 Agent', 'Agent'),
          options: agentOptions(),
          value: draft.agentId,
          onChange: value => { draft.agentId = value; },
        }),
        ui.select({
          label: t('执行项目（本机 / 云主机 / SSH）', 'Project (local / cloud / SSH)'),
          options: projectTargetOptions(),
          value: draft.projectId,
          onChange: value => { draft.projectId = value; },
        }),
        ui.input({
          label: t('模型（可选）', 'Model (optional)'),
          placeholder: t('留空使用 Agent 默认模型', 'Leave empty for the agent default'),
          value: draft.model,
          onChange: value => { draft.model = value; },
        }),
        ui.textarea({
          label: t('额外要求（可选）', 'Extra instructions (optional)'),
          placeholder: t('例如：先跑测试；不要改数据库迁移；报告里附上接口示例。', 'e.g. run the tests first; do not touch migrations; include an API example'),
          value: draft.prompt,
          rows: 3,
          onChange: value => { draft.prompt = value; },
        }),
        ui.text(
          t('触发方式：手动；Bot 或其它 Agent 也可以调用 todo_dispatch 工具触发同一条待办。',
            'Trigger: manual — bots and agents can trigger the same task with the todo_dispatch tool.'),
          { variant: 'caption', color: 'muted' },
        ),
      ])),
      ui.row({ gap: 0.5, align: 'center' }, [
        ui.text(t('执行记录会保留在任务上', 'Run history stays on the task'), { variant: 'caption', color: 'muted', grow: 1 }),
        ui.button({ label: t('取消', 'Cancel'), size: 'sm', onClick: () => close(false) }),
        ui.button({
          label: options.configureOnly ? t('保存', 'Save') : t('保存并执行', 'Save and run'),
          size: 'sm',
          variant: 'primary',
          icon: 'lucide:play',
          onClick: () => {
            updateDispatch(store, task.id, {
              agentId: draft.agentId,
              agentName: agentNameOf(draft.agentId),
              projectId: draft.projectId,
              projectName: projectRecord(draft.projectId)?.name ?? '',
              deviceKey: projectRecord(draft.projectId)?.deviceKey ?? '',
              model: draft.model.trim(),
              prompt: draft.prompt.trim(),
            });
            dispatchDefaults.agentId = draft.agentId;
            dispatchDefaults.projectId = draft.projectId;
            void config.set(KEY.dispatchAgent, draft.agentId);
            void config.set(KEY.dispatchProject, draft.projectId);
            commit();
            close(true);
            if (!options.configureOnly) void runTask(task.id, { trigger: 'manual' });
          },
        }),
      ]),
    ]),
  });
}

// ---------------------------------------------------------------- import / export

function exportScopeTasks(scope) {
  const today = dayKey();
  const start = weekDays(today)[0];
  const end = weekDays(today)[6];
  return store.tasks
    .filter(task => scope === 'all'
      || (scope === 'today' ? task.day === today : task.day >= start && task.day <= end))
    .sort((left, right) => (left.day < right.day ? -1 : left.day > right.day ? 1 : left.order - right.order));
}

function exportRows(scope) {
  return exportScopeTasks(scope).map(task => taskToRow(task, projectName(task.projectId)));
}

function serializeExport(format, rows) {
  if (format === 'md') return { text: toMarkdown(rows, t('待办清单', 'Todo list')) };
  if (format === 'json') return { text: toJson(rows) };
  if (format === 'xlsx') return { bytes: toXlsx(rows) };
  return { text: toCsv(rows) };
}

async function exportToFile(draft, invalidate) {
  const format = FORMATS.find(item => item.id === draft.format) ?? FORMATS[0];
  const rows = exportRows(draft.scope);
  if (!rows.length) {
    ui.toast(t('这个范围里没有待办', 'Nothing to export in this range'), { kind: 'info' });
    return;
  }
  const name = `todo-${draft.scope === 'today' ? dayKey() : draft.scope}-${dayKey()}.${format.extension}`;
  const target = await ui.pickSaveLocation({
    title: t('导出待办', 'Export todos'),
    defaultName: name,
    filters: [{ name: format.label, extensions: [format.extension] }],
  });
  if (!target) return;
  const payload = serializeExport(format.id, rows);
  try {
    if (payload.bytes) await fs.writeBytes(target, payload.bytes, { create: true, overwrite: true });
    else await fs.writeText(target, payload.text, { create: true, overwrite: true });
    ui.toast(t(`已导出 ${rows.length} 项到 ${target}`, `Exported ${rows.length} task(s) to ${target}`), { kind: 'success' });
    invalidate();
  } catch (error) {
    ui.toast(t(`导出失败：${error?.message ?? error}`, `Export failed: ${error?.message ?? error}`), { kind: 'error' });
  }
}

function detectFormat(name) {
  const lower = String(name ?? '').toLowerCase();
  if (lower.endsWith('.xlsx')) return 'xlsx';
  if (lower.endsWith('.md') || lower.endsWith('.markdown')) return 'md';
  if (lower.endsWith('.json')) return 'json';
  return 'csv';
}

async function readImportFile(file) {
  const format = detectFormat(file);
  if (format === 'xlsx') return { format, rows: readXlsx(await fs.readBytes(file)) };
  const text = await fs.readText(file);
  if (format === 'md') return { format, rows: parseMarkdown(text) };
  if (format === 'json') return { format, rows: parseJsonRows(text) };
  return { format, rows: parseCsv(text) };
}

function openDataDialog() {
  const draft = { format: 'csv', scope: 'today', autoCreate: true, preview: null, message: '', busy: false };

  const loadPreview = async invalidate => {
    draft.busy = true;
    draft.message = t('选择文件…', 'Pick a file…');
    invalidate();
    try {
      const file = await ui.pickFile({
        title: t('导入待办', 'Import todos'),
        filters: [{ name: 'CSV / Markdown / Excel / JSON', extensions: ['csv', 'md', 'markdown', 'xlsx', 'json'] }],
      });
      if (!file) { draft.busy = false; draft.message = ''; invalidate(); return; }
      const { format, rows } = await readImportFile(file);
      if (!rows.length) throw new Error(t('文件里没有能识别的行', 'No readable rows in that file'));
      const { items, errors } = rowsToImport(rows, {
        today: dayKey(),
        defaultProject: projectName(defaultProjectId()),
      });
      if (!items.length) throw new Error(t('没有可导入的待办（检查标题列）', 'Nothing to import — check the title column'));
      const preview = planImport(store, items, { autoCreate: draft.autoCreate });
      draft.preview = { ...preview, errors, file, format, items };
      draft.message = t(
        `已读取 ${items.length} 行：新增 ${preview.created}，更新 ${preview.updated}${errors.length ? `，跳过 ${errors.length}` : ''}`,
        `${items.length} row(s): ${preview.created} new, ${preview.updated} updated${errors.length ? `, ${errors.length} skipped` : ''}`,
      );
    } catch (error) {
      draft.preview = null;
      draft.message = t(`导入失败：${error?.message ?? error}`, `Import failed: ${error?.message ?? error}`);
    } finally {
      draft.busy = false;
      invalidate();
    }
  };

  void ui.showDialog({
    title: t('导入 / 导出', 'Import / export'),
    size: 'md',
    render: ({ close, invalidate }) => ui.column({ gap: 1, height: 500, width: 'fill' }, [
      ui.scroll({ direction: 'vertical', grow: 1 }, ui.column({ gap: 1.2 }, [
        ui.column({ gap: 0.6 }, [
          ui.row({ gap: 0.5, align: 'center' }, [
            ui.icon('lucide:download', { size: 'sm', color: 'accent' }),
            ui.text(t('导出', 'Export'), { variant: 'heading' }),
          ]),
          ui.text(t('列：ID、标题、项目、计划日期、截止日期、优先级、状态、焦点、备注、创建时间、顺延、执行状态、报告。',
            'Columns: id, title, project, planned day, due, priority, status, focus, notes, created, carried, run state, report.'),
            { variant: 'caption', color: 'muted' }),
          ui.row({ gap: 0.75, align: 'center', wrap: true }, [
            ui.select({
              label: t('格式', 'Format'),
              options: FORMATS.map(item => ({ value: item.id, label: item.label })),
              value: draft.format,
              width: 130,
              onChange: value => { draft.format = value; },
            }),
            ui.select({
              label: t('范围', 'Range'),
              options: [
                { value: 'today', label: t('今天', 'Today') },
                { value: 'week', label: t('本周', 'This week') },
                { value: 'all', label: t('全部', 'Everything') },
              ],
              value: draft.scope,
              width: 130,
              onChange: value => { draft.scope = value; },
            }),
            ui.button({
              label: t('导出到文件…', 'Export to file…'),
              size: 'sm',
              variant: 'primary',
              icon: 'lucide:download',
              onClick: () => exportToFile(draft, invalidate),
            }),
          ]),
        ]),
        ui.divider(),
        ui.column({ gap: 0.6 }, [
          ui.row({ gap: 0.5, align: 'center' }, [
            ui.icon('lucide:upload', { size: 'sm', color: 'accent' }),
            ui.text(t('导入', 'Import'), { variant: 'heading' }),
          ]),
          ui.text(t('CSV / Markdown 表格 / Excel(.xlsx) / JSON 都可以；有 ID 就按 ID 更新，否则按标题 + 计划日期匹配。',
            'CSV, Markdown tables, .xlsx or JSON. Rows with an id update that task; others match by title + planned day.'),
            { variant: 'caption', color: 'muted' }),
          ui.row({ gap: 0.75, align: 'center', wrap: true }, [
            ui.button({
              label: t('选择文件…', 'Pick a file…'),
              size: 'sm',
              icon: 'lucide:upload',
              loading: draft.busy,
              onClick: () => loadPreview(invalidate),
            }),
            ui.switch({
              label: t('自动创建不存在的项目', 'Create missing projects'),
              value: draft.autoCreate,
              onChange: value => {
                draft.autoCreate = value === true;
                if (draft.preview?.items) {
                  draft.preview = { ...planImport(store, draft.preview.items, { autoCreate: draft.autoCreate }), errors: draft.preview.errors, file: draft.preview.file, format: draft.preview.format, items: draft.preview.items };
                }
              },
            }),
          ]),
          draft.message ? ui.text(draft.message, { variant: 'caption', color: draft.preview ? 'secondary' : 'warning' }) : null,
          draft.preview ? ui.column({ gap: 0.4 }, [
            ui.divider(),
            ui.text(t('预览', 'Preview'), { variant: 'caption', color: 'secondary' }),
            ui.text(`${draft.preview.file}`, { variant: 'caption', color: 'muted', truncate: true }),
            ...draft.preview.errors.slice(0, 5).map(error => ui.text(
              t(`第 ${error.row} 行：${error.message}`, `Row ${error.row}: ${error.message}`),
              { variant: 'caption', color: 'warning' },
            )),
            ui.row({ gap: 0.5, align: 'center' }, [
              ui.row({ grow: 1 }),
              ui.button({
                label: t(`确认导入（新增 ${draft.preview.created} / 更新 ${draft.preview.updated}）`, `Import ${draft.preview.created} new, ${draft.preview.updated} updated`),
                size: 'sm',
                variant: 'primary',
                icon: 'lucide:check',
                onClick: () => {
                  const result = applyImport(store, draft.preview);
                  draft.preview = null;
                  draft.message = '';
                  commit({ toast: t(`已导入：新增 ${result.created}，更新 ${result.updated}`, `Imported: ${result.created} new, ${result.updated} updated`), kind: 'success' });
                  invalidate();
                },
              }),
            ]),
          ]) : null,
        ]),
      ])),
      ui.row({ gap: 0.5, align: 'center' }, [
        ui.text(t(`当前共 ${store.tasks.length} 项`, `${store.tasks.length} task(s)`), { variant: 'caption', color: 'muted', grow: 1 }),
        ui.button({ label: t('关闭', 'Close'), size: 'sm', onClick: () => close(undefined) }),
      ]),
    ]),
  });
}

// ---------------------------------------------------------------- dispatch pool & autopilot

async function loadBots(force = false) {
  if (!force && botCache.loadedAt && Date.now() - botCache.loadedAt < 60_000) return botCache.list;
  try {
    const list = typeof bots?.list === 'function' ? await bots.list() : [];
    botCache.list = (Array.isArray(list) ? list : []).map(bot => ({
      id: String(bot.id),
      name: String(bot.name ?? bot.id),
      paused: bot.paused === true,
      current: bot.current === true,
    }));
  } catch (error) {
    ctx?.log?.warn?.(`bots.list failed: ${error?.message ?? error}`);
    botCache.list = [];
  }
  botCache.loadedAt = Date.now();
  return botCache.list;
}

function agentsAvailable() {
  return agentOptions().length > 0;
}

function baseName(path) {
  const parts = String(path ?? '').split(/[\\/]/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : String(path ?? '');
}

function targetCaption(target) {
  if (target.kind === 'bot') return t('交给 Bot 领取', 'The bot claims it');
  const project = projectRecord(target.projectId);
  return [
    project ? locationLabel(project) : target.deviceKey || 'local',
    target.projectName || project?.name || target.projectId,
    target.workspacePath ? t(`工作区 ${baseName(target.workspacePath)}`, `workspace ${baseName(target.workspacePath)}`) : '',
    target.agentName || target.agentId,
  ].filter(Boolean).join(' · ');
}

function workspaceOptions(projectId) {
  const project = projectRecord(projectId);
  const options = [{ value: '', label: t('项目根目录', 'Project root') }];
  for (const path of project?.workspaces ?? []) {
    options.push({ value: path, label: baseName(path) });
  }
  return options;
}

function seedPoolFromProjects() {
  const agent = agentOptions()[0]?.value;
  if (!agent) return 0;
  const agentName = agentNameOf(agent);
  let added = 0;
  for (const project of dispatchCache.projects) {
    const exists = store.settings.pool.some(target => target.kind !== 'bot'
      && target.projectId === project.id && !target.workspacePath && target.agentId === agent);
    if (exists) continue;
    const target = addPoolTarget(store, {
      kind: 'agent',
      name: `${project.name} · ${agentName}`,
      agentId: agent,
      agentName,
      projectId: project.id,
      projectName: project.name,
      deviceKey: project.deviceKey,
      weight: 1,
    });
    if (target) added += 1;
  }
  return added;
}

let autopilotTopUp = null;

function scheduleAutopilotTopUp(delay = 4000) {
  if (store.settings.autopilot?.mode !== 'auto') return;
  if (autopilotTopUp) clearTimeout(autopilotTopUp);
  autopilotTopUp = setTimeout(() => {
    autopilotTopUp = null;
    void runAutopilot({ source: 'auto', silent: true });
  }, delay);
  autopilotTopUp?.unref?.();
}

function startAutopilotTimer() {
  if (autopilotTimer) clearInterval(autopilotTimer);
  autopilotTimer = null;
  if (autopilotStart) clearTimeout(autopilotStart);
  autopilotStart = null;
  if (autopilotTopUp) clearTimeout(autopilotTopUp);
  autopilotTopUp = null;
  if (store.settings.autopilot?.mode !== 'auto') return;
  autopilotStart = setTimeout(() => {
    autopilotStart = null;
    void runAutopilot({ source: 'auto' });
  }, 5000);
  autopilotStart?.unref?.();
  autopilotTimer = setInterval(() => { void runAutopilot({ source: 'auto' }); }, 15 * 60 * 1000);
  autopilotTimer?.unref?.();
}

/**
 * Assigns today's open tasks to the pool and, when not a dry run, launches them within the
 * concurrency limit. Shared by the dialog, the timer and the todo_autopilot MCP tool.
 */
async function runAutopilot(options = {}) {
  if (!ready) return { error: 'not ready' };
  try {
    await loadDispatchTargets();
  } catch (error) {
    return { error: `projects: ${error?.message ?? error}` };
  }
  if (!poolTargets(store).length) return { error: 'empty pool' };
  const strategy = ASSIGN_STRATEGIES.includes(options.strategy) && options.strategy !== 'manual'
    ? options.strategy
    : store.settings.autopilot.strategy;
  const limit = Math.max(1, Math.min(10, Number(options.limit ?? store.settings.autopilot.limit) || 1));
  let slots = limit - runningTaskCount(store);
  const result = { strategy, assigned: [], launched: [], queued: [], unassigned: [], running: runningTaskCount(store), skipped: '' };
  if (slots <= 0) {
    result.skipped = 'busy';
    return result;
  }

  const waiting = queuedAgentTasks(store);
  if (options.dryRun) {
    const queuePlan = planAutopilot(store, {
      limit: slots,
      capacityMinutes: store.settings.capacityMinutes,
      respectCapacity: store.settings.capacityGuard !== false,
    });
    const plan = planAssignments(store, queuePlan.tasks, { strategy, dryRun: true, ...dispatchCaps(), eligibleForTask });
    return {
      ...result,
      dryRun: true,
      assigned: plan.pairs.map(pair => ({ id: pair.taskId, target: pair.target.name, kind: pair.target.kind })),
      unassigned: plan.unassigned.map(task => task.id),
      waiting: waiting.slice(0, slots).map(task => task.id),
      capacitySkipped: queuePlan.capacitySkipped,
      remainingCapacity: queuePlan.remaining,
    };
  }

  for (const task of waiting) {
    if (slots <= 0) break;
    const launched = await runTask(task.id, { trigger: options.source === 'bot' ? 'bot' : 'manual', silent: true });
    if (launched.ok) slots -= 1;
    result.launched.push({ id: task.id, ok: launched.ok, itemId: launched.itemId, error: launched.error });
  }

  if (slots > 0) {
    const queuePlan = planAutopilot(store, {
      limit: slots,
      capacityMinutes: store.settings.capacityMinutes,
      respectCapacity: store.settings.capacityGuard !== false,
    });
    result.capacitySkipped = queuePlan.capacitySkipped;
    result.remainingCapacity = queuePlan.remaining;
    const plan = planAssignments(store, queuePlan.tasks, { strategy, ...dispatchCaps(), eligibleForTask });
    applyAssignments(store, plan.pairs, strategy);
    result.assigned = plan.pairs.map(pair => ({ id: pair.taskId, target: pair.target.name, kind: pair.target.kind }));
    result.unassigned = plan.unassigned.map(task => task.id);
    for (const pair of plan.pairs) {
      if (pair.target.kind === 'bot') {
        result.queued.push({ id: pair.taskId, bot: pair.target.botName || pair.target.name });
        continue;
      }
      if (slots <= 0) {
        result.queued.push({ id: pair.taskId, reason: 'limit' });
        continue;
      }
      const launched = await runTask(pair.taskId, { trigger: options.source === 'bot' ? 'bot' : 'manual', silent: true });
      slots -= 1;
      result.launched.push({ id: pair.taskId, ok: launched.ok, itemId: launched.itemId, error: launched.error });
    }
  }

  saveSoon();
  refreshSurfaces();
  if (!options.silent) {
    const started = result.launched.filter(item => item.ok).length;
    const handed = result.queued.filter(item => item.bot).length;
    ui.toast(
      t(
        `随机分配完成：启动 ${started} 个执行${handed ? `，${handed} 项交给 Bot` : ''}`,
        `Distributed: ${started} run(s) started${handed ? `, ${handed} handed to bots` : ''}`,
      ),
      { kind: started || handed ? 'success' : 'info' },
    );
  }
  return result;
}

function poolRow(target, invalidate, loads) {
  const isBot = target.kind === 'bot';
  const icon = isBot ? 'lucide:bot' : target.workspacePath ? 'lucide:git-branch' : 'lucide:folder';
  const running = loads?.get(target.id) ?? 0;
  return ui.column({ key: `pool:${target.id}`, gap: 0.15, padding: [0.4, 0.5], radius: 8, background: target.enabled === false ? undefined : 'surfaceMuted' }, [
    ui.row({ gap: 0.5, align: 'center' }, [
      ui.switch({
        value: target.enabled !== false,
        onChange: value => {
          updatePoolTarget(store, target.id, { enabled: value === true });
          commit();
          invalidate();
        },
      }),
      ui.icon(icon, { size: 'sm', color: isBot ? 'accent' : 'secondary' }),
      ui.column({ gap: 0.1, grow: 1 }, [
        ui.text(target.name, { variant: 'caption', truncate: true }),
        ui.text(targetCaption(target), { variant: 'caption', color: 'muted', truncate: true }),
        running ? ui.text(t(`运行中 ${running}`, `${running} running`), { variant: 'caption', color: 'accent' }) : null,
      ]),
      ui.numberField({
        value: target.weight ?? 1,
        min: 1,
        max: 20,
        width: 64,
        onChange: value => {
          updatePoolTarget(store, target.id, { weight: Number(value) });
          saveSoon();
        },
      }),
      ui.iconButton({
        icon: 'lucide:trash-2',
        size: 'sm',
        tooltip: t('移除', 'Remove'),
        onClick: () => {
          removePoolTarget(store, target.id);
          commit();
          invalidate();
        },
      }),
    ]),
  ]);
}

function openPoolDialog() {
  void (async () => {
    try {
      await loadDispatchTargets(true);
      await loadBots(true);
    } catch (error) {
      ui.toast(t(`读取项目失败：${error?.message ?? error}`, `Could not list projects: ${error?.message ?? error}`), { kind: 'error' });
      return;
    }
    if (!agentsAvailable()) {
      ui.toast(t('没有可用的 Agent', 'No agents available'), { kind: 'warning' });
      return;
    }
    const draft = {
      projectId: dispatchCache.projects[0]?.id ?? '',
      workspacePath: '',
      agentId: agentOptions()[0]?.value ?? '',
      botId: botCache.list[0]?.id ?? '',
    };

    void ui.showDialog({
      title: t('执行池', 'Dispatch pool'),
      size: 'md',
      render: ({ close, invalidate }) => {
        const pool = poolTargets(store, { includeDisabled: true });
        const loads = new Map(poolLoad(store).map(item => [item.id, item.running]));
        return ui.column({ gap: 1, height: 560, width: 'fill' }, [
          ui.row({ gap: 0.5, align: 'center' }, [
            ui.icon('lucide:layers', { size: 'sm', color: 'accent' }),
            ui.text(t(`执行池（${pool.length}）`, `Dispatch pool (${pool.length})`), { variant: 'heading', grow: 1 }),
            ui.button({
              label: t('从项目生成', 'Seed from projects'),
              size: 'sm',
              variant: 'ghost',
              icon: 'lucide:sparkles',
              disabled: !agentsAvailable(),
              onClick: () => {
                const added = seedPoolFromProjects();
                if (added) commit({ toast: t(`已添加 ${added} 个目标`, `Added ${added} target(s)`), kind: 'success' });
                invalidate();
              },
            }),
          ]),
          ui.text(
            t('勾选的目标参与随机分配；权重越大越容易被选中。分支工作区可以并行跑不同任务。',
              'Enabled targets take part in random assignment; higher weight is picked more often. Worktrees allow parallel runs.'),
            { variant: 'caption', color: 'muted' },
          ),
          ui.scroll({ direction: 'vertical', grow: 1 }, ui.column({ gap: 0.3 }, pool.length
            ? pool.map(target => poolRow(target, invalidate, loads))
            : [ui.text(t('还没有目标：先“从项目生成”，或在下面添加。', 'Empty: seed from projects or add one below.'), { variant: 'caption', color: 'muted' })])),
          ui.divider(),
          ui.text(t('添加项目目标', 'Add a project target'), { variant: 'caption', color: 'secondary' }),
          ui.row({ gap: 0.5, align: 'end', wrap: true }, [
            ui.select({
              label: t('项目', 'Project'),
              options: projectTargetOptions(),
              value: draft.projectId,
              width: 190,
              onChange: value => { draft.projectId = value; draft.workspacePath = ''; invalidate(); },
            }),
            ui.select({
              label: t('工作区', 'Workspace'),
              options: workspaceOptions(draft.projectId),
              value: draft.workspacePath,
              width: 170,
              onChange: value => { draft.workspacePath = value; },
            }),
            ui.select({
              label: t('Agent', 'Agent'),
              options: agentOptions(),
              value: draft.agentId,
              width: 140,
              onChange: value => { draft.agentId = value; },
            }),
            ui.button({
              label: t('添加', 'Add'),
              size: 'sm',
              variant: 'primary',
              disabled: !draft.projectId || !draft.agentId,
              onClick: () => {
                const project = projectRecord(draft.projectId);
                if (!project || !draft.agentId) return;
                addPoolTarget(store, {
                  kind: 'agent',
                  name: `${project.name}${draft.workspacePath ? ` · ${baseName(draft.workspacePath)}` : ''} · ${agentNameOf(draft.agentId)}`,
                  agentId: draft.agentId,
                  agentName: agentNameOf(draft.agentId),
                  projectId: project.id,
                  projectName: project.name,
                  deviceKey: project.deviceKey,
                  workspacePath: draft.workspacePath,
                });
                commit();
                invalidate();
              },
            }),
          ]),
          ui.row({ gap: 0.5, align: 'end', wrap: true }, [
            ui.select({
              label: t('Bot 目标（等 Bot 领取）', 'Bot target (claims later)'),
              options: botCache.list.length
                ? botCache.list.map(bot => ({ value: bot.id, label: `${bot.name}${bot.paused ? t('（暂停）', ' (paused)') : ''}` }))
                : [{ value: '', label: t('没有可用的 Bot', 'No bots') }],
              value: draft.botId,
              width: 220,
              onChange: value => { draft.botId = value; },
            }),
            ui.button({
              label: t('添加 Bot', 'Add bot'),
              size: 'sm',
              icon: 'lucide:bot',
              disabled: !draft.botId,
              onClick: () => {
                const bot = botCache.list.find(entry => entry.id === draft.botId);
                if (!bot) return;
                addPoolTarget(store, { kind: 'bot', name: `Bot · ${bot.name}`, botId: bot.id, botName: bot.name });
                commit();
                invalidate();
              },
            }),
            ui.row({ grow: 1 }),
            ui.button({ label: t('关闭', 'Close'), size: 'sm', onClick: () => close(true) }),
          ]),
        ]);
      },
    });
  })();
}

async function openAutoAssignDialog(taskIds) {
  try {
    await loadDispatchTargets();
    await loadBots();
  } catch (error) {
    ui.toast(t(`读取项目失败：${error?.message ?? error}`, `Could not list projects: ${error?.message ?? error}`), { kind: 'error' });
    return;
  }
  if (!poolTargets(store).length) {
    const build = await ui.confirm({
      title: t('执行池为空', 'The pool is empty'),
      message: t('按当前项目自动生成执行池吗？每个项目使用第一个已安装的 Agent。', 'Generate a pool from your projects, one target per project?'),
      confirmLabel: t('生成', 'Generate'),
      cancelLabel: t('手动配置', 'Configure'),
    });
    if (!build) {
      openPoolDialog();
      return;
    }
    const added = seedPoolFromProjects();
    if (!added) {
      ui.toast(t('没有可用的项目或 Agent', 'No projects or agents available'), { kind: 'warning' });
      openPoolDialog();
      return;
    }
    commit({ toast: t(`已生成 ${added} 个执行目标`, `Generated ${added} target(s)`), kind: 'success' });
  }

  const tasks = taskIds?.length
    ? taskIds.map(id => taskById(store, id)).filter(task => task && !task.done && !isRunning(task))
    : autopilotCandidates(store);
  if (!tasks.length) {
    ui.toast(t('今天没有待分配的待办', 'Nothing to assign today'), { kind: 'info' });
    return;
  }
  const draft = {
    strategy: store.settings.autopilot.strategy,
    run: false,
    plan: planAssignments(store, tasks, { strategy: store.settings.autopilot.strategy, dryRun: true }),
  };
  const replan = () => {
    draft.plan = planAssignments(store, tasks, { strategy: draft.strategy, dryRun: true });
  };

  void ui.showDialog({
    title: t('随机分配', 'Random assignment'),
    size: 'md',
    render: ({ close, invalidate }) => ui.column({ gap: 0.9, height: 500, width: 'fill' }, [
      ui.row({ gap: 0.5, align: 'center' }, [
        ui.icon('lucide:shuffle', { size: 'sm', color: 'accent' }),
        ui.text(t(`${tasks.length} 项待办 · ${poolTargets(store).length} 个目标`, `${tasks.length} task(s) · ${poolTargets(store).length} target(s)`), { variant: 'heading', grow: 1 }),
        ui.button({ label: t('管理执行池', 'Manage pool'), size: 'sm', variant: 'ghost', icon: 'lucide:layers', onClick: () => openPoolDialog() }),
      ]),
      ui.select({
        label: t('策略', 'Strategy'),
        options: [
          { value: 'random', label: t('随机', 'Random') },
          { value: 'leastBusy', label: t('最闲', 'Least busy') },
          { value: 'roundRobin', label: t('轮流', 'Round robin') },
        ],
        value: draft.strategy,
        width: 150,
        onChange: value => { draft.strategy = value; replan(); invalidate(); },
      }),
      ui.scroll({ direction: 'vertical', grow: 1 }, ui.column({ gap: 0.15 }, [
        ...draft.plan.pairs.map(pair => {
          const task = taskById(store, pair.taskId);
          return ui.row({ key: `assign:${pair.taskId}`, gap: 0.5, align: 'center', padding: [0.3, 0.4], radius: 5, background: 'surfaceMuted' }, [
            ui.text(task?.title ?? pair.taskId, { variant: 'caption', truncate: true, grow: 1 }),
            ui.icon('lucide:arrow-right', { size: 'xs', color: 'muted' }),
            ui.text(pair.target.name, { variant: 'caption', color: pair.target.kind === 'bot' ? 'accent' : 'secondary' }),
          ]);
        }),
        ...draft.plan.unassigned.map(task => ui.row({ key: `skip:${task.id}`, gap: 0.5, align: 'center', padding: [0.3, 0.4] }, [
          ui.text(task.title, { variant: 'caption', truncate: true, grow: 1 }),
          ui.text(t('没有可用目标', 'no target'), { variant: 'caption', color: 'warning' }),
        ])),
      ])),
      ui.switch({
        label: t('分配后立即执行', 'Start the runs right away'),
        description: t('项目目标会启动 Agent；Bot 目标只登记，等 Bot 领取。', 'Project targets start an agent; bot targets wait for their bot.'),
        value: draft.run,
        onChange: value => { draft.run = value === true; },
      }),
      ui.row({ gap: 0.5, align: 'center' }, [
        ui.row({ grow: 1 }),
        ui.button({ label: t('取消', 'Cancel'), size: 'sm', onClick: () => close(false) }),
        ui.button({
          label: t('只分配', 'Assign only'),
          size: 'sm',
          disabled: !draft.plan.pairs.length,
          onClick: () => {
            applyAssignments(store, draft.plan.pairs, draft.strategy);
            commit({ toast: t(`已分配 ${draft.plan.pairs.length} 项`, `Assigned ${draft.plan.pairs.length}`), kind: 'success' });
            close(true);
          },
        }),
        ui.button({
          label: t('分配并执行', 'Assign and run'),
          size: 'sm',
          variant: 'primary',
          icon: 'lucide:play',
          disabled: !draft.plan.pairs.length,
          onClick: () => {
            close(true);
            void runAssignments(draft.plan.pairs, draft.strategy);
          },
        }),
      ]),
    ]),
  });
}

async function runAssignments(pairs, strategy) {
  applyAssignments(store, pairs, strategy);
  saveSoon();
  let started = 0;
  let handed = 0;
  let slots = Math.max(0, (store.settings.autopilot.limit || 1) - runningTaskCount(store));
  for (const pair of pairs) {
    if (pair.target.kind === 'bot') { handed += 1; continue; }
    if (slots <= 0) break;
    const result = await runTask(pair.taskId, { trigger: 'manual', silent: true });
    if (result.ok) { started += 1; slots -= 1; }
  }
  commit({
    toast: t(`已分配 ${pairs.length} 项，启动 ${started} 个执行${handed ? `，${handed} 项等 Bot 领取` : ''}`,
      `Assigned ${pairs.length}; ${started} started${handed ? `, ${handed} waiting for a bot` : ''}`),
    kind: started || handed ? 'success' : 'info',
  });
}

function openAssignTask(taskId) {
  const task = taskById(store, taskId);
  if (!task) return;
  if (!poolTargets(store).length) {
    void openAutoAssignDialog([taskId]);
    return;
  }
  const target = pickPoolTarget(store, {
    strategy: store.settings.autopilot.strategy,
    ...dispatchCaps(),
    eligible: candidate => eligibleForTask(task, candidate),
  });
  if (!target) {
    ui.toast(t('执行池里没有可用目标', 'No available target in the pool'), { kind: 'warning' });
    return;
  }
  assignTask(store, task.id, target, 'manual');
  commit({ toast: t(`已分配给「${target.name}」`, `Assigned to ${target.name}`), kind: 'success' });
}

// ---------------------------------------------------------------- TAPD import

async function readTapdCredentials() {
  let cookie = '';
  try {
    cookie = String((await secrets.get('tapd_cookie')) ?? '');
  } catch {
    cookie = '';
  }
  return {
    cookie,
    workspaceId: String(config.get(KEY.tapdWorkspaceId) ?? '').trim(),
    me: String(config.get(KEY.tapdMe) ?? '').trim(),
  };
}

async function tapdFetchStories({ workspaceId, cookie, me, maxPages = 4 }) {
  if (!workspaceId) throw new Error(t('缺少 TAPD 项目 ID', 'TAPD workspace id is missing'));
  if (!cookie) throw new Error(t('缺少 TAPD Cookie', 'TAPD cookie is missing'));
  let items = [];
  let total = 0;
  let pages = 0;
  const seen = new Set();
  for (let page = 1; page <= maxPages; page += 1) {
    const result = await tapdFetchStoryPage({ workspaceId, cookie, me, page });
    pages = page;
    total = result.total || total;
    for (const story of result.items) {
      if (seen.has(story.id)) continue;
      seen.add(story.id);
      items.push(story);
    }
    if (!result.items.length || items.length >= result.total) break;
  }
  return { items, total: total || items.length, pages };
}

async function tapdFetchStoryPage({ workspaceId, cookie, me, page }) {
  const body = buildStoryListBody({ workspaceId, page, perpage: 50, dscToken: dscTokenOf(cookie) });
  const dir = `${ctx.tmpPath}/tapd`;
  await fs.createDirectory(dir, { recursive: true });
  const id = `${Date.now()}-${Math.floor(Math.random() * 1000)}`;
  const cfgPath = `${dir}/${id}.curl`;
  const bodyPath = `${dir}/${id}.json`;
  const outPath = `${dir}/${id}.out`;
  const referer = `${TAPD_HOST}/${workspaceId}/prong/stories/view`;
  const configText = [
    `url = "${TAPD_HOST}${STORY_LIST_PATH}"`,
    'request = "POST"',
    'header = "Content-Type: application/json"',
    'header = "Accept: application/json"',
    'header = "X-Requested-With: XMLHttpRequest"',
    `header = "Referer: ${referer}"`,
    `header = "Cookie: ${String(cookie).replace(/"/g, '')}"`,
    'silent',
    'show-error',
    'location',
    'max-time = 45',
  ].join('\n');
  await fs.writeText(cfgPath, configText, { create: true, overwrite: true });
  await fs.writeText(bodyPath, JSON.stringify(body), { create: true, overwrite: true });
  try {
    const result = await proc.run('curl', ['-K', cfgPath, '--data-binary', `@${bodyPath}`, '-o', outPath, '-w', '%{http_code}'], {
      timeoutMs: 60000,
    });
    const code = Number(String(result.stdout ?? '').trim());
    if (code !== 200) {
      throw new Error(`TAPD HTTP ${code || '?'} ${String(result.stderr ?? '').trim()}`.trim());
    }
    let text = '';
    try {
      text = await fs.readText(outPath);
    } catch {
      text = '';
    }
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error(t('TAPD 返回的不是 JSON，Cookie 可能已过期', 'TAPD did not return JSON; the cookie may have expired'));
    }
    return parseStoryList(json, { me });
  } finally {
    for (const path of [cfgPath, bodyPath, outPath]) {
      try { await fs.delete(path); } catch { /* best effort */ }
    }
  }
}

function importTapdStories(stories, options = {}) {
  const workspaceId = String(options.workspaceId ?? '');
  const projectId = store.projects.some(project => project.id === options.projectId)
    ? options.projectId
    : store.settings.defaultProjectId;
  store.settings.tapdSync = { lastAt: Date.now(), workspaceId };
  let created = 0;
  let updated = 0;
  for (const story of stories ?? []) {
    if (!story?.id) continue;
    const external = {
      system: 'tapd',
      id: story.id,
      url: storyUrl(workspaceId, story.id),
      workspaceId,
      title: story.title,
      modified: story.modified || '',
    };
    const existing = taskByExternal(store, 'tapd', story.id);
    if (existing) {
      updateTask(store, existing.id, {
        title: story.title,
        due: parseFlexibleDate(story.due) || existing.due,
        external,
      });
      updated += 1;
      continue;
    }
    const task = addTask(store, {
      title: story.title,
      notes: storyNote(story, workspaceId),
      projectId,
      day: effectiveDay(),
      due: parseFlexibleDate(story.due),
      priority: story.priority,
      external,
    });
    if (task) created += 1;
  }
  return { created, updated };
}

function isTapdStoryChanged(story, task) {
  if (!task || !story?.modified) return false;
  const previous = String(task.external?.modified ?? '');
  if (!previous) return false;
  return String(story.modified) > previous;
}

async function openTapdImportDialog() {
  const credentials = await readTapdCredentials();
  const draft = {
    workspaceId: credentials.workspaceId,
    me: credentials.me,
    cookie: credentials.cookie,
    projectId: uiState.project !== 'all' ? uiState.project : defaultProjectId(),
    stories: [],
    selected: [],
    total: 0,
    pages: 0,
    onlyChanged: false,
    loading: false,
    loaded: false,
    attempted: false,
    error: '',
    editing: !credentials.cookie || !credentials.workspaceId,
  };
  let redraw = () => {};

  const load = async () => {
    draft.attempted = true;
    draft.loading = true;
    draft.error = '';
    redraw();
    try {
      const result = await tapdFetchStories({ workspaceId: draft.workspaceId, cookie: draft.cookie, me: draft.me });
      draft.stories = result.items;
      draft.total = result.total;
      draft.pages = result.pages;
      draft.selected = result.items
        .filter(story => {
          const existing = taskByExternal(store, 'tapd', story.id);
          if (!existing) return true;
          return isTapdStoryChanged(story, existing);
        })
        .map(story => story.id);
      draft.loaded = true;
      draft.attempted = true;
      if (!result.items.length) {
        draft.error = t('没有分配到你的需求：检查项目 ID、姓名或 Cookie。', 'No stories assigned to you — check the workspace id, name or cookie.');
      }
    } catch (error) {
      draft.error = error?.message ?? String(error);
    } finally {
      draft.loading = false;
      redraw();
    }
  };

  const saveCredentials = async () => {
    const workspaceId = String(draft.workspaceId ?? '').trim();
    const cookie = String(draft.cookie ?? '').trim();
    if (!workspaceId || !cookie) {
      draft.error = t('项目 ID 和 Cookie 都要填', 'Both the workspace id and cookie are required');
      redraw();
      return;
    }
    try {
      await config.set(KEY.tapdWorkspaceId, workspaceId);
      await config.set(KEY.tapdMe, String(draft.me ?? '').trim());
      await secrets.set('tapd_cookie', cookie);
    } catch (error) {
      draft.error = t(`保存失败：${error?.message ?? error}`, `Could not save: ${error?.message ?? error}`);
      redraw();
      return;
    }
    draft.editing = false;
    await load();
  };

  void ui.showDialog({
    title: t('从 TAPD 导入需求', 'Import TAPD stories'),
    size: 'md',
    render: ({ close, invalidate }) => {
      redraw = invalidate;
      if (!draft.editing && !draft.loaded && !draft.attempted && draft.cookie && draft.workspaceId) {
        draft.attempted = true;
        setTimeout(() => { void load(); }, 30);
      }
      const visibleStories = draft.onlyChanged
        ? draft.stories.filter(story => {
          const existing = taskByExternal(store, 'tapd', story.id);
          return !existing || isTapdStoryChanged(story, existing);
        })
        : draft.stories;
      const storyRows = visibleStories.map(story => {
        const selected = draft.selected.includes(story.id);
        const existing = taskByExternal(store, 'tapd', story.id);
        const changed = existing && isTapdStoryChanged(story, existing);
        return ui.row({
          key: `tapd:${story.id}`,
          gap: 0.5,
          align: 'center',
          padding: [0.35, 0.4],
          radius: 6,
          background: selected ? 'surfaceMuted' : undefined,
        }, [
          ui.checkbox({
            value: selected,
            onChange: value => {
              draft.selected = value === true
                ? [...new Set([...draft.selected, story.id])]
                : draft.selected.filter(id => id !== story.id);
              invalidate();
            },
          }),
          ui.column({ gap: 0.1, grow: 1 }, [
            ui.text(story.title, { variant: 'caption', truncate: true }),
            ui.text(
              [
                `#${story.shortId || story.id}`,
                story.statusLabel,
                story.priority === 2 ? t('紧急', 'urgent') : story.priority === 1 ? t('重要', 'important') : '',
                story.due ? t(`截止 ${story.due}`, `due ${story.due}`) : '',
                changed ? t('有更新', 'updated') : existing ? t('已导入', 'imported') : '',
              ].filter(Boolean).join(' · '),
              { variant: 'caption', color: 'muted', truncate: true },
            ),
          ]),
        ]);
      });

      const body = draft.editing
        ? ui.column({ gap: 0.8 }, [
          ui.text(
            t('TAPD 用它自己的登录 Cookie，不经过 Octopus 账号。Cookie 存在本机钥匙串；需求只读，不回写。',
              'TAPD authenticates with your browser cookie. It is stored in the OS keychain; stories are read-only.'),
            { variant: 'caption', color: 'muted' },
          ),
          ui.input({
            label: t('项目 ID', 'Workspace id'),
            placeholder: t('地址里 /tapd_fe/<id>/ 那一段', 'the id in /tapd_fe/<id>/'),
            value: draft.workspaceId,
            onChange: value => { draft.workspaceId = value; },
          }),
          ui.input({
            label: t('我的 TAPD 姓名', 'My TAPD name'),
            placeholder: t('用于只导入分配给你的需求，可留空', 'Only import stories assigned to this name; optional'),
            value: draft.me,
            onChange: value => { draft.me = value; },
          }),
          ui.password({
            label: t('TAPD Cookie', 'TAPD cookie'),
            placeholder: t('开发者工具 → Network → 任意 tapd 请求 → Cookie', 'DevTools → Network → any tapd request → Cookie'),
            value: draft.cookie,
            onChange: value => { draft.cookie = value; },
          }),
          draft.error ? ui.alert({ kind: 'danger', title: draft.error }) : null,
          ui.row({ gap: 0.5, align: 'center' }, [
            ui.row({ grow: 1 }),
            ui.button({ label: t('取消', 'Cancel'), size: 'sm', onClick: () => close(false) }),
            ui.button({
              label: t('保存并拉取', 'Save and fetch'),
              size: 'sm',
              variant: 'primary',
              icon: 'lucide:download',
              onClick: () => void saveCredentials(),
            }),
          ]),
        ])
        : ui.column({ gap: 0.7, grow: 1 }, [
          ui.row({ gap: 0.5, align: 'center', wrap: true }, [
            ui.text(
              t(
                `项目 ${draft.workspaceId}${draft.me ? ` · ${draft.me}` : ''} · ${draft.stories.length}/${draft.total} 条${draft.pages ? ` · ${draft.pages} 页` : ''}`,
                `workspace ${draft.workspaceId}${draft.me ? ` · ${draft.me}` : ''} · ${draft.stories.length}/${draft.total}${draft.pages ? ` · ${draft.pages} page(s)` : ''}`,
              ),
              { variant: 'caption', color: 'muted', grow: 1 },
            ),
            ui.iconButton({ icon: 'lucide:settings-2', size: 'sm', tooltip: t('修改 Cookie / 项目', 'Edit cookie / workspace'), onClick: () => { draft.editing = true; invalidate(); } }),
            ui.button({ label: t('重新拉取', 'Reload'), size: 'sm', variant: 'ghost', icon: 'lucide:refresh-cw', loading: draft.loading, onClick: () => void load() }),
          ]),
          draft.error ? ui.alert({ kind: 'warning', title: draft.error }) : null,
          ui.row({ gap: 0.75, align: 'end', wrap: true }, [
            ui.select({
              label: t('导入到待办项目', 'Todo project'),
              options: projectOptions(),
              value: draft.projectId,
              width: 190,
              onChange: value => { draft.projectId = value; },
            }),
            ui.switch({
              label: t('只看未导入/有更新', 'Only new or changed'),
              value: draft.onlyChanged,
              onChange: value => { draft.onlyChanged = value === true; invalidate(); },
            }),
            ui.row({ grow: 1 }),
            ui.button({
              label: t('全选', 'Select all'),
              size: 'sm',
              variant: 'ghost',
              disabled: !visibleStories.length,
              onClick: () => { draft.selected = visibleStories.map(story => story.id); invalidate(); },
            }),
          ]),
          ui.scroll({ direction: 'vertical', grow: 1 }, ui.column({ gap: 0.2 }, storyRows.length
            ? storyRows
            : [ui.text(draft.loading ? t('拉取中…', 'Fetching…') : t('点「重新拉取」获取分配给你的需求。', 'Reload to fetch stories assigned to you.'), { variant: 'caption', color: 'muted' })])),
          ui.row({ gap: 0.5, align: 'center' }, [
            ui.text(t(`已选 ${draft.selected.length} 项`, `${draft.selected.length} selected`), { variant: 'caption', color: 'muted', grow: 1 }),
            ui.button({ label: t('关闭', 'Close'), size: 'sm', onClick: () => close(false) }),
            ui.button({
              label: t('导入到待办', 'Import'),
              size: 'sm',
              variant: 'primary',
              icon: 'lucide:download',
              disabled: draft.selected.length === 0,
              onClick: () => {
                const chosen = draft.stories.filter(story => draft.selected.includes(story.id));
                const result = importTapdStories(chosen, { workspaceId: draft.workspaceId, projectId: draft.projectId });
                commit({ toast: t(`TAPD 导入：新增 ${result.created}，更新 ${result.updated}`, `TAPD: ${result.created} new, ${result.updated} updated`), kind: 'success' });
                close(true);
              },
            }),
          ]),
        ]);

      return ui.column({ gap: 0.8, height: 560, width: 'fill' }, [
        ui.row({ gap: 0.5, align: 'center' }, [
          ui.icon('lucide:import', { size: 'sm', color: 'accent' }),
          ui.text(t('从 TAPD 导入需求', 'Import TAPD stories'), { variant: 'heading', grow: 1 }),
          draft.loaded ? ui.badge(String(draft.stories.length), { color: 'accent' }) : null,
        ]),
        body,
      ]);
    },
  });
}

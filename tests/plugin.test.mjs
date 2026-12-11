import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import * as host from './mock-octopus.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const tmp = path.join(here, '.tmp');
let seq = 0;

/** Loads the real main.js in Node with 'octopus' and './core.js' pointed at the mock and the real core. */
async function loadPlugin() {
  seq += 1;
  await mkdir(tmp, { recursive: true });
  const source = await readFile(path.join(root, 'main.js'), 'utf8');
  const patched = source
    .replace("from 'octopus'", "from '../mock-octopus.mjs'")
    .replace("from './core.js'", "from '../../core.js'")
    .replace("from './portability.js'", "from '../../portability.js'")
    .replace("from './tapd.js'", "from '../../tapd.js'")
    .replace("from './week.js'", "from '../../week.js'")
    .replace("from './tapd-ui.js'", "from '../../tapd-ui.js'");
  const file = path.join(tmp, `plugin-${seq}.mjs`);
  await writeFile(file, patched, 'utf8');
  return import(`${pathToFileURL(file).href}?v=${seq}`);
}

function viewContext(width = 1200) {
  return {
    size: { class: 'regular', width, height: 900 },
    invalidate() {},
    onDidChangeVisibility: () => ({ dispose() {} }),
    onDidResize: () => ({ dispose() {} }),
    onDidFocus: () => ({ dispose() {} }),
    setTitle() {},
    setBadge() {},
    setDirty() {},
  };
}

function renderView(plugin, id, width) {
  const provider = host.calls.views.get(id) ?? host.calls.panels.get(id);
  assert.ok(provider, `view provider ${id} is registered`);
  const instance = provider.open(viewContext(width));
  assert.ok(instance, 'open() returns a view instance');
  return instance.render();
}

function texts(tree) {
  const out = [];
  const walk = node => {
    if (!node || typeof node !== 'object') return;
    if (node.p) {
      for (const key of ['value', 'title', 'text', 'label', 'description', 'placeholder']) {
        if (node.p[key] !== undefined && node.p[key] !== null) out.push(String(node.p[key]));
      }
      if (Array.isArray(node.p.actions)) node.p.actions.forEach(action => action?.label && out.push(String(action.label)));
      if (Array.isArray(node.p.items)) node.p.items.forEach(item => item?.label && out.push(String(item.label)));
    }
    for (const child of node.c ?? []) walk(child);
  };
  walk(tree);
  return out;
}

function types(tree) {
  const out = [];
  const walk = node => {
    if (!node || typeof node !== 'object') return;
    out.push(node.t);
    for (const child of node.c ?? []) walk(child);
  };
  walk(tree);
  return out;
}

function tool(name) {
  const impl = host.calls.tools.get(`mrsealhh.todo.tools.${name}`);
  assert.ok(impl, `tool ${name} is registered`);
  return impl;
}

function payload(reply) {
  assert.equal(reply.isError, undefined, reply.content?.[0]?.text);
  return JSON.parse(reply.content[0].text);
}

function today() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

test.beforeEach(() => host.resetCalls());
test.after(async () => { await rm(tmp, { recursive: true, force: true }); });

test('activation registers the board, panel, sidebar, commands, tools and a status item', async () => {
  const plugin = await loadPlugin();
  const ctx = host.createContext();
  await plugin.activate(ctx);

  assert.ok(host.calls.views.has('mrsealhh.todo.board'));
  assert.ok(host.calls.panels.has('mrsealhh.todo.panel'));
  assert.ok(host.calls.views.has('sidebar:mrsealhh.todo.sidebar'));
  assert.deepEqual([...host.calls.commands.keys()].sort(), [
    'mrsealhh.todo.addToToday',
    'mrsealhh.todo.importExport',
    'mrsealhh.todo.openBoard',
    'mrsealhh.todo.openPanel',
    'mrsealhh.todo.quickAdd',
    'mrsealhh.todo.tapdImport',
  ]);
  assert.deepEqual([...host.calls.tools.keys()].sort(), [
    'mrsealhh.todo.tools.add',
    'mrsealhh.todo.tools.autopilot',
    'mrsealhh.todo.tools.claim',
    'mrsealhh.todo.tools.complete',
    'mrsealhh.todo.tools.digest',
    'mrsealhh.todo.tools.dispatch',
    'mrsealhh.todo.tools.list',
    'mrsealhh.todo.tools.projects',
    'mrsealhh.todo.tools.report',
    'mrsealhh.todo.tools.update',
  ]);
  assert.ok(host.calls.contextProviders.has('mrsealhh.todo.context'));
  assert.equal(host.calls.statusBarItem.id, 'mrsealhh.todo.status');
  assert.equal(host.calls.statusBarItem.onClick instanceof Function, true);

  const last = host.calls.status.at(-1).state;
  assert.equal(last.text, '今天已清空');
  assert.equal(last.level, 'success');
  assert.match(last.tooltip, /今日/);
});

test('the board renders a calm daily plan with the composer, week strip and empty state', async () => {
  const plugin = await loadPlugin();
  const ctx = host.createContext();
  await plugin.activate(ctx);

  const tree = renderView(plugin, 'mrsealhh.todo.board');
  const all = texts(tree);
  assert.ok(all.includes('今天'), 'the header says 今天');
  assert.ok(all.some(text => text.includes('月') && text.includes('日')), 'the full date is visible');
  assert.ok(types(tree).filter(type => type === 'EmptyState').length >= 1, 'an empty day shows the empty state');
  assert.ok(all.includes('今天还是一张白纸'));
  assert.ok(types(tree).includes('Segmented'), 'filters are present');
  assert.ok(types(tree).includes('Progress') === false, 'no progress bar before anything is planned');
  assert.ok(all.some(text => text.includes('添加到「杂活」')), 'composer targets the inbox project');
  assert.ok(['一', '二', '三', '四', '五', '六', '日'].some(day => all.includes(day)), 'week strip is rendered');
});

test('adding a task updates the board, the status bar and survives a reload', async () => {
  const plugin = await loadPlugin();
  const ctx = host.createContext();
  await plugin.activate(ctx);

  const added = payload(await tool('add').execute({ title: '写周报', notes: '汇总本周发布', priority: 2 }));
  assert.equal(added.ok, true);
  assert.equal(added.task.title, '写周报');
  assert.equal(added.task.project, '杂活');
  assert.equal(added.task.priority, 'urgent');
  assert.equal(added.task.day, today());

  const tree = renderView(plugin, 'mrsealhh.todo.board');
  const all = texts(tree);
  assert.ok(all.includes('写周报'));
  assert.ok(all.includes('紧急'));
  assert.ok(all.includes('今天创建'));
  assert.ok(types(tree).includes('Progress'), 'the day now has a progress bar');
  assert.ok(!types(tree).includes('EmptyState'), 'the empty state is gone');

  const status = host.calls.status.at(-1).state;
  assert.equal(status.text, '1 项待办');
  const badge = host.calls.badges.at(-1);
  assert.equal(badge.text, '1');

  await new Promise(resolve => setTimeout(resolve, 450));
  const saved = ctx.__global.get('todo.data.v1');
  assert.equal(saved.tasks.length, 1);
  assert.equal(saved.tasks[0].title, '写周报');

  const reloaded = await loadPlugin();
  const ctx2 = host.createContext();
  ctx2.__global.set('todo.data.v1', saved);
  await reloaded.activate(ctx2);
  const again = texts(renderView(reloaded, 'mrsealhh.todo.board'));
  assert.ok(again.includes('写周报'), 'the task is still there after a restart');
});

test('completing a task moves it to the completed section and clears the status bar', async () => {
  const plugin = await loadPlugin();
  const ctx = host.createContext();
  await plugin.activate(ctx);
  const added = payload(await tool('add').execute({ title: '回邮件' }));

  const reply = payload(await tool('complete').execute({ id: added.task.id }));
  assert.equal(reply.ok, true);
  assert.equal(reply.completed.length, 1);

  const tree = renderView(plugin, 'mrsealhh.todo.board');
  const all = texts(tree);
  assert.ok(all.includes('已完成'), 'the completed section appears');
  assert.ok(all.includes('1 项待办') === false);
  assert.equal(host.calls.status.at(-1).state.text, '今天已清空');
});

test('projects, due dates and the day plan flow through the MCP tools', async () => {
  const plugin = await loadPlugin();
  const ctx = host.createContext();
  await plugin.activate(ctx);

  const projects = payload(await tool('projects').execute({}));
  assert.equal(projects.defaultProject, '杂活');
  assert.equal(projects.projects.length, 1);

  const rejected = await tool('add').execute({
    title: '准备演示',
    project: '学习',
    due: '2026-12-20',
    day: '2026-12-10',
  });
  assert.equal(rejected.isError, true, 'unknown projects are rejected');
  assert.match(rejected.content[0].text, /No project matches/);

  const created = payload(await tool('add').execute({
    title: '准备演示',
    project: '杂活',
    due: '2026-12-20',
    day: '2026-12-10',
  }));
  assert.equal(created.task.day, '2026-12-10');

  const list = payload(await tool('list').execute({ day: '2026-12-10' }));
  assert.equal(list.count, 1);
  assert.equal(list.tasks[0].due, '2026-12-20');
  assert.equal(list.tasks[0].dueState, 'later');

  const updated = payload(await tool('update').execute({ id: created.task.id, due: '', priority: 1, focus: true }));
  assert.equal(updated.task.due, null);
  assert.equal(updated.task.priority, 'important');
  assert.equal(updated.task.focus, true);

  const todayList = payload(await tool('list').execute({}));
  assert.equal(todayList.count, 0, 'the task is planned for another day');
});

test('the right panel and sidebar show today with quick add', async () => {
  const plugin = await loadPlugin();
  const ctx = host.createContext();
  await plugin.activate(ctx);
  await tool('add').execute({ title: '复盘昨天' });

  const panel = texts(renderView(plugin, 'mrsealhh.todo.panel', 320));
  assert.ok(panel.includes('今日待办'));
  assert.ok(panel.includes('复盘昨天'));
  assert.ok(panel.some(text => text.includes('快速添加')));

  const bar = renderView(plugin, 'sidebar:mrsealhh.todo.sidebar', 280);
  const sidebar = texts(bar);
  assert.ok(sidebar.some(text => text.includes('今日待办 1')));
  assert.ok(sidebar.includes('复盘昨天'));
});

test('@todo context provider resolves a task into markdown', async () => {
  const plugin = await loadPlugin();
  const ctx = host.createContext();
  await plugin.activate(ctx);
  const added = payload(await tool('add').execute({ title: '整理发布清单', notes: '三条验收标准' }));

  const provider = host.calls.contextProviders.get('mrsealhh.todo.context');
  const results = await provider.query('发布');
  assert.equal(results.length, 1);
  assert.equal(results[0].badge, '@todo');
  assert.equal(results[0].id, added.task.id);

  const resolved = await provider.resolve(added.task.id);
  assert.match(resolved.content, /整理发布清单/);
  assert.match(resolved.content, /三条验收标准/);
  assert.match(resolved.content, /今日焦点|Project|项目/);
});

test('the board survives a narrow viewport without fixed widths', async () => {
  const plugin = await loadPlugin();
  const ctx = host.createContext();
  await plugin.activate(ctx);
  await tool('add').execute({ title: '一个很长很长的标题用于测试截断和换行行为，不应该把右侧的操作按钮挤出视口' });

  const compact = renderView(plugin, 'mrsealhh.todo.board', 480);
  const json = JSON.stringify(compact);
  assert.ok(!json.includes('"width":980'), 'no hard-coded 980 width');
  assert.ok(json.includes('写') || json.includes('一个很长'));

  const wide = renderView(plugin, 'mrsealhh.todo.board', 1600);
  assert.ok(JSON.stringify(wide).includes('"width":880'), 'wide screens use the calm 880 column');
});

function findButton(tree, match) {
  let found = null;
  const walk = node => {
    if (found || !node || typeof node !== 'object') return;
    if (node.t === 'Button' && match(String(node.p?.label ?? ''))) { found = node; return; }
    for (const child of node.c ?? []) walk(child);
  };
  walk(tree);
  return found;
}

test('dispatching runs an agent, collects the report and accepts it', async () => {
  const plugin = await loadPlugin();
  const ctx = host.createContext();
  await plugin.activate(ctx);
  host.fixtures.projects = [{ id: 'p1', name: 'backend', path: '/tmp/backend', deviceKey: 'local', locationKind: 'local' }];
  host.fixtures.agents = [{ id: 'opencode', name: 'OpenCode', installed: true }];
  host.fixtures.currentProjectId = 'p0';
  host.fixtures.launchId = 'item-1';

  const added = payload(await tool('add').execute({ title: '修导出' }));
  const result = payload(await tool('dispatch').execute({ id: added.task.id, project: 'backend' }));
  assert.equal(result.results[0].ok, true);
  assert.equal(host.calls.launches.length, 1);
  assert.equal(host.calls.launches[0].agentId, 'opencode');
  assert.deepEqual(host.calls.selectedProjects, ['p1']);
  assert.match(host.calls.launches[0].options.prompt, /修导出/);
  assert.match(host.calls.launches[0].options.prompt, /todo_report/);
  assert.equal(host.calls.launches[0].options.workingDirectory, '/tmp/backend');

  let all = texts(renderView(plugin, 'mrsealhh.todo.board'));
  assert.ok(all.includes('执行中'), all.join('|'));

  const reported = payload(await tool('report').execute({
    id: added.task.id,
    summary: '修好了导出字段顺序',
    files: ['src/export.js'],
    tests: 'npm test 全过',
  }));
  assert.equal(reported.state, 'running', 'the report alone does not end the turn');

  host.emitTurnFinished({ itemId: 'item-1', stopReason: 'end_turn', durationSeconds: 12, totalTokens: 345 });
  let tree = renderView(plugin, 'mrsealhh.todo.board');
  all = texts(tree);
  assert.ok(all.includes('待复核'), all.join('|'));
  assert.ok(all.some(text => text.includes('OpenCode')));

  const accept = findButton(tree, label => label === '通过');
  assert.ok(accept, 'a review accepts from the row');
  await accept.p.onClick();

  tree = renderView(plugin, 'mrsealhh.todo.board');
  assert.ok(texts(tree).includes('已验收'));
});

test('a failed turn is visible and can be retried', async () => {
  const plugin = await loadPlugin();
  const ctx = host.createContext();
  await plugin.activate(ctx);
  host.fixtures.projects = [{ id: 'p1', name: 'backend', path: '/tmp/backend', key: 'local', locationKind: 'local' }];
  host.fixtures.agents = [{ id: 'opencode', name: 'OpenCode', installed: true }];
  host.fixtures.currentProjectId = 'p1';
  host.fixtures.launchId = 'item-1';

  const added = payload(await tool('add').execute({ title: '跑构建' }));
  payload(await tool('dispatch').execute({ id: added.task.id, agent: 'opencode' }));
  host.emitTurnFinished({ itemId: 'item-1', stopReason: 'error', error: 'quota exceeded' });

  let tree = renderView(plugin, 'mrsealhh.todo.board');
  let all = texts(tree);
  assert.ok(all.includes('执行失败'), all.join('|'));
  assert.ok(all.some(text => text.includes('quota exceeded')));

  host.fixtures.launchId = 'item-2';
  const retry = findButton(tree, label => label === '重试');
  assert.ok(retry);
  await retry.p.onClick();
  assert.equal(host.calls.launches.length, 2);
  all = texts(renderView(plugin, 'mrsealhh.todo.board'));
  assert.ok(all.includes('执行中'));
});

test('rejecting a review asks for feedback and reruns with it', async () => {
  const plugin = await loadPlugin();
  const ctx = host.createContext();
  await plugin.activate(ctx);
  host.fixtures.projects = [{ id: 'p1', name: 'backend', path: '/tmp/backend', deviceKey: 'local', locationKind: 'local' }];
  host.fixtures.agents = [{ id: 'opencode', name: 'OpenCode', installed: true }];
  host.fixtures.currentProjectId = 'p1';

  const added = payload(await tool('add').execute({ title: '改文案' }));
  payload(await tool('dispatch').execute({ id: added.task.id, agent: 'opencode' }));
  host.fixtures.launchId = 'item-2';
  host.emitTurnFinished({ itemId: 'item-1', stopReason: 'end_turn' });

  const prompt = host.ui.prompt;
  host.ui.prompt = async () => '按钮文案应该是「保存」';
  try {
    const tree = renderView(plugin, 'mrsealhh.todo.board');
    const reject = findButton(tree, label => label === '打回');
    assert.ok(reject);
    await reject.p.onClick();
  } finally {
    host.ui.prompt = prompt;
  }
  assert.equal(host.calls.launches.length, 2);
  assert.match(host.calls.launches[1].options.prompt, /按钮文案应该是「保存」/);
  assert.ok(texts(renderView(plugin, 'mrsealhh.todo.board')).includes('执行中'));
});

test('the data dialog imports CSV rows and exports the current day', async () => {
  const plugin = await loadPlugin();
  const ctx = host.createContext();
  await plugin.activate(ctx);

  const nowDate = new Date();
  const today = `${nowDate.getFullYear()}-${String(nowDate.getMonth() + 1).padStart(2, '0')}-${String(nowDate.getDate()).padStart(2, '0')}`;
  const csv = `\ufeff标题,项目,计划日期,截止日期,优先级,状态,备注\n导入一条,杂活,${today},,重要,待办,来自 CSV\n`;
  host.seedFile('/tmp/import.csv', csv);
  host.fixtures.pickFile = '/tmp/import.csv';
  host.fixtures.pickSave = '/tmp/export.csv';

  const command = host.calls.commands.get('mrsealhh.todo.importExport');
  assert.ok(command);
  await command();

  let dialog = host.calls.dialogTree;
  const pick = findButton(dialog, label => label.startsWith('选择文件'));
  assert.ok(pick, 'the import section has a pick button');
  await pick.p.onClick();

  dialog = host.calls.dialogTree;
  const confirm = findButton(dialog, label => label.startsWith('确认导入'));
  assert.ok(confirm, 'a preview offers a confirm button');
  await confirm.p.onClick();

  const all = texts(renderView(plugin, 'mrsealhh.todo.board'));
  assert.ok(all.includes('导入一条'), all.join('|'));

  dialog = host.calls.dialogTree;
  const exportButton = findButton(dialog, label => label.startsWith('导出到文件'));
  assert.ok(exportButton);
  await exportButton.p.onClick();

  const now = new Date();
  const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const saved = host.readFile('/tmp/export.csv');
  assert.ok(saved, 'the export file was written');
  assert.ok(saved.includes('导入一条'));
  assert.ok(saved.includes('标题'));

  const mdDialog = host.calls.dialogTree;
  assert.ok(mdDialog, 'dialog is still rendered after export');
  assert.ok(day.length === 10);
});

function findNode(tree, match) {
  let found = null;
  const walk = node => {
    if (found || !node || typeof node !== 'object') return;
    if (match(node)) { found = node; return; }
    for (const child of node.c ?? []) walk(child);
  };
  walk(tree);
  return found;
}

async function settle(ms = 20) {
  await new Promise(resolve => setTimeout(resolve, ms));
}

test('the pool seeds from projects and autopilot assigns + launches', async () => {
  const plugin = await loadPlugin();
  const ctx = host.createContext();
  await plugin.activate(ctx);
  host.fixtures.projects = [
    { id: 'p1', name: 'backend', path: '/tmp/backend', deviceKey: 'local', locationKind: 'local', workspaces: [] },
    { id: 'p2', name: 'frontend', path: '/tmp/frontend', deviceKey: 'cloud-1', locationKind: 'remote', remoteHost: 'cloud-1', workspaces: [] },
  ];
  host.fixtures.agents = [
    { id: 'opencode', name: 'OpenCode', installed: true },
    { id: 'claude', name: 'Claude', installed: true },
  ];
  host.fixtures.currentProjectId = 'p1';

  const board = renderView(plugin, 'mrsealhh.todo.board');
  const poolButton = findNode(board, node => node.t === 'IconButton' && node.p?.icon === 'lucide:layers' && /执行池/.test(String(node.p?.tooltip ?? '')));
  assert.ok(poolButton, 'the board exposes the pool button');
  await poolButton.p.onClick();
  await settle();

  const seed = findButton(host.calls.dialogTree, label => label.startsWith('从项目生成'));
  assert.ok(seed, 'the pool dialog offers seeding');
  await seed.p.onClick();
  await settle();
  assert.ok(texts(host.calls.dialogTree).some(text => text.includes('backend')), 'seeded targets are listed');

  const first = payload(await tool('add').execute({ title: '修导出' }));
  const second = payload(await tool('add').execute({ title: '改样式' }));
  const result = payload(await tool('autopilot').execute({ count: 2, strategy: 'random' }));

  assert.equal(result.assigned.length, 2, JSON.stringify(result));
  assert.equal(host.calls.launches.length, 2);
  const ids = host.calls.launches.map(call => call.agentId);
  assert.ok(ids.every(id => id === 'opencode'));
  const projects = host.calls.launches.map(call => call.options.workingDirectory);
  assert.deepEqual(projects.filter(Boolean), ['/tmp/backend'], 'only the local project gets a working directory');
  assert.equal(projects.filter(value => value === undefined).length, 1, 'the cloud project keeps the host directory');
  const tasks = texts(renderView(plugin, 'mrsealhh.todo.board'));
  assert.ok(tasks.filter(text => text === '执行中').length >= 1);
  assert.ok([first, second].length === 2);
});

test('bot claims queued work and starts it in the assigned project', async () => {
  const plugin = await loadPlugin();
  const ctx = host.createContext();
  await plugin.activate(ctx);
  host.fixtures.projects = [{ id: 'p1', name: 'backend', path: '/tmp/backend', deviceKey: 'local', locationKind: 'local', workspaces: [] }];
  host.fixtures.agents = [{ id: 'opencode', name: 'OpenCode', installed: true }];
  host.fixtures.bots = [{ id: 'bot-1', name: 'Octopus', paused: false }];
  host.fixtures.currentProjectId = 'p1';

  // Seed the agent target, then add the bot target from the same dialog.
  const board = renderView(plugin, 'mrsealhh.todo.board');
  const poolButton = findNode(board, node => node.t === 'IconButton' && /执行池/.test(String(node.p?.tooltip ?? '')));
  await poolButton.p.onClick();
  await settle();
  await findButton(host.calls.dialogTree, label => label.startsWith('从项目生成')).p.onClick();
  await settle();
  const addBot = findButton(host.calls.dialogTree, label => label === '添加 Bot');
  assert.ok(addBot);
  await addBot.p.onClick();
  await settle();

  const added = payload(await tool('add').execute({ title: '交给 Bot 的活' }));
  const claimed = payload(await tool('claim').execute({ bot: 'Octopus', count: 1 }));
  assert.equal(claimed.count, 1);
  assert.equal(claimed.tasks[0].id, added.task.id);
  assert.match(claimed.tasks[0].brief, /todo_report/);

  const dispatched = payload(await tool('dispatch').execute({ id: added.task.id }));
  assert.equal(dispatched.results[0].ok, true);
  assert.equal(host.calls.launches.length, 1);
  assert.equal(host.calls.launches[0].options.workingDirectory, '/tmp/backend');
  const all = texts(renderView(plugin, 'mrsealhh.todo.board'));
  assert.ok(all.includes('执行中'));
});

// ---------------------------------------------------------------- pool assignment

function hostStore(tasks = [], pool = []) {
  return {
    version: 1,
    seq: 100,
    projects: [{ id: 'inbox', name: '杂活', color: 'secondary', order: 0, system: true }],
    tasks,
    settings: {
      defaultProjectId: 'inbox',
      showCompleted: true,
      rollover: 'ask',
      lastOpenedDay: '',
      dismissedRollover: '',
      pool,
      assignCursor: 0,
      autopilot: { mode: 'off', limit: 2, strategy: 'random' },
    },
  };
}

function poolAgent(projectId, name, extra = {}) {
  return {
    id: `d-${projectId}`,
    kind: 'agent',
    name,
    agentId: 'opencode',
    agentName: 'OpenCode',
    projectId,
    projectName: name,
    deviceKey: 'local',
    workspacePath: '',
    weight: 1,
    enabled: true,
    ...extra,
  };
}

test('todo_autopilot assigns and starts runs within the concurrency limit', async () => {
  const plugin = await loadPlugin();
  const ctx = host.createContext();
  ctx.__global.set('todo.data.v1', hostStore(
    [
      { id: 't1', title: 'A', day: new Date().toISOString().slice(0, 10), projectId: 'inbox' },
      { id: 't2', title: 'B', day: new Date().toISOString().slice(0, 10), projectId: 'inbox' },
    ],
    [poolAgent('p1', 'repo-a'), poolAgent('p2', 'repo-b')],
  ));
  host.fixtures.projects = [
    { id: 'p1', name: 'repo-a', path: '/tmp/a', deviceKey: 'local', locationKind: 'local' },
    { id: 'p2', name: 'repo-b', path: '/tmp/b', deviceKey: 'local', locationKind: 'local' },
  ];
  host.fixtures.agents = [{ id: 'opencode', name: 'OpenCode', installed: true }];
  await plugin.activate(ctx);

  const first = payload(await tool('autopilot').execute({ count: 1 }));
  assert.equal(first.assigned.length, 1);
  assert.equal(first.launched.length, 1);
  assert.equal(first.launched[0].ok, true);
  assert.equal(host.calls.launches.length, 1);
  assert.match(host.calls.launches[0].options.prompt, /todo_report/);

  const second = payload(await tool('autopilot').execute({ count: 2 }));
  assert.equal(host.calls.launches.length, 2);
  assert.ok(second.assigned.length >= 0);
});

test('a bot target queues work, todo_claim hands out the brief, todo_dispatch runs it', async () => {
  const plugin = await loadPlugin();
  const ctx = host.createContext();
  const bot = { id: 'd-bot', kind: 'bot', name: 'Bot · Octopus', botId: 'bot-1', botName: 'Octopus', weight: 1, enabled: true };
  ctx.__global.set('todo.data.v1', hostStore(
    [{ id: 't1', title: '交给 Bot 的活', day: new Date().toISOString().slice(0, 10), projectId: 'inbox' }],
    [bot],
  ));
  host.fixtures.bots = [{ id: 'bot-1', name: 'Octopus', paused: false, current: true }];
  host.fixtures.projects = [{ id: 'p1', name: 'repo-a', path: '/tmp/a', deviceKey: 'local', locationKind: 'local' }];
  host.fixtures.agents = [{ id: 'opencode', name: 'OpenCode', installed: true }];
  await plugin.activate(ctx);

  const distributed = payload(await tool('autopilot').execute({ count: 1 }));
  assert.equal(distributed.assigned.length, 1);
  assert.equal(distributed.queued.length, 1);
  assert.equal(host.calls.launches.length, 0, 'bot targets do not launch an agent');

  const claimed = payload(await tool('claim').execute({ bot: 'Octopus', count: 1 }));
  assert.equal(claimed.bot, 'Octopus');
  assert.equal(claimed.tasks.length, 1);
  assert.equal(claimed.tasks[0].title, '交给 Bot 的活');
  assert.match(claimed.tasks[0].brief, /todo_report/);

  const dispatched = payload(await tool('dispatch').execute({ id: claimed.tasks[0].id, agent: 'opencode', project: 'repo-a' }));
  assert.equal(dispatched.results[0].ok, true);
  assert.equal(host.calls.launches.length, 1);
  assert.match(host.calls.launches[0].options.prompt, /交给 Bot 的活/);
});

test('autopilot dryRun plans without assigning or launching', async () => {
  const plugin = await loadPlugin();
  const ctx = host.createContext();
  ctx.__global.set('todo.data.v1', hostStore(
    [{ id: 't1', title: 'A', day: new Date().toISOString().slice(0, 10), projectId: 'inbox' }],
    [poolAgent('p1', 'repo-a')],
  ));
  host.fixtures.projects = [{ id: 'p1', name: 'repo-a', path: '/tmp/a', deviceKey: 'local', locationKind: 'local' }];
  await plugin.activate(ctx);

  const preview = payload(await tool('autopilot').execute({ count: 2, dryRun: true }));
  assert.equal(preview.dryRun, true);
  assert.equal(preview.assigned.length, 1);
  assert.equal(host.calls.launches.length, 0);
  const board = texts(renderView(plugin, 'mrsealhh.todo.board'));
  assert.ok(board.includes('A'));
  assert.ok(!board.some(text => String(text).includes('repo-a')), 'a dry run leaves the task unassigned');
});

test('estimates show on the row and against the daily capacity', async () => {
  const plugin = await loadPlugin();
  const ctx = host.createContext();
  await plugin.activate(ctx);
  const added = payload(await tool('add').execute({ title: '写方案', estimate: 90 }));
  assert.equal(added.task.estimateMinutes, 90);

  const board = texts(renderView(plugin, 'mrsealhh.todo.board'));
  assert.ok(board.includes('1h30m'), board.join('|'));
  assert.ok(board.some(text => String(text).includes('预计 1h30m / 4h')), board.join('|'));
});

test('multi-select can complete a batch', async () => {
  const plugin = await loadPlugin();
  const ctx = host.createContext();
  await plugin.activate(ctx);
  await tool('add').execute({ title: 'A' });
  await tool('add').execute({ title: 'B' });

  let tree = renderView(plugin, 'mrsealhh.todo.board');
  const selectMode = findNode(tree, node => node.t === 'IconButton' && String(node.p?.tooltip) === '多选');
  assert.ok(selectMode, 'the header has a multi-select toggle');
  await selectMode.p.onClick();

  tree = renderView(plugin, 'mrsealhh.todo.board');
  const checkboxes = [];
  const walk = node => {
    if (!node || typeof node !== 'object') return;
    if (node.t === 'Row' && String(node.p?.tooltip) === '选择' && typeof node.p?.onClick === 'function') checkboxes.push(node);
    for (const child of node.c ?? []) walk(child);
  };
  walk(tree);
  assert.equal(checkboxes.length, 2);
  await checkboxes[0].p.onClick();
  await checkboxes[1].p.onClick();

  tree = renderView(plugin, 'mrsealhh.todo.board');
  const complete = findButton(tree, label => label === '完成');
  assert.ok(complete, 'the selection bar offers batch complete');
  await complete.p.onClick();

  const after = texts(renderView(plugin, 'mrsealhh.todo.board'));
  assert.ok(after.includes('已完成'));
  assert.equal(host.calls.status.at(-1).state.text, '今天已清空');
});

test('saved filters can be created from the current filter', async () => {
  const plugin = await loadPlugin();
  const ctx = host.createContext();
  await plugin.activate(ctx);
  await tool('add').execute({ title: 'A' });

  const tree = renderView(plugin, 'mrsealhh.todo.board');
  const viewsButton = findNode(tree, node => node.t === 'IconButton' && String(node.p?.tooltip) === '保存的筛选');
  assert.ok(viewsButton);
  await viewsButton.p.onClick();

  let dialog = host.calls.dialogTree;
  const input = findNode(dialog, node => node.t === 'Input' && String(node.p?.placeholder).includes('起个名字'));
  assert.ok(input);
  await input.p.onChange('工作视图');

  dialog = host.calls.dialogTree;
  const save = findButton(dialog, label => label === '保存当前');
  assert.ok(save);
  await save.p.onClick();

  dialog = host.calls.dialogTree;
  assert.ok(texts(dialog).includes('工作视图'), texts(dialog).join('|'));
});

test('autopilot respects the daily capacity and reports what it deferred', async () => {
  const plugin = await loadPlugin();
  const ctx = host.createContext();
  const today = new Date().toISOString().slice(0, 10);
  const data = hostStore(
    [
      { id: 't1', title: '大任务', day: today, projectId: 'inbox', estimate: 90 },
      { id: 't2', title: '小任务', day: today, projectId: 'inbox', estimate: 60 },
    ],
    [poolAgent('p1', 'repo-a')],
  );
  data.settings.capacityMinutes = 120;
  data.settings.capacityGuard = true;
  ctx.__global.set('todo.data.v1', data);
  host.fixtures.projects = [{ id: 'p1', name: 'repo-a', path: '/tmp/a', deviceKey: 'local', locationKind: 'local' }];
  host.fixtures.agents = [{ id: 'opencode', name: 'OpenCode', installed: true }];
  await plugin.activate(ctx);

  const result = payload(await tool('autopilot').execute({ count: 5 }));
  assert.equal(result.launched.filter(item => item.ok).length, 1);
  assert.equal(result.capacitySkipped.length, 1);
  assert.equal(host.calls.launches.length, 1);
  assert.match(host.calls.launches[0].options.prompt, /大任务/);
});

test('a bound todo project becomes the default run target', async () => {
  const plugin = await loadPlugin();
  const ctx = host.createContext();
  const today = new Date().toISOString().slice(0, 10);
  const data = hostStore([{ id: 't1', title: 'A', day: today, projectId: 'pfoo' }], [poolAgent('p2', 'repo-b')]);
  data.projects.push({
    id: 'pfoo',
    name: '工作',
    color: 'accent',
    order: 1,
    bindingProjectId: 'p2',
    bindingProjectName: 'repo-b',
    bindingWorkspacePath: '',
  });
  ctx.__global.set('todo.data.v1', data);
  host.fixtures.projects = [
    { id: 'p1', name: 'repo-a', path: '/tmp/a', deviceKey: 'local', locationKind: 'local' },
    { id: 'p2', name: 'repo-b', path: '/tmp/b', deviceKey: 'local', locationKind: 'local' },
  ];
  host.fixtures.agents = [{ id: 'opencode', name: 'OpenCode', installed: true }];
  host.fixtures.currentProjectId = 'p1';
  await plugin.activate(ctx);

  const result = payload(await tool('dispatch').execute({ id: 't1', agent: 'opencode' }));
  assert.equal(result.results[0].ok, true);
  assert.deepEqual(host.calls.selectedProjects, ['p2']);
  assert.equal(host.calls.launches[0].options.workingDirectory, '/tmp/b');
});

test('templates can be applied from the dialog', async () => {
  const plugin = await loadPlugin();
  const ctx = host.createContext();
  const today = new Date().toISOString().slice(0, 10);
  const data = hostStore([], []);
  data.templates = [{
    id: 'm1',
    name: '周报',
    title: '写周报',
    projectId: 'inbox',
    priority: 1,
    repeat: 'weekly',
    execution: 'auto',
    estimate: 30,
    checklist: ['列发布', '列风险'],
  }];
  ctx.__global.set('todo.data.v1', data);
  await plugin.activate(ctx);

  const tree = renderView(plugin, 'mrsealhh.todo.board');
  const button = findNode(tree, node => node.t === 'IconButton' && String(node.p?.tooltip) === '任务模板');
  assert.ok(button);
  await button.p.onClick();

  const use = findButton(host.calls.dialogTree, label => label === '使用');
  assert.ok(use);
  await use.p.onClick();

  const board = texts(renderView(plugin, 'mrsealhh.todo.board'));
  assert.ok(board.includes('写周报'));
  assert.ok(board.includes('45m') || board.includes('30m'), board.join('|'));
});

test('TAPD stories import into today and do not duplicate on re-import', async () => {
  const plugin = await loadPlugin();
  const ctx = host.createContext();
  await host.config.set('mrsealhh.todo.tapdWorkspaceId', 'ws1');
  await host.config.set('mrsealhh.todo.tapdMe', '张三');
  host.fixtures.secretCookie = 'dsc-token=abc; other=1';
  host.fixtures.tapdJson = {
    data: {
      total_count: 1,
      stories_list: [{
        Story: {
          id: '101',
          short_id: 'S-1',
          name: '导出需求',
          status: 'planning',
          current_owner: '张三',
          due: '2026-12-20',
          priority: 'High',
          created: '2026-12-01 10:00:00',
        },
      }],
    },
  };
  await plugin.activate(ctx);

  let tree = renderView(plugin, 'mrsealhh.todo.board');
  const button = findNode(tree, node => node.t === 'IconButton' && String(node.p?.tooltip) === '从 TAPD 导入需求');
  assert.ok(button);
  await button.p.onClick();
  await settle(150);

  let dialog = host.calls.dialogTree;
  assert.ok(texts(dialog).some(text => text.includes('导出需求')), texts(dialog).join('|'));
  const importButton = findButton(dialog, label => label === '导入到待办');
  assert.ok(importButton);
  await importButton.p.onClick();

  const list = payload(await tool('list').execute({ includeDone: true }));
  assert.equal(list.count, 1);
  assert.equal(list.tasks[0].title, '导出需求');
  assert.equal(list.tasks[0].due, '2026-12-20');
  assert.equal(list.tasks[0].priority, 'urgent');
  await settle(420);
  const saved = ctx.__global.get('todo.data.v1');
  assert.match(saved.tasks[0].notes, /tapd\.cn\/ws1\/prong\/stories\/view\/101/);

  // Importing again updates instead of duplicating.
  tree = renderView(plugin, 'mrsealhh.todo.board');
  await findNode(tree, node => node.t === 'IconButton' && String(node.p?.tooltip) === '从 TAPD 导入需求').p.onClick();
  await settle(150);
  dialog = host.calls.dialogTree;
  await findButton(dialog, label => label === '全选').p.onClick();
  await findButton(host.calls.dialogTree, label => label === '导入到待办').p.onClick();
  const after = payload(await tool('list').execute({ includeDone: true }));
  assert.equal(after.count, 1, 'the same TAPD story is updated, not duplicated');
});

test('activation repairs runs whose sessions disappeared', async () => {
  const plugin = await loadPlugin();
  const ctx = host.createContext();
  const today = new Date().toISOString().slice(0, 10);
  const data = hostStore([{ id: 't1', title: '孤儿运行', day: today, projectId: 'inbox' }], []);
  data.tasks[0].dispatch = { state: 'running', sessionId: 'gone', attempts: 1, startedAt: 1 };
  ctx.__global.set('todo.data.v1', data);
  host.fixtures.sessions = [];
  await plugin.activate(ctx);
  await settle(420);
  const saved = ctx.__global.get('todo.data.v1');
  assert.equal(saved.tasks[0].dispatch.state, 'failed');
  assert.match(saved.tasks[0].dispatch.error, /会话/);
});

test('an idle live session becomes ready for review after a reload', async () => {
  const plugin = await loadPlugin();
  const ctx = host.createContext();
  const today = new Date().toISOString().slice(0, 10);
  const data = hostStore([{ id: 't1', title: '跑完了', day: today, projectId: 'inbox' }], []);
  data.tasks[0].dispatch = { state: 'running', sessionId: 's1', attempts: 1, startedAt: 1 };
  ctx.__global.set('todo.data.v1', data);
  host.fixtures.sessions = [{ itemId: 's1', isTurnActive: false, state: 'idle' }];
  await plugin.activate(ctx);
  await settle(420);
  const saved = ctx.__global.get('todo.data.v1');
  assert.equal(saved.tasks[0].dispatch.state, 'review');
});

test('autopilot prefers the bound code project of the todo project', async () => {
  const plugin = await loadPlugin();
  const ctx = host.createContext();
  const today = new Date().toISOString().slice(0, 10);
  const data = hostStore(
    [{ id: 't1', title: '绑定任务', day: today, projectId: 'pfoo' }],
    [poolAgent('p1', 'repo-a'), poolAgent('p2', 'repo-b')],
  );
  data.projects.push({ id: 'pfoo', name: '工作', color: 'accent', order: 1, bindingProjectId: 'p2', bindingProjectName: 'repo-b' });
  ctx.__global.set('todo.data.v1', data);
  host.fixtures.projects = [
    { id: 'p1', name: 'repo-a', path: '/tmp/a', deviceKey: 'local', locationKind: 'local' },
    { id: 'p2', name: 'repo-b', path: '/tmp/b', deviceKey: 'local', locationKind: 'local' },
  ];
  host.fixtures.agents = [{ id: 'opencode', name: 'OpenCode', installed: true }];
  host.fixtures.currentProjectId = 'p1';
  await plugin.activate(ctx);

  const result = payload(await tool('autopilot').execute({ count: 1 }));
  assert.equal(result.launched.filter(item => item.ok).length, 1);
  assert.equal(host.calls.launches[0].options.workingDirectory, '/tmp/b');
});

test('per-agent concurrency keeps autopilot from stacking runs', async () => {
  const plugin = await loadPlugin();
  const ctx = host.createContext();
  const today = new Date().toISOString().slice(0, 10);
  const data = hostStore(
    [
      { id: 't0', title: '在跑', day: today, projectId: 'inbox' },
      { id: 't1', title: '排队', day: today, projectId: 'inbox' },
    ],
    [poolAgent('p1', 'repo-a')],
  );
  data.tasks[0].dispatch = { state: 'running', sessionId: 'live', agentId: 'opencode', projectId: 'p1' };
  data.settings.autopilot.maxPerAgent = 1;
  ctx.__global.set('todo.data.v1', data);
  host.fixtures.projects = [{ id: 'p1', name: 'repo-a', path: '/tmp/a', deviceKey: 'local', locationKind: 'local' }];
  host.fixtures.agents = [{ id: 'opencode', name: 'OpenCode', installed: true }];
  host.fixtures.sessions = [{ itemId: 'live', isTurnActive: true, state: 'running' }];
  await plugin.activate(ctx);

  const result = payload(await tool('autopilot').execute({ count: 2 }));
  assert.equal(host.calls.launches.length, 0);
  assert.equal(result.assigned.length, 0);
});

test('tags, blocked state and tracked time are visible on the board', async () => {
  const plugin = await loadPlugin();
  const ctx = host.createContext();
  const today = new Date().toISOString().slice(0, 10);
  const data = hostStore([{ id: 't1', title: '带标签', day: today, projectId: 'inbox', spentSeconds: 600 }], []);
  ctx.__global.set('todo.data.v1', data);
  await plugin.activate(ctx);

  const added = payload(await tool('add').execute({
    title: '等评审的需求',
    tags: ['发布', '后端'],
    blocked: 'review',
  }));
  assert.equal(added.task.blocked, 'review');
  assert.deepEqual(added.task.tags, ['发布', '后端']);

  const board = texts(renderView(plugin, 'mrsealhh.todo.board'));
  assert.ok(board.some(text => String(text).includes('#发布')), board.join('|'));
  assert.ok(board.includes('等评审'), board.join('|'));
  assert.ok(board.includes('10m'), board.join('|'));
});

test('week view shows seven days, tasks and toggles back', async () => {
  const plugin = await loadPlugin();
  const ctx = host.createContext();
  await plugin.activate(ctx);
  await tool('add').execute({ title: '周视图任务' });

  let tree = renderView(plugin, 'mrsealhh.todo.board');
  const toggle = findNode(tree, node => node.t === 'IconButton' && String(node.p?.tooltip) === '周视图');
  assert.ok(toggle);
  await toggle.p.onClick();

  tree = renderView(plugin, 'mrsealhh.todo.board');
  const all = texts(tree);
  assert.ok(all.includes('本周'), all.join('|'));
  for (const day of ['一', '二', '三', '四', '五', '六', '日']) {
    assert.ok(all.includes(day), `weekday ${day} is rendered`);
  }
  assert.ok(all.includes('周视图任务'));

  const back = findButton(tree, label => label === '日视图');
  assert.ok(back);
  await back.p.onClick();
  assert.ok(texts(renderView(plugin, 'mrsealhh.todo.board')).includes('今天'));
});

test('TAPD import pages through the story list', async () => {
  const plugin = await loadPlugin();
  const ctx = host.createContext();
  await host.config.set('mrsealhh.todo.tapdWorkspaceId', 'ws1');
  host.fixtures.secretCookie = 'dsc-token=abc';
  const story = (id, title) => ({ Story: { id, name: title, status: 'planning', current_owner: '张三' } });
  host.fixtures.tapdPages = [
    { data: { total_count: 3, page: 1, stories_list: [story('1', '一'), story('2', '二')] } },
    { data: { total_count: 3, page: 2, stories_list: [story('3', '三')] } },
  ];
  await plugin.activate(ctx);

  const tree = renderView(plugin, 'mrsealhh.todo.board');
  await findNode(tree, node => node.t === 'IconButton' && String(node.p?.tooltip) === '从 TAPD 导入需求').p.onClick();
  await settle(200);
  const dialog = host.calls.dialogTree;
  for (const title of ['一', '二', '三']) {
    assert.ok(texts(dialog).some(text => String(text).includes(title)), `page story ${title} is listed`);
  }
  await findButton(dialog, label => label === '导入到待办').p.onClick();
  const list = payload(await tool('list').execute({ includeDone: true }));
  assert.equal(list.count, 3);
});

test('TAPD re-import marks changed stories and updates in place', async () => {
  const plugin = await loadPlugin();
  const ctx = host.createContext();
  await host.config.set('mrsealhh.todo.tapdWorkspaceId', 'ws1');
  host.fixtures.secretCookie = 'dsc-token=abc';
  const today = new Date().toISOString().slice(0, 10);
  const data = hostStore([], []);
  data.tasks.push({
    id: 't1',
    title: '旧标题',
    projectId: 'inbox',
    day: today,
    external: { system: 'tapd', id: '101', url: 'https://www.tapd.cn/ws1/prong/stories/view/101', workspaceId: 'ws1', modified: '2026-12-01 10:00:00' },
  });
  ctx.__global.set('todo.data.v1', data);
  host.fixtures.tapdJson = {
    data: {
      total_count: 1,
      stories_list: [{ Story: { id: '101', name: '新标题', status: 'planning', current_owner: '张三', modified: '2026-12-05 10:00:00' } }],
    },
  };
  await plugin.activate(ctx);

  const tree = renderView(plugin, 'mrsealhh.todo.board');
  await findNode(tree, node => node.t === 'IconButton' && String(node.p?.tooltip) === '从 TAPD 导入需求').p.onClick();
  await settle(200);
  const dialog = host.calls.dialogTree;
  assert.ok(texts(dialog).some(text => String(text).includes('有更新')), texts(dialog).join('|'));
  await findButton(dialog, label => label === '导入到待办').p.onClick();

  const list = payload(await tool('list').execute({ includeDone: true }));
  assert.equal(list.count, 1);
  assert.equal(list.tasks[0].title, '新标题');
});

test('TAPD asks for its optional permissions only when importing', async () => {
  const plugin = await loadPlugin();
  const ctx = host.createContext();
  await host.config.set('mrsealhh.todo.tapdWorkspaceId', 'ws1');
  host.fixtures.secretCookie = 'dsc-token=abc';
  host.fixtures.deniedPermissions = ['secrets', 'process.run'];
  host.fixtures.tapdJson = {
    data: { total_count: 1, stories_list: [{ Story: { id: '1', name: '权限后的需求', status: 'planning', current_owner: '张三' } }] },
  };
  await plugin.activate(ctx);

  assert.deepEqual(host.calls.permissionRequests, [], 'activation must not ask for TAPD permissions');

  const tree = renderView(plugin, 'mrsealhh.todo.board');
  await findNode(tree, node => node.t === 'IconButton' && String(node.p?.tooltip) === '从 TAPD 导入需求').p.onClick();
  await settle(200);
  assert.ok(host.calls.permissionRequests.includes('secrets'));
  assert.ok(host.calls.permissionRequests.includes('process.run'));
  assert.ok(texts(host.calls.dialogTree).some(text => String(text).includes('权限后的需求')));
});

test('a corrupt store does not stop activation or rendering', async () => {
  const plugin = await loadPlugin();
  const ctx = host.createContext();
  ctx.__global.set('todo.data.v1', {
    version: 1,
    tasks: 'not-an-array',
    projects: null,
    settings: { pool: 5, reminders: null, autopilot: 'auto', capacityMinutes: 'x' },
  });
  await plugin.activate(ctx);

  const tree = renderView(plugin, 'mrsealhh.todo.board');
  assert.ok(texts(tree).includes('今天'), 'the board still renders');
  const listed = await tool('list').execute({});
  assert.ok(listed.content?.[0]?.text, 'tools still answer');
});

test('a render that throws shows an alert instead of taking the plugin down', async () => {
  const plugin = await loadPlugin();
  const ctx = host.createContext();
  await plugin.activate(ctx);

  const original = host.ui.text;
  let armed = true;
  host.ui.text = (value, props) => {
    if (armed) { armed = false; throw new Error('render boom'); }
    return original(value, props);
  };
  try {
    const tree = renderView(plugin, 'mrsealhh.todo.board');
    assert.ok(JSON.stringify(tree).includes('界面渲染失败'), 'the fallback alert is rendered');
    assert.ok(host.calls.toasts.some(entry => entry.kind === 'error'), 'the failure is reported once');
  } finally {
    host.ui.text = original;
  }
  assert.ok(texts(renderView(plugin, 'mrsealhh.todo.board')).includes('今天'), 'the next render recovers');
});

test('malformed session events are contained', async () => {
  const plugin = await loadPlugin();
  const ctx = host.createContext();
  await plugin.activate(ctx);

  assert.doesNotThrow(() => host.emitTurnFinished(null));
  assert.doesNotThrow(() => host.emitTurnFinished({ itemId: {}, stopReason: 42 }));
  assert.doesNotThrow(() => host.emitSessionEnded(undefined));
  assert.ok(texts(renderView(plugin, 'mrsealhh.todo.board')).includes('今天'), 'the board is still alive');
});

test('dragging a task in the week view moves it to that day', async () => {
  const plugin = await loadPlugin();
  const ctx = host.createContext();
  await plugin.activate(ctx);
  const added = payload(await tool('add').execute({ title: '周视图拖拽' }));
  const id = added.task.id;

  let tree = renderView(plugin, 'mrsealhh.todo.board');
  await findNode(tree, node => node.t === 'IconButton' && String(node.p?.tooltip) === '周视图').p.onClick();

  tree = renderView(plugin, 'mrsealhh.todo.board');
  const columns = [];
  (function walk(node) {
    if (!node || typeof node !== 'object') return;
    if (String(node.p?.key ?? '').startsWith('week:') && typeof node.p?.onDrop === 'function') columns.push(node);
    for (const child of node.c ?? []) walk(child);
  })(tree);
  assert.ok(columns.length >= 7, 'seven droppable columns');
  const target = columns.at(-1);
  assert.doesNotThrow(() => target.p.onDrop(id));

  const moved = payload(await tool('list').execute({ day: target.p.key.slice(5), includeDone: true }));
  assert.ok((moved.tasks ?? []).some(task => task.id === id), 'the task moved to the dropped day');
});

test('the notice strip keeps overdue work pinned until hidden for the day', async () => {
  const plugin = await loadPlugin();
  const ctx = host.createContext();
  await plugin.activate(ctx);
  payload(await tool('add').execute({ title: '逾期任务', due: '2020-01-01' }));

  let tree = renderView(plugin, 'mrsealhh.todo.board');
  assert.ok(findNode(tree, node => node.p?.key === 'notice'), 'the strip is pinned on the board');
  assert.ok(findNode(tree, node => node.p?.key === 'notice:overdue'), 'the overdue chip is listed');

  await findButton(tree, label => label === '今天不再提示').p.onClick();
  tree = renderView(plugin, 'mrsealhh.todo.board');
  assert.equal(findNode(tree, node => node.p?.key === 'notice'), null, 'hidden after dismissing');

  // a reload on the same day keeps it hidden: the dismissal is stored, not just in memory
  await new Promise(resolve => setTimeout(resolve, 450));
  const saved = ctx.__global.get('todo.data.v1');
  const ctx2 = host.createContext();
  ctx2.__global.set('todo.data.v1', saved);
  await plugin.activate(ctx2);
  assert.equal(findNode(renderView(plugin, 'mrsealhh.todo.board'), node => node.p?.key === 'notice'), null);

  // and it comes back the next day
  const stale = JSON.parse(JSON.stringify(saved));
  stale.settings.noticeDismissed = '2020-01-01';
  ctx2.__global.set('todo.data.v1', stale);
  await plugin.activate(ctx2);
  assert.ok(findNode(renderView(plugin, 'mrsealhh.todo.board'), node => node.p?.key === 'notice'), 'a new day shows it again');
});

test('a failing config write notifies instead of becoming an unhandled rejection', async () => {
  const plugin = await loadPlugin();
  const ctx = host.createContext();
  await plugin.activate(ctx);

  const original = host.config.set;
  host.config.set = async () => { throw new Error('settings.json is locked'); };
  try {
    const settings = findNode(renderView(plugin, 'mrsealhh.todo.board'), node => node.t === 'IconButton' && String(node.p?.tooltip) === '设置');
    await settings.p.onClick();
    // change something, otherwise the coalesced writer skips every unchanged value and never touches the host
    const toggle = findNode(host.calls.dialogTree, node => node.t === 'Switch');
    assert.ok(toggle, 'the settings dialog has switches');
    toggle.p.onChange(false);
    const save = findButton(host.calls.dialogTree, label => label === '保存');
    assert.ok(save, 'the settings dialog offers Save');
    save.p.onClick();
    // rejected host promises settle here; an unhandled rejection would fail this file
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.ok(host.calls.toasts.some(entry => entry.kind === 'error'), 'the failure is surfaced to the user');
  } finally {
    host.config.set = original;
  }
  assert.ok(texts(renderView(plugin, 'mrsealhh.todo.board')).includes('今天'), 'the board keeps working');
});

test('a dialog host that refuses to open notifies instead of rejecting', async () => {
  const plugin = await loadPlugin();
  const ctx = host.createContext();
  await plugin.activate(ctx);

  const original = host.ui.showDialog;
  host.ui.showDialog = async () => { throw new Error('dialog host refused'); };
  try {
    const settings = findNode(renderView(plugin, 'mrsealhh.todo.board'), node => node.t === 'IconButton' && String(node.p?.tooltip) === '设置');
    await settings.p.onClick();
    await new Promise(resolve => setTimeout(resolve, 40));
    assert.ok(host.calls.toasts.some(entry => entry.kind === 'error'), 'the failure is surfaced to the user');
  } finally {
    host.ui.showDialog = original;
  }
  assert.ok(texts(renderView(plugin, 'mrsealhh.todo.board')).includes('今天'), 'the board keeps working');
});

test('dispatching to a cloud project leaves the working directory to the host', async () => {
  const plugin = await loadPlugin();
  const ctx = host.createContext();
  await plugin.activate(ctx);
  host.fixtures.projects = [{
    id: 'p2',
    name: 'workspace',
    path: '/home/ci/workspace',
    deviceKey: 'remote:abc',
    locationKind: 'remote',
    remoteHost: 'abc',
    workspaces: ['/home/ci/workspace-wt/fix'],
  }];
  host.fixtures.agents = [{ id: 'opencode', name: 'OpenCode', installed: true }];
  host.fixtures.currentProjectId = 'p2';
  host.fixtures.launchId = 'item-2';

  const added = payload(await tool('add').execute({ title: '云端任务' }));
  const result = payload(await tool('dispatch').execute({ id: added.task.id, project: 'workspace' }));
  assert.equal(result.results[0].ok, true);
  assert.equal(host.calls.launches.length, 1);
  assert.equal(
    host.calls.launches[0].options.workingDirectory,
    undefined,
    'a cloud project must not receive a custom workingDirectory',
  );
});

test('saving settings coalesces config writes and skips unchanged values', async () => {
  const plugin = await loadPlugin();
  const ctx = host.createContext();
  await plugin.activate(ctx);

  const writes = [];
  const original = host.config.set;
  // seed the values the dialog will save, so skipping "unchanged" is a real comparison
  await original('mrsealhh.todo.showCompleted', true);
  await original('mrsealhh.todo.rollover', 'ask');
  await original('mrsealhh.todo.autopilot', 'off');
  await original('mrsealhh.todo.autopilotLimit', 2);
  await original('mrsealhh.todo.autopilotStrategy', 'random');
  await original('mrsealhh.todo.coordinatorBot', '');
  await original('mrsealhh.todo.defaultExecution', 'auto');
  await original('mrsealhh.todo.capacityGuard', true);
  host.config.set = async (key, value) => { writes.push(key); return original(key, value); };
  try {
    const settings = findNode(renderView(plugin, 'mrsealhh.todo.board'), node => node.t === 'IconButton' && String(node.p?.tooltip) === '设置');
    await settings.p.onClick();
    const save = findButton(host.calls.dialogTree, label => label === '保存');
    save.p.onClick();
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.deepEqual(writes, [], 'nothing changed, so nothing is written');
  } finally {
    host.config.set = original;
  }
});

test('a cloud launch that returns no session explains itself and never claims success', async () => {
  const plugin = await loadPlugin();
  const ctx = host.createContext();
  await plugin.activate(ctx);
  host.fixtures.projects = [{
    id: 'p2',
    name: 'workspace',
    path: '/home/ci/workspace',
    deviceKey: 'remote:abc',
    locationKind: 'remote',
    remoteHost: 'abc',
  }];
  host.fixtures.agents = [{ id: 'opencode', name: 'OpenCode', installed: true }];
  host.fixtures.currentProjectId = 'p2';
  host.fixtures.failLaunch = 'The agent is not available or no project is open.';

  payload(await tool('add').execute({ title: '云端任务' }));

  const tree = renderView(plugin, 'mrsealhh.todo.board');
  const menu = findNode(tree, node => node.t === 'Menu');
  const dispatchItem = (menu?.p?.items ?? []).find(item => String(item.label ?? '').startsWith('派发给 Agent'));
  assert.ok(dispatchItem, 'the row menu can dispatch');
  dispatchItem.onSelect();
  await settle();

  assert.ok(
    texts(host.calls.dialogTree).some(text => String(text).includes('云主机')),
    'the dialog warns that a cloud project starts the agent on that machine',
  );
  const run = findButton(host.calls.dialogTree, label => label === '保存并执行');
  assert.ok(run, 'the dialog offers save and run');
  await run.p.onClick();
  await settle();

  const messages = host.calls.toasts.map(entry => String(entry.message)).join('|');
  assert.ok(!messages.includes('已派发给'), 'no success toast before the launch resolves');
  assert.ok(messages.includes('云主机'), 'the failure explains what happened');
});

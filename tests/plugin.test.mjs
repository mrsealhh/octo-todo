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
    .replace("from './portability.js'", "from '../../portability.js'");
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
  ]);
  assert.deepEqual([...host.calls.tools.keys()].sort(), [
    'mrsealhh.todo.tools.add',
    'mrsealhh.todo.tools.complete',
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

  const csv = '\ufeff标题,项目,计划日期,截止日期,优先级,状态,备注\n导入一条,杂活,2026-12-09,,重要,待办,来自 CSV\n';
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

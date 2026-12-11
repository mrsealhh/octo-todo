// TAPD story import: one dialog, read-only. Deps are injected so the host APIs and the board stay in main.js.

import {
  STORY_LIST_PATH,
  TAPD_HOST,
  buildStoryListBody,
  dscTokenOf,
  parseStoryList,
  storyNote,
  storyUrl,
} from './tapd.js';
import { parseFlexibleDate } from './portability.js';

export async function readTapdCredentials(deps) {
  const { secrets, config, keys } = deps;
  let cookie = '';
  try {
    cookie = String((await secrets.get('tapd_cookie')) ?? '');
  } catch {
    cookie = '';
  }
  return {
    cookie,
    workspaceId: String(config.get(keys.tapdWorkspaceId) ?? '').trim(),
    me: String(config.get(keys.tapdMe) ?? '').trim(),
  };
}

export async function tapdFetchStories(deps, { workspaceId, cookie, me, maxPages = 4 }) {
  const { t, ctx, fs, proc } = deps;
  if (!workspaceId) throw new Error(t('缺少 TAPD 项目 ID', 'TAPD workspace id is missing'));
  if (!cookie) throw new Error(t('缺少 TAPD Cookie', 'TAPD cookie is missing'));
  let items = [];
  let total = 0;
  let pages = 0;
  const seen = new Set();
  for (let page = 1; page <= maxPages; page += 1) {
    const result = await tapdFetchStoryPage(deps, { workspaceId, cookie, me, page });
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

async function tapdFetchStoryPage(deps, { workspaceId, cookie, me, page }) {
  const { t, ctx, fs, proc } = deps;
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

export function importTapdStories(deps, stories, options = {}) {
  const { t, store, taskByExternal, addTask, updateTask, effectiveDay } = deps;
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

export function isTapdStoryChanged(story, task) {
  if (!task || !story?.modified) return false;
  const previous = String(task.external?.modified ?? '');
  if (!previous) return false;
  return String(story.modified) > previous;
}

export async function ensureTapdAccess(deps) {
  const { t, permissions, keys } = deps;
  const needed = [
    ['secrets', t('TAPD Cookie 需要保存在系统钥匙串', 'TAPD cookies need the system keychain')],
    ['process.run', t('TAPD 请求需要用 curl 发送', 'TAPD requests are sent with curl')],
  ];
  for (const [key, reason] of needed) {
    if (permissions.has(key)) continue;
    const granted = await permissions.request(key, reason);
    if (!granted) throw new Error(t(`没有授权 ${key}，无法导入 TAPD`, `${key} was not granted; TAPD import cannot run`));
  }
}

export async function openTapdImportDialog(deps) {
  const {
    ui, t, store, uiState, config, secrets, fs, proc, ctx, permissions, keys,
    taskByExternal, addTask, updateTask, commit, projectOptions, defaultProjectId, effectiveDay,
    reportError = () => {},
  } = deps;
  const credentials = await readTapdCredentials(deps);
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
      await ensureTapdAccess(deps);
      const result = await tapdFetchStories(deps, { workspaceId: draft.workspaceId, cookie: draft.cookie, me: draft.me });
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
      await config.set(keys.tapdWorkspaceId, workspaceId);
      await config.set(keys.tapdMe, String(draft.me ?? '').trim());
      await secrets.set('tapd_cookie', cookie);
    } catch (error) {
      draft.error = t(`保存失败：${error?.message ?? error}`, `Could not save: ${error?.message ?? error}`);
      redraw();
      return;
    }
    draft.editing = false;
    await load();
  };

  const openDialog = options => ui.showDialog({
    ...options,
    render: args => {
      try {
        return options.render(args);
      } catch (error) {
        reportError('TAPD import', error);
        return ui.column({ gap: 0.9, padding: 1 }, [
          ui.alert({
            kind: 'danger',
            title: t('这个对话框没能打开', 'This dialog failed to render'),
            description: String(error?.message ?? error),
          }),
          ui.row({ gap: 0.5, align: 'center' }, [
            ui.row({ grow: 1 }),
            ui.button({ label: t('关闭', 'Close'), size: 'md', onClick: () => args?.close?.(false) }),
          ]),
        ]);
      }
    },
  });

  void openDialog({
    title: t('从 TAPD 导入需求', 'Import TAPD stories'),
    size: 'lg',
    render: ({ close, invalidate }) => {
      redraw = invalidate;
      if (!draft.editing && !draft.loaded && !draft.attempted && draft.cookie && draft.workspaceId) {
        draft.attempted = true;
        setTimeout(() => { load().catch(error => reportError('TAPD load', error)); }, 30);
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
          padding: [0.5, 0.5],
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
            ui.button({ label: t('取消', 'Cancel'), size: 'md', onClick: () => close(false) }),
            ui.button({
              label: t('保存并拉取', 'Save and fetch'),
              size: 'md',
              variant: 'primary',
              icon: 'lucide:download',
              onClick: () => saveCredentials().catch(error => reportError('TAPD save', error)),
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
            ui.button({ label: t('重新拉取', 'Reload'), size: 'sm', variant: 'ghost', icon: 'lucide:refresh-cw', loading: draft.loading, onClick: () => load().catch(error => reportError('TAPD load', error)) }),
          ]),
          draft.error ? ui.alert({ kind: 'warning', title: draft.error }) : null,
          ui.row({ gap: 0.75, align: 'end', wrap: false }, [
            ui.select({
              label: t('导入到待办项目', 'Todo project'),
              options: projectOptions(),
              value: draft.projectId,
              grow: 1,
              onChange: value => { draft.projectId = value; },
            }),
            ui.switch({
              label: t('只看未导入/有更新', 'Only new or changed'),
              value: draft.onlyChanged,
              onChange: value => { draft.onlyChanged = value === true; invalidate(); },
            }),
            ui.button({
              label: t('全选', 'Select all'),
              size: 'md',
              variant: 'ghost',
              disabled: !visibleStories.length,
              onClick: () => { draft.selected = visibleStories.map(story => story.id); invalidate(); },
            }),
          ]),
          ui.scroll({ direction: 'vertical', grow: 1 }, ui.column({ gap: 0.35 }, storyRows.length
            ? storyRows
            : [ui.text(draft.loading ? t('拉取中…', 'Fetching…') : t('点「重新拉取」获取分配给你的需求。', 'Reload to fetch stories assigned to you.'), { variant: 'caption', color: 'muted' })])),
          ui.row({ gap: 0.5, align: 'center' }, [
            ui.text(t(`已选 ${draft.selected.length} 项`, `${draft.selected.length} selected`), { variant: 'caption', color: 'muted', grow: 1 }),
            ui.button({ label: t('关闭', 'Close'), size: 'md', onClick: () => close(false) }),
            ui.button({
              label: t('导入到待办', 'Import'),
              size: 'md',
              variant: 'primary',
              icon: 'lucide:download',
              disabled: draft.selected.length === 0,
              onClick: () => {
                const chosen = draft.stories.filter(story => draft.selected.includes(story.id));
                const result = importTapdStories(deps, chosen, { workspaceId: draft.workspaceId, projectId: draft.projectId });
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

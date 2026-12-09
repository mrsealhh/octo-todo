// TAPD web API (stories assigned to me) — a small, host-free module.
// The endpoints mirror the TAPD web client; the plugin asks for stories only and never writes back.

export const TAPD_HOST = 'https://www.tapd.cn';
export const STORY_LIST_PATH = '/api/entity/stories/stories_list';

export const STORY_STATUS = {
  planning: '规划中',
  progressing: '开发中',
  developed: '已开发',
  testing: '测试中',
  done: '已完成',
  resolved: '已实现',
  rejected: '已拒绝',
  postponed: '已延期',
  suspended: '已暂停',
};

/** The TAPD web API wants the dsc-token from the cookie in the body too. */
export function dscTokenOf(cookie) {
  const match = /(?:^|;\s*)dsc-token=([^;]+)/i.exec(String(cookie ?? ''));
  return match ? decodeURIComponent(match[1].trim()) : '';
}

export function buildStoryListBody({ workspaceId, page = 1, perpage = 50, dscToken = '' }) {
  const body = { workspace_id: String(workspaceId), page, perpage };
  if (dscToken) body.dsc_token = dscToken;
  return body;
}

function pickStory(raw) {
  if (!raw || typeof raw !== 'object') return null;
  return raw.Story ?? raw.story ?? raw;
}

function statusLabel(status) {
  const key = String(status ?? '').trim();
  return STORY_STATUS[key] ?? key;
}

/** TAPD priorities are High/Middle/Low or numbers; the board has 0/1/2. */
export function priorityOf(value) {
  const text = String(value ?? '').trim().toLowerCase();
  if (/^(high|urgent|p0|p1|1|紧急|高)$/.test(text)) return 2;
  if (/^(middle|medium|normal|p2|2|重要|中)$/.test(text)) return 1;
  return 0;
}

export function normalizeStory(raw) {
  const story = pickStory(raw);
  if (!story || !story.id) return null;
  return {
    id: String(story.id),
    shortId: String(story.short_id ?? story.shortId ?? ''),
    title: String(story.name ?? story.title ?? '').trim(),
    status: String(story.status ?? '').trim(),
    statusLabel: statusLabel(story.status),
    owner: String(story.current_owner ?? story.owner ?? '').replace(/[;；\s]+$/g, '').trim(),
    creator: String(story.creator ?? story.reporter ?? '').trim(),
    created: String(story.created ?? '').trim(),
    due: String(story.due ?? story.end ?? '').trim(),
    modified: String(story.modified ?? story.updated ?? '').trim(),
    priority: priorityOf(story.priority),
    priorityLabel: String(story.priority ?? '').trim(),
  };
}

/** Reads the first page of my stories from a TAPD response. */
export function parseStoryList(json, options = {}) {
  const data = json?.data ?? {};
  const rows = data.stories_list ?? data.stories ?? data.Story ?? [];
  const statusMap = data.status_map && typeof data.status_map === 'object' ? data.status_map : null;
  const items = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    const story = normalizeStory(row);
    if (!story || !story.title) continue;
    if (statusMap && statusMap[story.status]) story.statusLabel = statusMap[story.status];
    if (options.me && !isMine(story, options.me)) continue;
    items.push(story);
  }
  return { total: Number(data.total_count ?? items.length) || items.length, page: Number(data.page ?? 1) || 1, items };
}

export function isMine(story, me) {
  const name = String(me ?? '').trim();
  if (!name) return true;
  const owner = String(story?.owner ?? '');
  return owner.length > 0 && owner.includes(name);
}

export function storyUrl(workspaceId, id) {
  return `${TAPD_HOST}/${String(workspaceId)}/prong/stories/view/${String(id)}`;
}

export function storyNote(story, workspaceId) {
  const lines = [
    `TAPD 需求 #${story.shortId || story.id}`,
    `状态：${story.statusLabel || story.status || '未知'}`,
    story.due ? `截止：${story.due}` : '',
    storyUrl(workspaceId, story.id),
  ];
  return lines.filter(Boolean).join('\n');
}

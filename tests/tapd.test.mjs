import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildStoryListBody,
  dscTokenOf,
  isMine,
  normalizeStory,
  parseStoryList,
  priorityOf,
  storyNote,
  storyUrl,
} from '../tapd.js';

const STORY = {
  Story: {
    id: '1149874613001017830',
    short_id: 'S-42',
    name: '导出报表支持筛选',
    status: 'planning',
    current_owner: '张三;',
    created: '2026-12-01 10:00:00',
    due: '2026-12-20',
    priority: 'High',
  },
};

test('stories normalize with status, owner, due and priority', () => {
  const story = normalizeStory(STORY);
  assert.equal(story.id, '1149874613001017830');
  assert.equal(story.shortId, 'S-42');
  assert.equal(story.title, '导出报表支持筛选');
  assert.equal(story.statusLabel, '规划中');
  assert.equal(story.owner, '张三');
  assert.equal(story.due, '2026-12-20');
  assert.equal(story.priority, 2);
  assert.equal(priorityOf('Middle'), 1);
  assert.equal(priorityOf('low'), 0);
  assert.equal(priorityOf('P0'), 2);
});

test('story lists filter by owner and honour the workspace status map', () => {
  const payload = {
    data: {
      total_count: 2,
      status_map: { planning: '待排期' },
      stories_list: [
        STORY,
        { Story: { id: '2', name: '别人的需求', status: 'planning', current_owner: '李四' } },
      ],
    },
  };
  const mine = parseStoryList(payload, { me: '张三' });
  assert.equal(mine.items.length, 1);
  assert.equal(mine.items[0].statusLabel, '待排期');
  assert.equal(parseStoryList(payload).items.length, 2);
  assert.equal(isMine({ owner: '张三;' }, '张三'), true);
  assert.equal(isMine({ owner: '李四' }, '张三'), false);
  assert.equal(isMine({ owner: '' }, ''), true);
});

test('story links and notes point at the TAPD page', () => {
  const url = storyUrl('49874613', '101');
  assert.equal(url, 'https://www.tapd.cn/49874613/prong/stories/view/101');
  const note = storyNote(normalizeStory(STORY), '49874613');
  assert.match(note, /TAPD 需求 #S-42/);
  assert.match(note, /状态：规划中/);
  assert.match(note, /截止：2026-12-20/);
  assert.match(note, /https:\/\/www\.tapd\.cn\/49874613\/prong\/stories\/view\/1149874613001017830/);
  assert.equal(dscTokenOf('a=1; dsc-token=abc%20def'), 'abc def');
  assert.deepEqual(buildStoryListBody({ workspaceId: 9, dscToken: 'x' }), { workspace_id: '9', page: 1, perpage: 50, dsc_token: 'x' });
});

test('stories keep their modified timestamp for incremental imports', () => {
  const story = normalizeStory({ Story: { id: '9', name: 'X', modified: '2026-12-05 10:00:00' } });
  assert.equal(story.modified, '2026-12-05 10:00:00');
});

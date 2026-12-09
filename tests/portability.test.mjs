import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  COLUMNS,
  canonicalColumn,
  parseCsv,
  parseDone,
  parseFlexibleDate,
  parseFocus,
  parseJsonRows,
  parseMarkdown,
  parsePriority,
  readXlsx,
  rowsToImport,
  taskToRow,
  toCsv,
  toJson,
  toMarkdown,
  toXlsx,
  utf8Decode,
  utf8Encode,
  zipRead,
  zipWrite,
} from '../portability.js';

const here = path.dirname(fileURLToPath(import.meta.url));

function exportRow(overrides = {}) {
  return {
    id: 't12',
    title: '修复导出',
    project: '吉祥后端',
    day: '2026-12-09',
    due: '2026-12-11',
    priority: '紧急',
    status: '待办',
    focus: '是',
    notes: '字段错位, 需要加引号 "和换行"\n第二行',
    created: '2026-12-08',
    carried: '2',
    run: '待复核',
    report: '改了 3 个文件',
    ...overrides,
  };
}

test('export row keys and headers stay in sync with the importer', () => {
  const row = taskToRow({
    id: 't1',
    title: 'A',
    projectId: 'p1',
    day: '2026-12-09',
    due: '',
    priority: 2,
    done: true,
    focus: true,
    notes: 'n',
    createdAt: Date.parse('2026-12-01T08:00:00Z'),
    carried: 1,
    dispatch: { state: 'review', report: 'report' },
  }, '杂活');
  assert.deepEqual(Object.keys(row), COLUMNS.map(column => column.key));
  assert.equal(row.priority, '紧急');
  assert.equal(row.status, '已完成');
  assert.equal(row.run, '待复核');
  assert.equal(canonicalColumn('标题'), 'title');
  assert.equal(canonicalColumn(' Plan  Day '), 'day');
  assert.equal(canonicalColumn('unknown'), null);
});

test('CSV round-trips commas, quotes and newlines', () => {
  const csv = toCsv([exportRow()]);
  assert.ok(csv.startsWith('\ufeff'), 'BOM keeps Excel in UTF-8');
  const rows = parseCsv(csv);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]['标题'], '修复导出');
  assert.equal(rows[0]['备注'], '字段错位, 需要加引号 "和换行"\n第二行');
  const { items, errors } = rowsToImport(rows, { today: '2026-12-09', defaultProject: '杂活' });
  assert.deepEqual(errors, []);
  assert.equal(items.length, 1);
  assert.equal(items[0].title, '修复导出');
  assert.equal(items[0].day, '2026-12-09');
  assert.equal(items[0].due, '2026-12-11');
  assert.equal(items[0].priority, 2);
  assert.equal(items[0].done, false);
  assert.equal(items[0].focus, true);
  assert.equal(items[0].projectName, '吉祥后端');
  assert.equal(items[0].carried, 2);
  assert.equal(items[0].id, 't12');
});

test('CSV accepts semicolons, CRLF and English headers', () => {
  const text = 'Title;Project;Day;Due;Priority;Status\r\n"写周报";杂活;2026/12/10;;普通;done\r\n';
  const { items } = rowsToImport(parseCsv(text), { today: '2026-12-09' });
  assert.equal(items.length, 1);
  assert.equal(items[0].title, '写周报');
  assert.equal(items[0].day, '2026-12-10');
  assert.equal(items[0].done, true);
  assert.equal(items[0].projectName, '杂活');
});

test('Markdown tables round-trip and keep escaped pipes', () => {
  const md = toMarkdown([exportRow({ title: 'A | B' })], '今日待办');
  assert.match(md, /^# 今日待办/);
  const rows = parseMarkdown(md);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]['标题'], 'A | B');
  const { items } = rowsToImport(rows, { today: '2026-12-09' });
  assert.equal(items[0].title, 'A | B');
});

test('JSON accepts arrays and { tasks } documents', () => {
  const json = toJson([exportRow()]);
  assert.equal(parseJsonRows(json).length, 1);
  assert.equal(parseJsonRows('[{"title":"A"}]')[0].title, 'A');
  assert.deepEqual(parseJsonRows('not json'), []);
  const { items } = rowsToImport(parseJsonRows(json), { today: '2026-12-09' });
  assert.equal(items[0].title, '修复导出');
});

test('xlsx export is a valid workbook and reads back', () => {
  const bytes = toXlsx([exportRow()]);
  assert.equal(bytes[0], 0x50);
  assert.equal(bytes[1], 0x4b);
  const files = zipRead(bytes);
  assert.ok(files.has('[Content_Types].xml'));
  assert.ok(files.has('xl/worksheets/sheet1.xml'));
  assert.match(utf8Decode(files.get('xl/workbook.xml')), /sheet name="tasks"/);

  const rows = readXlsx(bytes);
  assert.equal(rows.length, 1);
  const { items, errors } = rowsToImport(rows, { today: '2026-12-09' });
  assert.deepEqual(errors, []);
  assert.equal(items[0].title, '修复导出');
  assert.equal(items[0].due, '2026-12-11');
  assert.equal(items[0].notes.includes('\n'), true);
});

test('xlsx from Excel (deflated, shared strings) is read correctly', async () => {
  const bytes = new Uint8Array(await readFile(path.join(here, 'fixtures/sample.xlsx')));
  const rows = readXlsx(bytes);
  assert.equal(rows.length, 2);
  assert.equal(rows[0]['标题'], '修复导出');
  assert.equal(rows[1]['计划日期'], '2026/12/10');
  const { items } = rowsToImport(rows, { today: '2026-12-09', defaultProject: '杂活' });
  assert.equal(items.length, 2);
  assert.equal(items[0].day, '2026-12-09');
  assert.equal(items[0].projectName, '吉祥后端');
  assert.equal(items[1].done, true);
  assert.equal(items[1].projectName, '杂活');
});

test('dates, priorities and flags are tolerant', () => {
  assert.equal(parseFlexibleDate('2026-12-09'), '2026-12-09');
  assert.equal(parseFlexibleDate('2026/1/2'), '2026-01-02');
  assert.equal(parseFlexibleDate('2026年12月9日'), '2026-12-09');
  assert.equal(parseFlexibleDate('12月9日'), `${new Date().getFullYear()}-12-09`);
  assert.equal(parseFlexibleDate('12/09/2026'), '2026-12-09');
  assert.equal(parseFlexibleDate('46000'), parseFlexibleDate('46000'));
  assert.equal(parseFlexibleDate('nope'), '');
  assert.equal(parsePriority('紧急'), 2);
  assert.equal(parsePriority('重要'), 1);
  assert.equal(parsePriority('P2'), 1);
  assert.equal(parsePriority(''), 0);
  assert.equal(parseDone('已完成'), true);
  assert.equal(parseDone('待办'), false);
  assert.equal(parseFocus('焦点'), true);
  assert.equal(parseFocus(''), false);
});

test('bad rows are reported instead of silently dropped', () => {
  const { items, errors } = rowsToImport([
    { 标题: '正常', 计划日期: '2026-12-10' },
    { 标题: '', 备注: '只有备注' },
    { 标题: '坏日期', 计划日期: '下周' },
  ], { today: '2026-12-09' });
  assert.equal(items.length, 1);
  assert.equal(errors.length, 2);
  assert.match(errors[0].message, /缺少标题/);
  assert.match(errors[1].message, /无法识别/);
});

test('utf8 and zip helpers keep content intact', () => {
  const text = '标题 with emoji 🚀 and 中文';
  assert.equal(utf8Decode(utf8Encode(text)), text);
  const zip = zipWrite([{ name: 'a/b.txt', text }, { name: 'c.bin', bytes: new Uint8Array([1, 2, 3]) }]);
  const files = zipRead(zip);
  assert.equal(utf8Decode(files.get('a/b.txt')), text);
  assert.deepEqual([...files.get('c.bin')], [1, 2, 3]);
});

test('the estimate column survives a CSV round-trip', () => {
  const csv = toCsv([exportRow({ estimate: '90' })]);
  const rows = parseCsv(csv);
  assert.equal(rows[0]['预计分钟'], '90');
  const { items } = rowsToImport(rows, { today: '2026-12-09' });
  assert.equal(items[0].estimate, 90);
});

test('tags survive a CSV round-trip', () => {
  const csv = toCsv([exportRow({ tags: '#发布 #后端' })]);
  const { items } = rowsToImport(parseCsv(csv), { today: '2026-12-09' });
  assert.deepEqual(items[0].tags, ['发布', '后端']);
});

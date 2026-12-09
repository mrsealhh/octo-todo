// Octo Todo — import/export for CSV, Markdown, JSON and XLSX, with no host dependencies.
//
// The goal is interchange, not a second data model: one row per task, human-editable in Excel or a
// text editor, and re-importable to update the same tasks by id (or by title + planned day).

const BOM = '\ufeff';

export const FORMATS = [
  { id: 'csv', label: 'CSV', extension: 'csv' },
  { id: 'md', label: 'Markdown', extension: 'md' },
  { id: 'xlsx', label: 'Excel', extension: 'xlsx' },
  { id: 'json', label: 'JSON', extension: 'json' },
];

/** One column per exported field. `labels` are matched case-insensitively on import. */
export const COLUMNS = [
  { key: 'id', title: 'ID', labels: ['id', '编号', '任务id', 'task id', 'taskid'] },
  { key: 'title', title: '标题', labels: ['title', '标题', '任务', '待办', '内容', 'task', 'name'] },
  { key: 'project', title: '项目', labels: ['project', '项目', '所属项目'] },
  { key: 'day', title: '计划日期', labels: ['day', '计划日期', '计划日', '日期', 'plan day', 'planned', 'planned for', 'date'] },
  { key: 'due', title: '截止日期', labels: ['due', '截止日期', '截止', 'deadline', 'due date'] },
  { key: 'priority', title: '优先级', labels: ['priority', '优先级'] },
  { key: 'status', title: '状态', labels: ['status', '状态', '完成状态', 'done', 'done?'] },
  { key: 'repeat', title: '重复', labels: ['repeat', '重复', '周期'] },
  { key: 'execution', title: '执行方式', labels: ['execution', '执行方式', '自动执行', 'automation'] },
  { key: 'blocked', title: '阻塞状态', labels: ['blocked', '阻塞', '挂起'] },
  { key: 'focus', title: '今日焦点', labels: ['focus', '焦点', '今日焦点', 'pin'] },
  { key: 'notes', title: '备注', labels: ['notes', '备注', '说明', 'note', 'description'] },
  { key: 'checklist', title: '检查项', labels: ['checklist', '检查项', '清单', 'subtasks'] },
  { key: 'estimate', title: '预计分钟', labels: ['estimate', '预计', '预计分钟', '耗时', 'minutes'] },
  { key: 'tags', title: '标签', labels: ['tags', '标签'] },
  { key: 'created', title: '创建时间', labels: ['created', '创建时间', '创建于', 'created at', 'createdat'] },
  { key: 'carried', title: '顺延次数', labels: ['carried', '顺延', '顺延次数'] },
  { key: 'run', title: '执行状态', labels: ['run', '执行状态', 'dispatch', '自动化'] },
  { key: 'report', title: '执行报告', labels: ['report', '执行报告', '报告'] },
];

const PRIORITY_ZH = ['普通', '重要', '紧急'];
const PRIORITY_EN = ['normal', 'important', 'urgent'];
const RUN_LABELS = {
  none: '未执行', queued: '等待触发', running: '执行中', review: '待复核', accepted: '已验收', rework: '待重做', failed: '执行失败',
};

/** Text keys → internal field, built once. */
const HEADER_INDEX = (() => {
  const map = new Map();
  for (const column of COLUMNS) {
    map.set(normalizeHeader(column.key), column.key);
    for (const label of column.labels) map.set(normalizeHeader(label), column.key);
  }
  return map;
})();

function normalizeHeader(value) {
  return String(value ?? '').trim().toLowerCase().replace(/\s+/g, '').replace(/[_-]/g, '');
}

export function canonicalColumn(header) {
  return HEADER_INDEX.get(normalizeHeader(header)) ?? null;
}

// ---------------------------------------------------------------- bytes & text

export function utf8Encode(text) {
  const string = String(text ?? '');
  const bytes = [];
  for (let index = 0; index < string.length; index += 1) {
    let code = string.charCodeAt(index);
    if (code < 0x80) bytes.push(code);
    else if (code < 0x800) bytes.push(0xC0 | (code >> 6), 0x80 | (code & 0x3F));
    else if (code >= 0xD800 && code <= 0xDBFF) {
      const next = string.charCodeAt(index + 1);
      const point = 0x10000 + ((code - 0xD800) << 10) + (next - 0xDC00);
      index += 1;
      bytes.push(0xF0 | (point >> 18), 0x80 | ((point >> 12) & 0x3F), 0x80 | ((point >> 6) & 0x3F), 0x80 | (point & 0x3F));
    } else bytes.push(0xE0 | (code >> 12), 0x80 | ((code >> 6) & 0x3F), 0x80 | (code & 0x3F));
  }
  return new Uint8Array(bytes);
}

export function utf8Decode(bytes) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const parts = [];
  for (let index = 0; index < data.length;) {
    const first = data[index++];
    if (first < 0x80) { parts.push(String.fromCharCode(first)); continue; }
    if (first < 0xE0) {
      const second = data[index++] & 0x3F;
      parts.push(String.fromCharCode(((first & 0x1F) << 6) | second));
      continue;
    }
    if (first < 0xF0) {
      const second = data[index++] & 0x3F;
      const third = data[index++] & 0x3F;
      parts.push(String.fromCharCode(((first & 0x0F) << 12) | (second << 6) | third));
      continue;
    }
    const second = data[index++] & 0x3F;
    const third = data[index++] & 0x3F;
    const fourth = data[index++] & 0x3F;
    const point = ((first & 0x07) << 18) | (second << 12) | (third << 6) | fourth;
    const offset = point - 0x10000;
    parts.push(String.fromCharCode(0xD800 + (offset >> 10), 0xDC00 + (offset & 0x3FF)));
  }
  return parts.join('');
}

// ---------------------------------------------------------------- values

export function parsePriority(value) {
  if (typeof value === 'number') return value >= 2 ? 2 : value >= 1 ? 1 : 0;
  const text = String(value ?? '').trim().toLowerCase();
  if (!text) return 0;
  if (/^(0|普通|normal|低|low|none|-)$/.test(text)) return 0;
  if (/^(1|重要|important|medium|中|p2)$/.test(text)) return 1;
  if (/^(2|紧急|urgent|high|高|p0|p1|critical)$/.test(text)) return 2;
  const number = Number(text);
  return Number.isFinite(number) ? Math.max(0, Math.min(2, Math.round(number))) : 0;
}

export function parseDone(value) {
  const text = String(value ?? '').trim().toLowerCase();
  return /^(1|true|yes|y|done|完成|已完成|closed|关闭|✓|✔|☑|x)$/.test(text);
}

export function parseFocus(value) {
  const text = String(value ?? '').trim().toLowerCase();
  return /^(1|true|yes|y|是|焦点|star|starred|pin|pinned)$/.test(text);
}

export function formatPriority(value) {
  return PRIORITY_ZH[Math.max(0, Math.min(2, Number(value) || 0))];
}

/** Tolerant date: ISO, slashes, dots, Chinese dates, M/D/YYYY, and Excel serial numbers. */
export function parseFlexibleDate(value) {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return isoDay(value);
  const text = String(value).trim();
  if (!text) return '';
  if (/^\d{5}(\.\d+)?$/.test(text)) {
    const serial = Math.floor(Number(text));
    if (serial > 20000 && serial < 60000) {
      const date = new Date(Date.UTC(1899, 11, 30) + serial * 86400000);
      return isoDay(new Date(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
    }
  }
  let match = /^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?/.exec(text);
  if (match) return validDay(Number(match[1]), Number(match[2]), Number(match[3]));
  match = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(text);
  if (match) return validDay(Number(match[3]), Number(match[1]), Number(match[2]));
  match = /^(\d{1,2})月(\d{1,2})日$/.exec(text);
  if (match) return validDay(new Date().getFullYear(), Number(match[1]), Number(match[2]));
  const parsed = new Date(text);
  return Number.isNaN(parsed.getTime()) ? '' : isoDay(parsed);
}

function validDay(year, month, day) {
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return '';
  return isoDay(date);
}

function isoDay(date) {
  const pad = value => (String(value).length >= 2 ? String(value) : `0${value}`);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

// ---------------------------------------------------------------- rows

export function taskToRow(task, projectName) {
  return {
    id: task.id,
    title: task.title,
    project: projectName ?? '',
    day: task.day ?? '',
    due: task.due ?? '',
    priority: formatPriority(task.priority),
    status: task.done ? '已完成' : '待办',
    repeat: { daily: '每天', weekdays: '工作日', weekly: '每周', monthly: '每月' }[task.repeat] ?? '',
    execution: task.execution === 'manual' ? '仅手动' : '自动',
    blocked: { waiting: '等待别人', review: '等评审', blocked: '被阻塞' }[task.blocked] ?? '',
    focus: task.focus ? '是' : '',
    notes: task.notes ?? '',
    checklist: (task.checklist ?? []).map(item => `${item.done ? '[x]' : '[ ]'} ${item.text}`).join(' | '),
    estimate: task.estimate ? String(task.estimate) : '',
    tags: (task.tags ?? []).map(tag => `#${tag}`).join(' '),
    created: task.createdAt ? new Date(task.createdAt).toISOString().slice(0, 10) : '',
    carried: task.carried ? String(task.carried) : '',
    run: RUN_LABELS[task.dispatch?.state ?? 'none'] ?? '',
    report: (task.dispatch?.report ?? '').replace(/\r?\n/g, ' ⏎ ').slice(0, 2000),
  };
}

/** Rows in the export column order. */
export function headerRow() {
  return COLUMNS.map(column => column.title);
}

export function toMatrix(rows) {
  return [headerRow(), ...rows.map(row => COLUMNS.map(column => row[column.key] ?? ''))];
}

/**
 * Turns raw table rows (objects keyed by their header text) into import candidates.
 * Projects are returned by name so the caller can resolve or create them.
 */
export function rowsToImport(rows, options = {}) {
  const today = options.today ?? isoDay(new Date());
  const defaultProject = options.defaultProject ?? '';
  const items = [];
  const errors = [];
  rows.forEach((raw, index) => {
    const row = {};
    for (const [header, value] of Object.entries(raw ?? {})) {
      const column = canonicalColumn(header);
      if (column) row[column] = value === null || value === undefined ? '' : String(value);
    }
    const title = String(row.title ?? '').trim();
    if (!title) {
      if (Object.values(row).some(value => String(value).trim())) errors.push({ row: index + 2, message: '缺少标题' });
      return;
    }
    const dayText = String(row.day ?? '').trim();
    const day = dayText ? parseFlexibleDate(dayText) : '';
    if (dayText && !day) {
      errors.push({ row: index + 2, message: `计划日期无法识别：${dayText}` });
      return;
    }
    const dueText = String(row.due ?? '').trim();
    const due = dueText ? parseFlexibleDate(dueText) : '';
    if (dueText && !due) {
      errors.push({ row: index + 2, message: `截止日期无法识别：${dueText}` });
      return;
    }
    items.push({
      id: String(row.id ?? '').trim(),
      title,
      projectName: String(row.project ?? '').trim() || defaultProject,
      day: day || today,
      due,
      priority: parsePriority(row.priority),
      done: parseDone(row.status),
      focus: parseFocus(row.focus),
      notes: String(row.notes ?? ''),
      createdAt: row.created ? (parseFlexibleDate(row.created) ? Date.parse(parseFlexibleDate(row.created)) : 0) : 0,
      carried: Number.isFinite(Number(row.carried)) ? Math.max(0, Number(row.carried)) : 0,
      estimate: parseEstimateCell(row.estimate),
      tags: String(row.tags ?? '').split(/[,，;；\s]+/).map(tag => tag.replace(/^#+/, '').trim()).filter(Boolean),
    });
  });
  return { items, errors };
}

function parseEstimateCell(value) {
  const text = String(value ?? '').trim().toLowerCase();
  if (!text) return 0;
  let match = /^(\d+(?:\.\d+)?)\s*(m|min|分钟|分)$/.exec(text);
  if (match) return Math.min(1440, Math.round(Number(match[1])));
  match = /^(\d+(?:\.\d+)?)\s*(h|hr|小时|时)$/.exec(text);
  if (match) return Math.min(1440, Math.round(Number(match[1]) * 60));
  const number = Number(text);
  return Number.isFinite(number) && number > 0 ? Math.min(1440, Math.round(number)) : 0;
}

// ---------------------------------------------------------------- CSV

export function toCsv(rows) {
  const matrix = toMatrix(rows);
  return BOM + matrix.map(line => line.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

function csvCell(value) {
  const text = String(value ?? '');
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** RFC 4180 reader; detects `,` `;` or tab from the first line. */
export function parseCsv(text) {
  let source = String(text ?? '');
  if (source.startsWith(BOM)) source = source.slice(1);
  const delimiter = detectDelimiter(source);
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (quoted) {
      if (char === '"') {
        if (source[index + 1] === '"') { cell += '"'; index += 1; }
        else quoted = false;
      } else cell += char;
      continue;
    }
    if (char === '"') { quoted = true; continue; }
    if (char === delimiter) { row.push(cell); cell = ''; continue; }
    if (char === '\r') continue;
    if (char === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; continue; }
    cell += char;
  }
  if (cell.length || row.length) { row.push(cell); rows.push(row); }
  return tableToObjects(rows);
}

function detectDelimiter(source) {
  const firstLine = source.split('\n')[0] ?? '';
  const counts = { ',': 0, ';': 0, '\t': 0 };
  let quoted = false;
  for (const char of firstLine) {
    if (char === '"') quoted = !quoted;
    else if (!quoted && char in counts) counts[char] += 1;
  }
  const best = Object.entries(counts).sort((left, right) => right[1] - left[1])[0];
  return best && best[1] > 0 ? best[0] : ',';
}

function tableToObjects(matrix) {
  const rows = matrix.filter(row => row.some(cell => String(cell).trim() !== ''));
  if (!rows.length) return [];
  const headers = rows[0].map((header, index) => String(header ?? '').trim() || `列${index + 1}`);
  return rows.slice(1).map(row => {
    const object = {};
    headers.forEach((header, index) => { object[header] = row[index] ?? ''; });
    return object;
  });
}

// ---------------------------------------------------------------- Markdown

function mdCell(value) {
  return String(value ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>');
}

export function toMarkdown(rows, title = 'Octo Todo') {
  const matrix = toMatrix(rows);
  const [header, ...body] = matrix;
  const lines = [
    `# ${title}`,
    '',
    `> ${new Date().toISOString().slice(0, 10)} · ${body.length} 项`,
    '',
    `| ${header.map(mdCell).join(' | ')} |`,
    `| ${header.map(() => '---').join(' | ')} |`,
    ...body.map(row => `| ${row.map(mdCell).join(' | ')} |`),
    '',
  ];
  return lines.join('\n');
}

/** Reads the first pipe table in the document. */
export function parseMarkdown(text) {
  const lines = String(text ?? '').split(/\r?\n/);
  const table = [];
  let started = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('|')) {
      if (started && table.length) break;
      continue;
    }
    const cells = splitMdRow(trimmed);
    if (cells.every(cell => /^:?-{2,}:?$/.test(cell.trim()))) continue;
    table.push(cells);
    started = true;
  }
  return tableToObjects(table);
}

function splitMdRow(line) {
  const inner = line.replace(/^\|/, '').replace(/\|$/, '');
  const cells = [];
  let cell = '';
  for (let index = 0; index < inner.length; index += 1) {
    const char = inner[index];
    if (char === '\\' && inner[index + 1] === '|') { cell += '|'; index += 1; continue; }
    if (char === '|') { cells.push(cell.replace(/<br\s*\/?>/gi, '\n').trim()); cell = ''; continue; }
    cell += char;
  }
  cells.push(cell.replace(/<br\s*\/?>/gi, '\n').trim());
  return cells;
}

// ---------------------------------------------------------------- JSON

export function toJson(rows) {
  return JSON.stringify({ version: 1, exportedAt: new Date().toISOString(), tasks: rows }, null, 2);
}

export function parseJsonRows(text) {
  let data;
  try {
    data = JSON.parse(String(text ?? ''));
  } catch {
    return [];
  }
  if (Array.isArray(data)) return data;
  if (Array.isArray(data?.tasks)) return data.tasks;
  if (Array.isArray(data?.items)) return data.items;
  return [];
}

// ---------------------------------------------------------------- zip (store read/write)

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let crc = 0xFFFFFFFF;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xFF] ^ (crc >>> 8);
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

function concatBytes(chunks) {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.length; }
  return out;
}

function writeU16(target, offset, value) { target[offset] = value & 0xFF; target[offset + 1] = (value >>> 8) & 0xFF; }
function writeU32(target, offset, value) {
  target[offset] = value & 0xFF;
  target[offset + 1] = (value >>> 8) & 0xFF;
  target[offset + 2] = (value >>> 16) & 0xFF;
  target[offset + 3] = (value >>> 24) & 0xFF;
}

function readU16(data, offset) { return data[offset] | (data[offset + 1] << 8); }
function readU32(data, offset) { return (data[offset] | (data[offset + 1] << 8) | (data[offset + 2] << 16) | (data[offset + 3] << 24)) >>> 0; }

/** Builds a zip with stored (uncompressed) entries; Excel accepts that. */
export function zipWrite(files) {
  const chunks = [];
  const central = [];
  let offset = 0;
  const dosDate = ((2026 - 1980) << 9) | (1 << 5) | 1;
  for (const file of files) {
    const name = utf8Encode(file.name);
    const data = file.bytes instanceof Uint8Array ? file.bytes : utf8Encode(file.text ?? '');
    const crc = crc32(data);
    const local = new Uint8Array(30 + name.length);
    writeU32(local, 0, 0x04034B50);
    writeU16(local, 4, 20);
    writeU16(local, 6, 0x0800);
    writeU16(local, 8, 0);
    writeU16(local, 10, 0);
    writeU16(local, 12, dosDate);
    writeU32(local, 14, crc);
    writeU32(local, 18, data.length);
    writeU32(local, 22, data.length);
    writeU16(local, 26, name.length);
    writeU16(local, 28, 0);
    local.set(name, 30);

    const header = new Uint8Array(46 + name.length);
    writeU32(header, 0, 0x02014B50);
    writeU16(header, 4, 20);
    writeU16(header, 6, 20);
    writeU16(header, 8, 0x0800);
    writeU16(header, 10, 0);
    writeU16(header, 12, 0);
    writeU16(header, 14, dosDate);
    writeU32(header, 16, crc);
    writeU32(header, 20, data.length);
    writeU32(header, 24, data.length);
    writeU16(header, 28, name.length);
    writeU16(header, 30, 0);
    writeU16(header, 32, 0);
    writeU16(header, 34, 0);
    writeU16(header, 36, 0);
    writeU32(header, 38, 0);
    writeU32(header, 42, offset);
    header.set(name, 46);

    chunks.push(local, data);
    central.push(header);
    offset += local.length + data.length;
  }
  const centralBytes = concatBytes(central);
  const end = new Uint8Array(22);
  writeU32(end, 0, 0x06054B50);
  writeU16(end, 8, files.length);
  writeU16(end, 10, files.length);
  writeU32(end, 12, centralBytes.length);
  writeU32(end, 16, offset);
  return concatBytes([...chunks, centralBytes, end]);
}

/** Reads a zip archive into name → bytes. Supports stored and deflated entries. */
export function zipRead(bytes) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let eocd = -1;
  for (let index = data.length - 22; index >= Math.max(0, data.length - 65557); index -= 1) {
    if (readU32(data, index) === 0x06054B50) { eocd = index; break; }
  }
  if (eocd < 0) throw new Error('不是有效的 zip/xlsx 文件');
  const count = readU16(data, eocd + 10);
  let pointer = readU32(data, eocd + 16);
  const files = new Map();
  for (let index = 0; index < count; index += 1) {
    if (readU32(data, pointer) !== 0x02014B50) break;
    const method = readU16(data, pointer + 10);
    const compressed = readU32(data, pointer + 20);
    const nameLength = readU16(data, pointer + 28);
    const extraLength = readU16(data, pointer + 30);
    const commentLength = readU16(data, pointer + 32);
    const localOffset = readU32(data, pointer + 42);
    const name = utf8Decode(data.subarray(pointer + 46, pointer + 46 + nameLength));
    const localNameLength = readU16(data, localOffset + 26);
    const localExtra = readU16(data, localOffset + 28);
    const start = localOffset + 30 + localNameLength + localExtra;
    const raw = data.subarray(start, start + compressed);
    files.set(name, method === 0 ? raw : method === 8 ? inflateRaw(raw) : new Uint8Array(0));
    pointer += 46 + nameLength + extraLength + commentLength;
  }
  return files;
}

// ---------------------------------------------------------------- raw DEFLATE inflate

const LENGTH_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LENGTH_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const CODE_LENGTH_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

function inflateRaw(data) {
  let position = 0;
  let bitBuffer = 0;
  let bitCount = 0;
  const output = [];
  const bits = count => {
    while (bitCount < count) {
      if (position >= data.length) throw new Error('压缩数据提前结束');
      bitBuffer |= data[position++] << bitCount;
      bitCount += 8;
    }
    const value = bitBuffer & ((1 << count) - 1);
    bitBuffer >>>= count;
    bitCount -= count;
    return value;
  };

  const buildTree = lengths => {
    let maxBits = 0;
    for (const length of lengths) if (length > maxBits) maxBits = length;
    const count = new Array(maxBits + 1).fill(0);
    for (const length of lengths) if (length) count[length] += 1;
    const nextCode = new Array(maxBits + 1).fill(0);
    let code = 0;
    for (let bitsCount = 1; bitsCount <= maxBits; bitsCount += 1) {
      code = (code + (count[bitsCount - 1] ?? 0)) << 1;
      nextCode[bitsCount] = code;
    }
    const table = new Map();
    for (let symbol = 0; symbol < lengths.length; symbol += 1) {
      const length = lengths[symbol];
      if (!length) continue;
      table.set(`${length}:${nextCode[length]}`, symbol);
      nextCode[length] += 1;
    }
    return () => {
      let codeValue = 0;
      for (let length = 1; length <= maxBits; length += 1) {
        codeValue = (codeValue << 1) | bits(1);
        const symbol = table.get(`${length}:${codeValue}`);
        if (symbol !== undefined) return symbol;
      }
      throw new Error('霍夫曼编码无效');
    };
  };

  let final = 0;
  let fixedLiteral = null;
  let fixedDistance = null;
  while (!final) {
    final = bits(1);
    const type = bits(2);
    if (type === 0) {
      bitBuffer = 0;
      bitCount = 0;
      const length = data[position] | (data[position + 1] << 8);
      position += 4;
      for (let index = 0; index < length; index += 1) output.push(data[position++]);
      continue;
    }
    let decodeLiteral;
    let decodeDistance;
    if (type === 1) {
      if (!fixedLiteral) {
        const literalLengths = new Array(288).fill(0);
        for (let index = 0; index < 144; index += 1) literalLengths[index] = 8;
        for (let index = 144; index < 256; index += 1) literalLengths[index] = 9;
        for (let index = 256; index < 280; index += 1) literalLengths[index] = 7;
        for (let index = 280; index < 288; index += 1) literalLengths[index] = 8;
        fixedLiteral = buildTree(literalLengths);
        fixedDistance = buildTree(new Array(30).fill(5));
      }
      decodeLiteral = fixedLiteral;
      decodeDistance = fixedDistance;
    } else if (type === 2) {
      const literalCount = bits(5) + 257;
      const distanceCount = bits(5) + 1;
      const codeLengthCount = bits(4) + 4;
      const codeLengths = new Array(19).fill(0);
      for (let index = 0; index < codeLengthCount; index += 1) codeLengths[CODE_LENGTH_ORDER[index]] = bits(3);
      const decodeCodeLength = buildTree(codeLengths);
      const lengths = [];
      while (lengths.length < literalCount + distanceCount) {
        const symbol = decodeCodeLength();
        if (symbol < 16) { lengths.push(symbol); continue; }
        if (symbol === 16) {
          const repeat = bits(2) + 3;
          const previous = lengths[lengths.length - 1] ?? 0;
          for (let index = 0; index < repeat; index += 1) lengths.push(previous);
          continue;
        }
        const repeat = symbol === 17 ? bits(3) + 3 : bits(7) + 11;
        for (let index = 0; index < repeat; index += 1) lengths.push(0);
      }
      decodeLiteral = buildTree(lengths.slice(0, literalCount));
      decodeDistance = buildTree(lengths.slice(literalCount, literalCount + distanceCount));
    } else throw new Error('压缩块类型无效');

    for (;;) {
      const symbol = decodeLiteral();
      if (symbol < 256) { output.push(symbol); continue; }
      if (symbol === 256) break;
      const lengthIndex = symbol - 257;
      if (lengthIndex >= LENGTH_BASE.length) throw new Error('长度码无效');
      const length = LENGTH_BASE[lengthIndex] + bits(LENGTH_EXTRA[lengthIndex]);
      const distanceSymbol = decodeDistance();
      if (distanceSymbol >= DIST_BASE.length) throw new Error('距离码无效');
      const distance = DIST_BASE[distanceSymbol] + bits(DIST_EXTRA[distanceSymbol]);
      const start = output.length - distance;
      if (start < 0) throw new Error('距离超出已解压数据');
      for (let index = 0; index < length; index += 1) output.push(output[start + index]);
    }
  }
  return Uint8Array.from(output);
}

// ---------------------------------------------------------------- xlsx

const XLSX_NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';

function xmlEscape(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
}

function columnName(index) {
  let name = '';
  let value = index;
  do {
    name = String.fromCharCode(65 + (value % 26)) + name;
    value = Math.floor(value / 26) - 1;
  } while (value >= 0);
  return name;
}

/** Excel opens stored-entry workbooks fine; inline strings keep this dependency-free. */
export function toXlsx(rows, sheetName = 'tasks') {
  const matrix = toMatrix(rows);
  const sheetRows = matrix.map((row, rowIndex) => {
    const cells = row.map((cell, columnIndex) => {
      const reference = `${columnName(columnIndex)}${rowIndex + 1}`;
      return `<c r="${reference}" t="inlineStr"><is><t xml:space="preserve">${xmlEscape(cell)}</t></is></c>`;
    }).join('');
    return `<row r="${rowIndex + 1}">${cells}</row>`;
  }).join('');
  return zipWrite([
    {
      name: '[Content_Types].xml',
      text: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`,
    },
    {
      name: '_rels/.rels',
      text: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    },
    {
      name: 'xl/workbook.xml',
      text: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="${XLSX_NS}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${xmlEscape(sheetName)}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      text: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    },
    {
      name: 'xl/worksheets/sheet1.xml',
      text: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="${XLSX_NS}"><sheetData>${sheetRows}</sheetData></worksheet>`,
    },
  ]);
}

function stripTags(xml) {
  return String(xml)
    .replace(/<rPh\b[\s\S]*?<\/rPh>/g, '')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function referenceToColumn(reference) {
  const letters = /^([A-Z]+)/.exec(String(reference ?? '').toUpperCase());
  if (!letters) return -1;
  let index = 0;
  for (const char of letters[1]) index = index * 26 + (char.charCodeAt(0) - 64);
  return index - 1;
}

/** Reads the first worksheet of an xlsx taken from bytes (shared or inline strings). */
export function readXlsx(bytes) {
  const files = zipRead(bytes);
  const sheetName = [...files.keys()].find(name => /^xl\/worksheets\/[^/]+\.xml$/.test(name));
  if (!sheetName) throw new Error('xlsx 里没有工作表');
  const shared = [];
  const sharedXml = files.get('xl/sharedStrings.xml');
  if (sharedXml) {
    const text = utf8Decode(sharedXml);
    for (const match of text.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)) shared.push(stripTags(match[1]));
  }
  const sheet = utf8Decode(files.get(sheetName));
  const matrix = [];
  for (const rowMatch of sheet.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const row = [];
    for (const cellMatch of rowMatch[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attributes = cellMatch[1] ?? '';
      const body = cellMatch[2] ?? '';
      const reference = /\br="([^"]+)"/.exec(attributes)?.[1];
      const column = referenceToColumn(reference);
      const type = /\bt="([^"]+)"/.exec(attributes)?.[1] ?? '';
      let value = '';
      if (type === 's') {
        const index = Number(stripTags(body).trim());
        value = shared[index] ?? '';
      } else if (type === 'inlineStr') {
        value = (body.match(/<t\b[^>]*>([\s\S]*?)<\/t>/g) ?? []).map(tag => stripTags(tag)).join('');
      } else if (type === 'str' || type === 'e') {
        value = stripTags(body);
      } else {
        const raw = /<v>([\s\S]*?)<\/v>/.exec(body);
        value = raw ? stripTags(raw[1]).trim() : stripTags(body).trim();
      }
      const target = column >= 0 ? column : row.length;
      while (row.length < target) row.push('');
      row[target] = value;
    }
    matrix.push(row);
  }
  return tableToObjects(matrix);
}

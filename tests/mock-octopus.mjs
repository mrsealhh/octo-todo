// A tiny stand-in for the host's `octopus` module so main.js can run under `node --test`.
// It keeps the declarative UI shape (plain { t, p, c } nodes), records what the plugin registers,
// and fakes the storage/config/status-bar surface the board uses.

export const calls = {
  toasts: [],
  commands: new Map(),
  views: new Map(),
  panels: new Map(),
  tools: new Map(),
  contextProviders: new Map(),
  badges: [],
  status: [],
  openedViews: [],
  timers: [],
  launches: [],
  process: [],
  shells: [],
  permissionRequests: [],
  selectedProjects: [],
  sessionPrompts: [],
  cancelledSessions: [],
  turnFinished: [],
  sessionEnded: [],
  dialogTree: null,
  statusBarItem: null,
};

/** Per-test host fixtures. */
export const fixtures = {
  projects: [],
  agents: [{ id: 'opencode', name: 'OpenCode', installed: true }],
  pickFile: null,
  pickSave: null,
  bots: [{ id: 'bot-1', name: 'Octopus', paused: false, current: true }],
  currentProjectId: null,
  secretCookie: '',
  tapdJson: null,
  tapdPages: null,
  sessions: [],
  launchId: 'item-1',
  failLaunch: null,
};

export const env = {
  appVersion: 'test',
  apiVersion: 0,
  engineVersion: '2.1.0',
  platform: 'linux',
  language: 'zh-CN',
  isDev: true,
  onDidChangeLanguage: () => ({ dispose() {} }),
};

export const l10n = { t: key => key };

const configValues = new Map();
const configListeners = new Set();
export const config = {
  get: key => configValues.get(key),
  set: async (key, value) => {
    configValues.set(key, value);
    for (const listener of configListeners) listener(key);
  },
  runCommand: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
  onDidChange: listener => {
    configListeners.add(listener);
    return { dispose: () => configListeners.delete(listener) };
  },
};

function node(type, props, children) {
  const p = { ...(props ?? {}) };
  const out = { t: type, p };
  const list = [];
  const push = value => {
    if (value === null || value === undefined) return;
    if (Array.isArray(value)) { value.forEach(push); return; }
    if (typeof value === 'string' || typeof value === 'number') { list.push({ t: 'Text', p: { value: String(value) } }); return; }
    list.push(value);
  };
  push(children);
  if (list.length) out.c = list;
  return out;
}

const leaf = type => props => node(type, props);
const container = type => (props, children) => node(type, props, children);

export const ui = {
  node,
  column: container('Column'),
  row: container('Row'),
  grid: container('Grid'),
  stack: container('Stack'),
  scroll: (props, child) => node('Scroll', props, [child]),
  split: container('Split'),
  card: container('Card'),
  section: container('Section'),
  tabs: (props, content) => node('Tabs', props, [content]),
  toolbar: container('Toolbar'),
  divider: () => node('Divider'),
  spacer: () => node('Spacer'),
  text: (value, props) => node('Text', { ...props, value: String(value) }),
  markdown: (source, props) => node('Markdown', { ...props, source: String(source) }),
  code: (source, props) => node('Code', { ...props, source: String(source) }),
  icon: (ref, props) => node('Icon', { ...props, icon: ref }),
  image: (src, props) => node('Image', { ...props, src }),
  badge: (text, props) => node('Badge', { ...props, text: String(text) }),
  avatar: leaf('Avatar'),
  progress: leaf('Progress'),
  spinner: leaf('Spinner'),
  skeleton: leaf('Skeleton'),
  alert: leaf('Alert'),
  emptyState: leaf('EmptyState'),
  kbd: (keys, props) => node('Kbd', { ...props, keys }),
  link: leaf('Link'),
  tooltip: (props, children) => node('Tooltip', props, [children]),
  meter: leaf('Meter'),
  ring: leaf('Ring'),
  countdown: leaf('Countdown'),
  relativeTime: leaf('RelativeTime'),
  stat: leaf('Stat'),
  barChart: leaf('BarChart'),
  lineChart: leaf('LineChart'),
  sparkline: leaf('Sparkline'),
  jsonView: leaf('JsonView'),
  button: leaf('Button'),
  iconButton: leaf('IconButton'),
  input: leaf('Input'),
  textarea: leaf('Textarea'),
  password: leaf('Password'),
  search: leaf('Search'),
  numberField: leaf('NumberField'),
  select: leaf('Select'),
  combobox: leaf('Combobox'),
  checkbox: leaf('Checkbox'),
  switch: leaf('Switch'),
  radioGroup: leaf('RadioGroup'),
  segmented: leaf('Segmented'),
  slider: leaf('Slider'),
  datePicker: leaf('DatePicker'),
  tagInput: leaf('TagInput'),
  pathPicker: leaf('PathPicker'),
  form: container('Form'),
  field: container('Field'),
  list: leaf('List'),
  tree: leaf('Tree'),
  table: leaf('Table'),
  menu: (props, trigger) => node('Menu', props, [trigger]),
  popover: (props, trigger, content) => node('Popover', props, [trigger, content]),
  toast: (message, options = {}) => { calls.toasts.push({ message, kind: options.kind ?? 'info' }); },
  confirm: async () => true,
  prompt: async () => null,
  pick: async () => null,
  pickFile: async () => fixtures.pickFile,
  pickFolder: async () => null,
  pickSaveLocation: async () => fixtures.pickSave,
  showDialog: async options => {
    const state = { closed: false };
    const draw = () => { calls.dialogTree = options.render?.({ close: () => { state.closed = true; }, invalidate: () => draw() }) ?? null; };
    draw();
    return undefined;
  },
  withProgress: async (options, task) => task({ report() {}, signal: { aborted: false } }),
};

function disposable(fn) {
  return { dispose: fn ?? (() => {}) };
}

export const commands = {
  register(id, handler) {
    calls.commands.set(id, handler);
    return disposable(() => calls.commands.delete(id));
  },
  execute: async (id, ...args) => calls.commands.get(id)?.(...args),
  list: async () => [...calls.commands.keys()],
};

export const views = {
  register(id, impl) {
    calls.views.set(id, impl);
    return disposable(() => calls.views.delete(id));
  },
};

export const panels = {
  register(id, impl) {
    calls.panels.set(id, impl);
    return disposable(() => calls.panels.delete(id));
  },
  setBadge(panelId, text, options = {}) {
    calls.badges.push({ panelId, text, ...options });
  },
  open: async panelId => { calls.openedViews.push(panelId); },
};

export const sidebar = {
  registerSection(id, impl) {
    calls.views.set(`sidebar:${id}`, impl);
    return disposable(() => calls.views.delete(`sidebar:${id}`));
  },
  registerLayout: (id, impl) => {
    calls.views.set(`layout:${id}`, impl);
    return disposable();
  },
};

export const statusBar = {
  create(id) {
    const item = {
      id,
      onClick: undefined,
      popover: undefined,
      update(state) { calls.status.push({ id, state }); },
      dispose() {},
    };
    calls.statusBarItem = item;
    return item;
  },
};

export const layout = {
  current: undefined,
  onDidChange: () => disposable(),
  applyPreset: async () => true,
  setPrimarySidebarExpanded: async () => true,
};

export const mcp = {
  registerTool(id, impl) {
    calls.tools.set(id, impl);
    return disposable(() => calls.tools.delete(id));
  },
  registerServer: () => disposable(),
  listServers: async () => [],
};

export const agents = {
  list: async () => fixtures.agents,
  launch: async (agentId, options = {}) => {
    if (fixtures.failLaunch) throw new Error(fixtures.failLaunch);
    calls.launches.push({ agentId, options });
    return fixtures.launchId;
  },
  launchOnSurface: async (agentId, options = {}) => agents.launch(agentId, options),
  registerContextProvider(id, impl) {
    calls.contextProviders.set(id, impl);
    return disposable(() => calls.contextProviders.delete(id));
  },
  registerLaunchContributor: () => disposable(),
  registerApprovalHook: () => disposable(),
  onSignal: () => disposable(),
  lastSignal: () => null,
  sessions: [],
  deniedPermissions: [],
  grantPermissions: true,
};

export const bots = {
  list: async () => fixtures.bots,
  get state() { return { mode: true, attention: 0, working: false }; },
  onDidChange: () => disposable(),
  select: async () => true,
  setMode: async () => true,
};

export const sessions = {
  list: async () => fixtures.sessions,
  active: undefined,
  sendPrompt: async (itemId, prompt) => { calls.sessionPrompts.push({ itemId, prompt }); return true; },
  cancel: async itemId => { calls.cancelledSessions.push(itemId); return true; },
  onDidStartSession: () => disposable(),
  onDidEndSession: listener => { calls.sessionEnded.push(listener); return disposable(); },
  onDidStartTurn: () => disposable(),
  onDidFinishTurn: listener => { calls.turnFinished.push(listener); return disposable(); },
  onDidChangeState: () => disposable(),
};

/** Test helpers: fire the host session events the plugin subscribed to. */
export function emitTurnFinished(payload) {
  for (const listener of calls.turnFinished) listener(payload);
}
export function emitSessionEnded(payload) {
  for (const listener of calls.sessionEnded) listener(payload);
}

export const projects = {
  get current() {
    return fixtures.projects.find(project => project.id === fixtures.currentProjectId) ?? undefined;
  },
  onDidChangeCurrent: () => disposable(),
  onDidChangeProjects: () => disposable(),
  all: async () => fixtures.projects,
  groups: async () => [],
  items: async () => [],
  select: async projectId => {
    calls.selectedProjects.push(projectId);
    fixtures.currentProjectId = projectId;
    return true;
  },
};

export const workspace = {
  activate: async itemId => { calls.openedViews.push(itemId); return true; },
  openView: async viewId => { calls.openedViews.push(viewId); },
  openFile: async () => true,
  activate: async () => true,
  close: async () => true,
  items: async () => [],
  activeItem: undefined,
  onDidChangeActiveItem: () => disposable(),
};

export const net = { fetch: async () => { throw new Error('mock net.fetch'); } };
const files = new Map();
export const fs = {
  readText: async path => {
    const key = String(path);
    if (!files.has(key)) throw new Error(`mock fs: ${key} does not exist`);
    return files.get(key);
  },
  readBytes: async path => new Uint8Array(Buffer.from(await fs.readText(path), 'utf8')),
  writeText: async (path, text) => { files.set(String(path), String(text)); return true; },
  writeBytes: async (path, bytes) => { files.set(String(path), Buffer.from(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)).toString('base64')); return true; },
  createDirectory: async () => {},
  exists: async path => files.has(String(path)),
  delete: async path => files.delete(String(path)),
};
export function seedFile(path, content) { files.set(String(path), content); }
export function readFile(path) { return files.get(String(path)); }
export const process = {
  run: async (program, args = []) => {
    calls.process.push({ program, args });
    const outIndex = args.indexOf('-o');
    const outPath = outIndex >= 0 ? String(args[outIndex + 1]) : '';
    if (fixtures.tapdPages) {
      const bodyIndex = args.indexOf('--data-binary');
      const bodyPath = bodyIndex >= 0 ? String(args[bodyIndex + 1]).replace(/^@/, '') : '';
      let page = 1;
      try {
        page = Number(JSON.parse(files.get(bodyPath)).page) || 1;
      } catch {
        page = 1;
      }
      const payload = fixtures.tapdPages[page - 1] ?? { data: { stories_list: [], total_count: 0, page } };
      if (outPath) files.set(outPath, JSON.stringify(payload));
      return { exitCode: 0, stdout: '200', stderr: '' };
    }
    if (fixtures.tapdJson) {
      if (outPath) files.set(outPath, JSON.stringify(fixtures.tapdJson));
      return { exitCode: 0, stdout: '200', stderr: '' };
    }
    return { exitCode: 0, stdout: '', stderr: '' };
  },
};
export const secrets = {
  get: async key => (key === 'tapd_cookie' ? (fixtures.secretCookie || undefined) : undefined),
  set: async (key, value) => {
    if (key === 'tapd_cookie') fixtures.secretCookie = String(value ?? '');
    return true;
  },
  delete: async () => true,
};
export const shell = {
  open: async url => { calls.shells.push(String(url)); return true; },
};
export const notifications = { show: async () => true };
export const permissions = {
  has: key => !fixtures.deniedPermissions.includes(key),
  request: async key => {
    calls.permissionRequests.push(key);
    return fixtures.grantPermissions !== false;
  },
  onDidChange: () => disposable(),
};
export const scheduler = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearTimer: handle => clearTimeout(handle),
};

export function resetCalls() {
  calls.toasts.length = 0;
  calls.launches.length = 0;
  calls.process.length = 0;
  calls.shells.length = 0;
  calls.permissionRequests.length = 0;
  fixtures.deniedPermissions = [];
  fixtures.grantPermissions = true;
  calls.selectedProjects.length = 0;
  calls.sessionPrompts.length = 0;
  calls.cancelledSessions.length = 0;
  calls.turnFinished.length = 0;
  calls.sessionEnded.length = 0;
  calls.dialogTree = null;
  configValues.clear();
  fixtures.pickFile = null;
  fixtures.pickSave = null;
  fixtures.secretCookie = '';
  fixtures.tapdJson = null;
  fixtures.tapdPages = null;
  fixtures.sessions = [];
  fixtures.failLaunch = null;
  fixtures.currentProjectId = null;
  fixtures.launchId = 'item-1';
  fixtures.projects = [];
  calls.commands.clear();
  calls.views.clear();
  calls.panels.clear();
  calls.tools.clear();
  calls.contextProviders.clear();
  calls.badges.length = 0;
  calls.status.length = 0;
  calls.openedViews.length = 0;
  calls.statusBarItem = null;
}

/** A ctx whose globalState lives in memory, for one activation. */
export function createContext() {
  const global = new Map();
  return {
    id: 'mrsealhh.todo',
    version: '0.1.0',
    pluginPath: '/tmp/octo-todo',
    dataPath: '/tmp/octo-todo-data',
    tmpPath: '/tmp/octo-todo-tmp',
    subscriptions: [],
    globalState: {
      async get(key) { return global.get(key); },
      async set(key, value) { global.set(key, JSON.parse(JSON.stringify(value))); },
      async delete(key) { global.delete(key); },
    },
    projectState: () => ({ async get() {}, async set() {}, async delete() {} }),
    log: { info() {}, warn() {}, error() {} },
    __global: global,
  };
}

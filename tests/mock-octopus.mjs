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
  pickFile: async () => null,
  pickFolder: async () => null,
  pickSaveLocation: async () => null,
  showDialog: async options => {
    const state = { closed: false };
    const api = { close: () => { state.closed = true; }, invalidate: () => {} };
    options.render?.(api);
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
  registerContextProvider(id, impl) {
    calls.contextProviders.set(id, impl);
    return disposable(() => calls.contextProviders.delete(id));
  },
  registerLaunchContributor: () => disposable(),
  registerApprovalHook: () => disposable(),
  list: async () => [],
  launch: async () => 'item',
  launchOnSurface: async () => 'item',
  onSignal: () => disposable(),
  lastSignal: () => null,
  sessions: [],
};

export const sessions = {
  list: async () => [],
  active: undefined,
  onDidStartSession: () => disposable(),
  onDidEndSession: () => disposable(),
  onDidStartTurn: () => disposable(),
  onDidFinishTurn: () => disposable(),
  onDidChangeState: () => disposable(),
};

export const projects = {
  current: undefined,
  onDidChangeCurrent: () => disposable(),
  onDidChangeProjects: () => disposable(),
  all: async () => [],
  groups: async () => [],
  items: async () => [],
  select: async () => true,
};

export const workspace = {
  openView: async viewId => { calls.openedViews.push(viewId); },
  openFile: async () => true,
  activate: async () => true,
  close: async () => true,
  items: async () => [],
  activeItem: undefined,
  onDidChangeActiveItem: () => disposable(),
};

export const net = { fetch: async () => { throw new Error('mock net.fetch'); } };
export const fs = {
  readText: async () => { throw new Error('mock fs.readText'); },
  writeText: async () => true,
  exists: async () => false,
};
export const process = { run: async () => ({ exitCode: 0, stdout: '', stderr: '' }) };
export const secrets = { get: async () => undefined, set: async () => true, delete: async () => true };
export const shell = { open: async () => true };
export const notifications = { show: async () => true };
export const permissions = { has: () => true, request: async () => true, onDidChange: () => disposable() };
export const scheduler = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearTimer: handle => clearTimeout(handle),
};

export function resetCalls() {
  calls.toasts.length = 0;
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

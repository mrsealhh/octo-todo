# Octo Todo — 开发约定

Octopus 插件 `mrsealhh.todo`：个人每日待办面板。UI 由 `main.js` 的 `ui.*` 树搭建，宿主是 Avalonia + Arc 控件。

## 文件

- `core.js`：纯数据逻辑（日期、排序、顺延、项目、统计、Agent JSON）。**不得 import `octopus`**，必须能在 Node 里裸跑。
- `main.js`：视图 / 面板 / 侧栏 / 状态栏 / 命令 / MCP 工具 / `@todo` 上下文。
- `plugin.json`：manifest（权限、配置、贡献点、工具 schema）。
- `tests/core.test.mjs`：数据逻辑单元测试；`tests/plugin.test.mjs`：用 `tests/mock-octopus.mjs` 在 Node 里跑真实 `main.js`。
- `tools/package.mjs`：打 `.octoplugin`（纯 Node 实现的 zip）。
- `portability.js`：CSV / Markdown / JSON / XLSX 解析与生成（自带 zip/DEFLATE 解压，**不得 import `octopus`**）。
- `docs/design.md`：产品与视觉规范，改 UI 前先读。

## 硬性约束（宿主行为决定的，别踩）

1. **列表主体不写死宽度**：宽视口用 880，窄视口必须 `width: 'fill'` + `grow: 1`，否则行尾菜单会被右侧面板遮住。
2. **所有输入控件的值要靠 `rev` 才能重置**：宿主只在首渲染或 `rev` 变化时套用 `value`。清空输入、清除日期后必须 `rev += 1` 再 `invalidate()`。
3. **点击区域不要嵌套**：`ui.row` 的 `onClick` 不会阻止冒泡，嵌套可点击行会同时触发。勾选框与「打开编辑」必须放在**兄弟节点**上（当前：勾选是独立小行，标题列单独 `onClick`），不要在外层行和内部行同时挂 `onClick`。
4. **对话框自己滚动**：`ui.column({ height: 470 })` + `ui.scroll({ direction: 'vertical', grow: 1 })` + 底部固定操作栏；不要让宿主裁掉内容。
5. **间距单位不是像素**：`gap` / `padding` 的 1 = 4px；`width` / `height` / `radius` 是**像素**。混用是最常见的视觉 bug。
6. **颜色只用 token**：`accent / success / warning / danger / secondary`、表面 `surfaceMuted`、边框 `subtle/default/strong`。不要写死十六进制，否则暗色主题会瞎。
7. **数据只落 `ctx.globalState` 的 `todo.data.v1`**：`normalizeStore()` 必须能读旧版本；每次结构变化都要加迁移与测试。
8. **`saveSoon()` 防抖 350ms**；`commit()` = 保存 + 可选 toast + 全部 surface 失效。不要在循环里直接 `await persist()`。

## 执行闭环（v0.2）

- 状态机在 `core.js`：`none → running → review → accepted | rework → running | failed`。**不要**在 `main.js` 里直接改 `task.dispatch.state`，一律走 `startRun / attachRunSession / finishRun / submitReport / acceptRun / rejectRun`。
- **brief 必须在 `startRun()` 之前构建**：`startRun` 会把上一轮 `feedback` 消费进 history 并清空；顺序反了，打回反馈就不会进入下一轮提示词。
- `agents.launch` 只在**当前项目**里工作：派发前 `projects.select(projectId)` 并轮询 `projects.current.id`（最多 3s）；切换失败要立刻 `finishRun({error})`，不能把任务留在 running。`workingDirectory` **只在本地项目上传**（`locationKind === 'local'`）：宿主对云主机/SSH 项目会拒绝任何自定义目录（`Custom "workingDirectory" is only allowed for local projects.`），远端项目交给宿主用它自己的目录。
- 报告只走 `todo_report` MCP 工具（`submitReport`）；不要试图从 session 事件里取最终消息——`sessions.turnFinished` 的载荷没有正文。
- 会话事件：`sessions.onDidFinishTurn` 结束本轮（`cancelled` / `error` / `auth-required` 判失败），`sessions.onDidEndSession` 兜底仍在 running 的任务。用 `dispatch.sessionId` 反查任务，`sessionId` 在 launch 返回后才写入。
- 取消：`sessions.cancel(itemId)` + `finishRun({stopReason:'cancelled'})`；不要把取消当成失败重试。
- 「通过」默认只验收（状态 accepted），需要完成任务时传 `complete: true`；打回必须带反馈并立刻重新执行。
- Bot 触发 = MCP `todo_dispatch`（`trigger:'bot'`）；插件**不能**直接给 Bot 聊天发消息，这是宿主边界，不要伪造。

## 执行池与随机分配（v0.3）

- 池子在 `store.settings.pool`，目标字段见 `core.js` 的 `emptyPoolTarget()`；`kind` 只有 `agent` / `bot`。
- 选择目标一律走 `pickPoolTarget()`（random 按 weight、leastBusy、roundRobin），不要自己写随机；`excludeIds` 保证一次计划里一个目标只接一条。
- 正在运行的任务会占用 `projectId|workspacePath`，`busyWorkspaces()` 防止两个 Agent 在同一个 checkout 并发；工作区路径来自 `projects.all().workspaces`。
- 分配只写 `task.dispatch` 的配置与 `assignment`，状态置 `queued`；真正启动仍走 `runTask()`（`workingDirectory = workspacePath || project.path`）。
- Bot 目标不启动 Agent：任务留在 `queued`，等 Bot 调 `todo_claim` 拿到 brief 后自己 `todo_dispatch`。插件**不能**直接给 Bot 聊天发消息，别假装可以。
- 自动执行（`settings.autopilot`）只在 `mode==='auto'` 时跑：启动 5 秒后一次 + 每 15 分钟一次；先补跑 `queuedAgentTasks`，再给 `autopilotCandidates` 分配，受 `limit - running` 约束。
- 随机预览必须 `dryRun: true`：roundRobin 预览不能推进 `assignCursor`。
- 改池子 UI 后记得 `commit()` + `invalidate()`；不要每改一个权重就 `persist()`（用 `saveSoon`）。

## 执行池 / 随机分配（v0.3）

- 执行池在 `store.settings.pool`（`core.js` 的 `addPoolTarget / updatePoolTarget / removePoolTarget / poolTargets`）；不要在 `main.js` 里直接改数组。
- 目标两种：`agent`（必须 projectId + agentId，可选 `workspacePath` 指向项目分支工作区）和 `bot`（只登记 botId/botName，任务挂 `queued` 等 Bot 领取）。
- 分配策略只在 `pickPoolTarget()` 里实现：`random`（按 weight）、`leastBusy`、`roundRobin`（`settings.assignCursor`）。预览必须传 `dryRun: true`，不要推进 cursor。
- 同一个 `projectId + workspacePath` 同一时间只跑一个任务（`busyWorkspaces()`）；`planAssignments` 通过 `excludeIds` 保证一次分配不重复用目标。
- 自动执行：`settings.autopilot = { mode, limit, strategy }`，由 `startAutopilotTimer()` 驱动；`runAutopilot()` 是唯一入口（定时器、对话框、MCP 工具都走它），**不要**另写一套派发循环。
- `runAutopilot` 先启动已分配未启动的 `queuedAgentTasks`，再分配新的；并发上限按 `limit - runningTaskCount` 计算，Bot 目标不占执行槽。
- Bot 串联：`todo_claim` 领取 `dispatch.botId` 匹配的 queued 任务（不够时领未分配的），返回 `buildBrief`；Bot 再用 `todo_dispatch` 启动。插件**不能**直接给 Bot 聊天发消息。
- 运行配置在 manifest：`autopilot` / `autopilotLimit` / `autopilotStrategy` / `coordinatorBot`；设置对话框写 config 与 store 两处。
- `bots.list()` 需要 `"bots": "read"`；失败要吞掉（返回空列表），不能阻塞面板。

## 批量、视图与容量（v0.5）

- 批量操作只在勾选模式下出现：`uiState.selectMode` + `uiState.selected`（任务 id 数组）。全选用 `selectedVisibleIds()`，只选当前可见且未完成的。
- 完成/顺延/删除一律走 `core.js` 的 `completeTasks / moveTasksToDay / deleteTasks`；删除后把 `snapshots` 放进 toast 撤销，用 `restoreTasks` 还原（按原 index 插回）。
- 批量分配复用 `openAutoAssignDialog(ids)`，不要再写一套分配逻辑。
- 视图存 `store.settings.views`（`addView / removeView / viewMatches`），只捕获 `filter / projectId / query`；应用的唯一实现是 `openViewsDialog` 的「应用」，不要复制到别处。
- 预计工时：`task.estimate` 分钟，`0 = 未填`，范围 0–1440；解析用 `parseEstimate`（`45m` / `1.5h` / `90分钟`），展示用 `formatMinutes`（`1h30m`）。
- 容量：`store.settings.capacityMinutes`（默认 240），比较逻辑只在 `capacityState()`；超出用 warning 色，不要自己算百分比。
- 快速录入里带单位的时长 token（`1.5h`）算工时，纯数字留给日期/标题，别抢。

## 容量排队（v0.6）

- 自动执行的挑选只走 `planAutopilot()`：基线是「今天已完成 + running/queued 任务的预计工时」，剩下的才分给候选；**不要**用 `capacityState.planned` 当基线（会把候选自己重复计入）。
- `capacityMinutes === 0` 表示关闭容量限制；`settings.capacityGuard=false` 或 `respectCapacity=false` 时整体不限制。
- 估算为 0 的任务视为「未知工时」，永远允许启动；有估算且超出剩余容量的进 `capacitySkipped`，留给手动或下一轮。
- `queued` 状态不再进入 `autopilotCandidates`：它应该由「先启动已分配」这一步消费，避免重复分配。
- 一轮结束（回合完成/失败）、验收、批量完成后调用 `scheduleAutopilotTopUp()`（4 秒防抖），只在 `autopilot.mode==='auto'` 时生效。
- 池子负载用 `poolLoad()` 展示；不要为此新增运行状态字段。

## 提醒、日报与 TAPD 增量（v0.11）

- 提醒只在 `reminderDue(store, now)` 为真时发一次：`settings.reminders.{enabled,time,lastShownDay}`；发出后立刻写 `lastShownDay`，用系统 `notifications.show`，失败静默。
- 提醒检查在启动 2 秒后一次 + 每 5 分钟；定时器 `unref`，`deactivate` 清理。
- `todo_digest` 与提醒共用 `dailyDigest()` + `digestMarkdown()`；不要另写一套统计。
- TAPD 翻页最多 4 页（`tapdFetchStories({maxPages})`），按 id 去重；`parseStoryList` 的 `total` 决定是否继续，不要用「本页不足 50 条」判断（TAPD 的 total 可能更大）。
- 增量靠 `story.modified` 与 `task.external.modified` 字符串比较（TAPD 是 `YYYY-MM-DD HH:mm:ss`）；导入时把 modified 写回 `external`。没有 modified 的旧数据按「已导入」处理，不标记更新。
- 导入完成写 `settings.tapdSync = {lastAt, workspaceId}`。

## 模块拆分（v1.0）

- `main.js`：视图、面板、命令、执行/复核、设置、导入导出、池与视图；仍是大头。
- `week.js`：周视图，`renderWeekBoard(deps)`；`tapd-ui.js`：TAPD 导入对话框，`openTapdImportDialog(deps)`。
- 拆分模块**不得 import `octopus`**，宿主 API（fs/proc/secrets/config/permissions）一律通过 deps 注入；可 import 纯模块（`tapd.js`、`portability.js`）。
- 改动模块时同步：`tests/plugin.test.mjs` 的 import 重写、`tools/package.mjs` 的 RUNTIME、`tools/host-smoke` 的文件列表。
- `tapd-ui.js` 的 `ensureTapdAccess(deps)` 在每次拉取前调用 `permissions.has/request`；manifest 里 `secrets/process/shell` 已标 `optional: true`，不要在激活时申请。
- 不要在模块里捕获 `store` 的旧引用：deps 每次调用时组装（见 `openTapdImportDialog` 包装）。

## 周视图模块（v0.11）

- 周视图在 `week.js`，通过 `renderWeekBoard(deps)` 注入 `ui/t/store/uiState/...`；`main.js` 的 `renderWeekBoard()` 只是组装 deps。
- 改动周视图时必须同步：`tests/plugin.test.mjs` 的 import 重写、`tools/package.mjs` 的 RUNTIME、`tools/host-smoke` 的文件列表。
- 不要在 `week.js` 里 import `octopus` 或 `core.js`；保持纯 UI + deps，方便测试和后续再拆。

## 标签、阻塞与计时（v0.10）

- `tags` 最多 8 个、长度 ≤24、去重（不区分大小写）、自动去掉前导 `#`；只用 `normalizeTags`（内部）与 `updateTask`/`addTask`，不要手写清洗。
- `blocked` ∈ `'' | waiting | review | blocked`；**`autopilotCandidates` 必须过滤非空 blocked**，手动 ▶ 不受限。
- 计时：`spentSeconds` 是累计值，`timerStartedAt` 是当前段起点；`elapsedSeconds()` 是唯一读法；完成（`setTaskDone`）会停表。
- 启动时 `pauseAllTimers(store)`：把跨重启的时间收进 `spentSeconds`，避免把睡觉时间算进去。
- 预览/渲染显示计时用 30 秒 `timerTicker` 触发 `refreshSurfaces`；ticker 要 `unref`（测试/宿主都不应被挂住），deactivate 清理。
- 周视图只读 + 拖拽：`uiState.viewMode='day'|'week'`；周列 `onDrop` 调 `updateTask(taskId,{day})`，不要另建移动逻辑；点日期标题先设 `viewMode='day'` 再 `goDay`。
- 跨天对话框（`moveTasksDialog`）统一处理单条与批量；批量操作后被清空的选择集由它负责。

## 队列可靠性（v0.9）

- 启动时 `reconcileRunsOnStart()`：用 `sessions.list()` 对账；**会话不存在 → failed（中断）**，存在但 `isTurnActive!==true` → review。只跑一次，失败（无权限/接口不可用）静默跳过，不能阻塞 activate。
- `reconcileRuns()` 在 core.js，不改状态机规则；测试覆盖孤儿/空闲/正常三种。
- 并发上限：`settings.autopilot.maxPerAgent / maxPerProject`（默认 2）。`pickPoolTarget` 用 `targetAtCapacity()` 过滤，`planAssignments` 透传，**不要**在 UI 里自己算运行数。
- 绑定优先：`eligibleForTask(task, target)` 只允许绑定项目目标（Bot 目标放行）；`planAssignments` 在没有匹配目标时会**回退**到任意目标，避免任务彻底分不出去。
- 队列解释：容量行用 `planAutopilot().capacitySkipped` 显示「容量 N」，`queuedAgentTasks` 显示「队列 N」；数字必须来自真实计划，不要估。
- `planAssignments` 里 `target` 必须用 `let`（回退重试会重新赋值）。

## 项目绑定与模板（v0.7）

- 绑定字段在 project 上：`bindingProjectId / bindingProjectName / bindingWorkspacePath`，只用 `setProjectBinding()` 改；`normalizeStore` 会保留。
- `resolveDispatchConfig()` 的优先级：任务显式 `dispatch.projectId` → 所属待办项目的绑定 → 上次默认 → 当前项目 → 池中第一个；工作区同理跟随绑定。
- 绑定只在 `openProjectsDialog` 里配置；分组标题的链接按钮只调用 `switchToBoundProject()`，不要复制选择/等待逻辑。
- 模板存 `store.templates`（`addTemplate / removeTemplate / templateToInput`），最多 50；`templateToInput` 只产 `addTask` 输入，不直接落库。
- 模板字段与任务字段同名；套用后计划日固定为今天，其余可编辑。

## TAPD 导入（v0.8）

- `tapd.js` 是**纯模块**（不 import `octopus`）：只做 story 列表的解析、状态/优先级映射、URL 与备注；可单测。
- 请求必须走 `curl -K <config>`（`net.fetch` 会去掉 Cookie）；config 写 `ctx.tmpPath/tapd/`，Cookie 用 `secrets.get('tapd_cookie')`，请求结束删除临时文件。
- 只读需求列表，**不做回写**；导入按 `external.system==='tapd' && external.id` 去重（`taskByExternal`），存在就更新标题/截止/链接。
- 导入的任务写 `external`（system/id/url/workspaceId/title），行内外链用 `shell.open`；不要用标题去重。
- 首次配置弹窗用 `draft.editing`，自动拉取只允许一次（`attempted`），失败不自动重试，避免渲染循环。
- Cookie/项目 ID/姓名：Cookie 只存钥匙串；项目 ID 与姓名存 config（`tapdWorkspaceId/tapdMe`）。不要在日志或 toast 里输出 Cookie。

## 导入导出

- 列定义只在 `portability.js` 的 `COLUMNS` 里改；`taskToRow` 与 `headerRow` 自动跟随，测试会校验键顺序。
- 导出矩阵用 `toMatrix`（按 key），导入用 `rowsToImport`（按表头别名），两者不要混用。
- `.xlsx` 写出是 stored zip（Excel 能打开），读入支持 deflate，所以必须保留自带的 inflate；不要引入第三方包（插件是单文件 JS 运行时）。
- 导入必须先 `planImport` 预览、再 `applyImport` 落库；`new:` 前缀是「待创建项目」的临时标记。
- 匹配顺序：`id` → `标题 + 计划日期 + 项目`；日期解析在 `parseFlexibleDate`，Excel 序列号也支持。
- 文件访问靠 `ui.pickFile` / `ui.pickSaveLocation` 的选择授权（`picked` 作用域），**不要**为此申请 `fs.external`。

## 快速录入、重复与检查项（v0.4）

- 自然语言解析只在 `core.js` 的 `parseQuickAdd / parseNaturalDate`，不要在 UI 里另写正则；日期词覆盖 今天/明天/后天/周X/下周X/M-D/M月D日/YYYY-MM-DD。
- 语法：日期=计划日，`~日期`=截止，`#项目`=项目名，`!重要/!急/!!`=优先级，`*`=焦点；解析后剩余文字是标题，标题为空要让用户重写，不要拿原文兜底。
- 重复任务：`repeat` ∈ daily/weekdays/weekly/monthly；**完成时才生成下一次**（`setTaskDone` 里 `nextOccurrence`），下一次 `focus=false`、检查项重置、截止日期随计划日平移，`parentTaskId` 指回原任务。
- 撤销完成时只删除「由它生成且未完成」的下一次（`spawnedTaskId` + `parentTaskId` 双校验），不要误删用户改过的任务。
- 检查项最多 50 条，纯文本 + done；不自动完成任务。编辑器里就地增删改，保存时过滤空文本。
- 执行开关：`execution` ∈ auto/manual（默认 auto）。**`autopilotCandidates` 会过滤 manual**；手动 ▶ 不受限制。行菜单/编辑框切换，设置里可改新任务默认值。

## 数据语义

- `day` = 计划日（哪天做），`due` = 截止日（最晚何时完），**不可合并**。
- `carried` 只增不减；顺延动作累加一次，撤销时按快照恢复。
- `focus` 同时最多 3 条（`MAX_FOCUS`），在 `toggleFocus()` 里守卫，不要只靠 UI。
- `order` 步长 1024；`reorderTask()` 会整天重排，不要手写中间值。
- 任务 id 形如 `t12`，是 MCP 工具对外的稳定句柄，不要重排或复用。

## UI 质量流程（改界面时）

1. 先按 480 / 768 / 1200 / 1600 四种宽度自查：无横向溢出、无截断错位、行尾菜单可见。
2. 状态覆盖：空列表、只有已完成、100+ 条、超长标题、逾期、顺延 3 次、无项目/多项目、搜索无结果。
3. 改完跑 `node --check main.js && node --test tests/*.test.mjs`，再 `node tools/package.mjs`，版本号 +1。
4. 间距只允许 0.15 / 0.25 / 0.35 / 0.5 / 0.6 / 0.75 / 1 / 1.2 / 1.5 / 2 / 2.5 / 3 这些既有档位。

## 发布

- 打包产物：`mrsealhh.todo-<version>.octoplugin`（zip，≤16 MiB）。
- 市场要求插件 id 的 publisher 与已认领命名空间一致；若 `mrsealhh` 不可用，改成 `<账号>.todo`，并同步 `plugin.json` 里所有 `mrsealhh.todo.*` 与 `main.js` 的 `PLUGIN_ID`。
- 上传入口：`https://octoterm.si/account?view=plugins`。

## 验证命令

```bash
node --check main.js
node --test tests/core.test.mjs tests/plugin.test.mjs
node tools/package.mjs
```

需要验证真实 Jaunt 引擎（宿主序列化、MCP 工具、面板 provider）时，按 `tools/host-smoke/README.md`
把冒烟测试临时复制进 Octopus 的 `tests/Octopus.Plugins.Jaunt.Tests` 跑一次，跑完删除。

## 本机安装位置

已安装副本：`/var/lib/octopus/plugins/mrsealhh.todo/`（修改后需同步 `main.js` / `core.js` / `plugin.json`）。
插件在「设置 → 插件」里启用后才加载；安装副本与源码目录不会自动同步。

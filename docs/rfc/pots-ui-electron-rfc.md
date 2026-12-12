# pots-ui Electron 桌面应用与开源发布技术架构设计（RFC）

## 1. 背景、目标与关键架构决策

### 1.1 设计范围与权限边界
本文档基于已验收定稿的 [pots-ui 产品需求文档](../prd/pots-ui-prd.md) 与 `pi-durable-bot`（`v0.9.3`）真实源码及 `bot.sqlite` 存储结构，冻结 `pots-ui` 正式 Electron 桌面应用的工程目录、共享类型、主进程与 Preload IPC 契约、本机只读 SQLite 解析模型、零远端插件 SSH 采集协议、受限宿主运维机制、深度会话与多级子 Agent 交互规范及 MIT 开源防泄漏门禁。

正式版严格保持以下权限与安全边界：
1. **只读观测主边界**：仅以只读方式访问 `control.sock`、`bot.sqlite` 及 Bot 配置文件（`bot.json`、`bot.json.error`、`AGENTS.md`、`responsibilities.md`、`notes.md`、`memory/MEMORY.md`、`memory/*.md`、`$POTS_HOME/settings.json`、`$POTS_HOME/memory/MEMORY.md`）。不提供创建或删除 Bot、编辑任何配置文件与记忆文件、发送聊天消息或增删定时器与例程的接口。
2. **受限宿主运维范围**：仅允许重启单个 Bot、重启主机 Gateway、扫描本机 `$POTS_HOME`、添加/测试/扫描/移除 SSH 远端主机。
3. **密钥零读取与统一脱敏**：禁止打开、读取或跨进程传输 `$POTS_HOME/secrets/` 目录下任何文件的明文内容；仅通过 `fs.statSync` 探测凭据文件是否存在，在数据层统一格式化为 `<fileName> [secret]`，并对 JSON 与日志文本执行二次敏感模式掩码。
4. **生产集群硬保护锁**：自动化集成测试与 Electron 点击端到端测试默认开启 `POTS_UI_TEST_MODE=1` 与 `POTS_UI_PROTECT_REAL_HOME=1`。主进程边界拦截任何针对本机默认生产目录 `~/.pots` 的 `restartBot` 与 `restartHostGateway` 调用并返回 `ERR_PROTECTED_PRODUCTION_HOME`，真实进程重启验证一律在独立临时夹具 `$POTS_HOME` 中执行。

### 1.2 核心架构方案对比与定案

在冻结契约前，针对三项核心子系统分别比对两种结构方案并确定唯一实现路径：

| 决策域 | 备选方案 A | 选定方案 B | 定案依据 |
| :--- | :--- | :--- | :--- |
| Electron 主进程只读 SQLite 驱动 | 引入原生 C++ 插件 `better-sqlite3`，通过 `@electron/rebuild` 编译与 `asarUnpack` 打包 | 采用 Electron 45 内置 Node 24+ 标准库 `node:sqlite`（`DatabaseSync`），每次读取以 `{ readOnly: true, timeout: 3000 }` 打开短生命周期快照连接并在 `finally` 中立即 `close()` | `pi-durable-bot` 自身即使用 `node:sqlite` `DatabaseSync`；零原生 C++ 编译依赖，消除本地 Node（Vitest 集成测试）与 Electron 内置 Node 之间的 `NODE_MODULE_VERSION` ABI 冲突与 `electron-builder` 打包风险；短连接避免长期持有 WAL 读帧标记阻塞 Gateway checkpoint |
| 数据源模式（`real \| demo`）状态归属 | 将全部演示数据集搬入 Electron 主进程，渲染进程无本地演示适配器 | 主进程持久化权威 `AppRuntimeConfig`（`mode: 'real' \| 'demo'`、`localPotsHomes`）；渲染进程通过 `CompositePotsHostAdapter` 按 `mode` 路由：`real` 走 `window.potsApi` IPC，`demo` 走渲染层 100% 脱敏 `MockPotsHostAdapter` | 保持前后端隔离 `git worktree` 物理边界零交叉（后端主进程无需混入演示假数据，前端可在 `demo` 模式下独立产出 100% 确定性脱敏开源截图）；默认启动优先走 `real` 扫描本机真实 `~/.pots` |
| 深度会话与多级子 Agent 载荷传输 | 在 `getBotDetail(botId)` 中一次性全量返回所有分页与全部子 Agent 的完整 `pi_entries` | 采用「两级摘要 + 按需分页与子 Agent 独立下钻」契约：`getBotDetail` 返回运行快照、分页元数据、当前页最近条目摘要及完整活跃/历史多级 `SubagentTaskNode` 树；点击历史分页、搜索筛选或点击任意子 Agent 时按需调用 `getConversationPageDetail` 与 `getSubagentSessionDetail` | 真实长期运行 Bot 的单库 `pi_entries` 工具输出可达数 MB 至数十 MB；两级按需加载保证切换 Bot 首屏响应在 50ms 量级（SSH 远端 < 300ms），同时支持无损展开任意轮次完整思考、JSON 入参与长文本工具返回 |

---

## 2. 工程目录结构、并发迁移方案与 Electron 安全配置

### 2.1 目标工程目录结构
合并收口并移除 `prototype/` 后的根目录单一工程结构如下：

```text
pots-ui/
├── .gitignore
├── LICENSE
├── README.md
├── README.zh-CN.md
├── package.json
├── electron-builder.yml
├── index.html
├── tsconfig.json
├── tsconfig.main.json
├── tsconfig.renderer.json
├── vite.config.ts
├── vitest.config.ts
├── playwright.config.ts
├── docs/
│   ├── images/                         # 基于 Demo Mode 采集的脱敏高清界面截图
│   ├── prd/
│   │   └── pots-ui-prd.md
│   └── rfc/
│       └── pots-ui-electron-rfc.md
├── src/
│   ├── shared/
│   │   ├── types/
│   │   │   └── pots.ts                 # 前后端唯一共享领域模型与契约类型
│   │   ├── ipcChannels.ts              # IPC 通道名常量、错误码与 Window['potsApi'] 类型
│   │   └── redact.ts                   # 纯函数密钥掩码与路径展示规范化工具
│   ├── main/
│   │   ├── index.ts                    # Electron 生命周期、BrowserWindow 创建、CSP 与导航锁
│   │   ├── runtimeConfig.ts            # userData 配置读写与 POTS_UI_* 环境变量覆盖
│   │   ├── safetyGuard.ts              # 生产 ~/.pots 硬保护锁与路径边界校验
│   │   ├── ipcHandlers.ts              # ipcMain.handle 注册与入参校验器
│   │   ├── collectors/
│   │   │   ├── localCollector.ts       # 本机多 $POTS_HOME、control.sock 与配置文件只读采集
│   │   │   ├── sqliteReader.ts         # node:sqlite 只读快照、Chord Delta 重放、[agy] 与子 Agent 解析
│   │   │   ├── sshConfigParser.ts      # ~/.ssh/config（含 Include）解析与候选主机生成
│   │   │   ├── sshCollector.ts         # /usr/bin/ssh 参数数组零插件探测与远端 node JSON 采集
│   │   │   └── topologyBuilder.ts      # 跨主机具名 Channel 端点聚合与协作连线推导
│   │   └── ops/
│   │       └── hostOps.ts              # 单 Bot 零改配置重启与 Gateway 重启（区分系统服务与夹具）
│   ├── preload/
│   │   └── index.ts                    # contextBridge.exposeInMainWorld('potsApi', ...)
│   └── renderer/
│       ├── main.tsx
│       ├── App.tsx
│       ├── index.css
│       ├── vite-env.d.ts
│       ├── types/
│       │   └── pots.ts                 # 重导出 `export * from '../../shared/types/pots'`
│       ├── services/
│       │   └── potsAdapter.ts          # CompositePotsHostAdapter (real IPC + demo Mock)
│       ├── data/
│       │   ├── hostsAndBots.ts         # 100% 脱敏 3 主机 14 Bots 12 端点演示数据集
│       │   └── botDetails.ts           # 含深度会话与多级活跃/历史子 Agent 树的演示明细
│       ├── utils/
│       │   ├── format.ts
│       │   └── topologyLayout.ts
│       └── components/
│           ├── common/
│           ├── layout/
│           ├── topology/
│           ├── detail/
│           └── modals/
└── tests/
    ├── fixtures/
    │   └── createPotsFixture.ts        # 隔离临时 $POTS_HOME、真实 32 表 SQLite 与可控 Gateway 夹具
    ├── integration/                    # Vitest 自动化集成测试套件（零单元测试）
    └── e2e/                            # Playwright _electron 真实窗口用户点击 E2E 测试套件
```

### 2.2 并行开发物理边界与 `prototype/` 迁移清理规程
1. **并发开发期（Phase 2A）**：
   - 后端分支独占根目录工程配置文件（`package.json`、`electron-builder.yml`、`tsconfig*.json`、`vite.config.ts`、`vitest.config.ts`、`playwright.config.ts`）以及 `src/shared/`、`src/main/`、`src/preload/`、`tests/fixtures/`；期间不修改 `prototype/`。
   - 前端分支独占 `prototype/src/`（将 `prototype/src/types/pots.ts` 与 `prototype/src/services/potsAdapter.ts` 升级对齐本 RFC 第 3 节冻结签名，实现深度会话、多级子 Agent 树、独立会话下钻、数据源切换与空态引导）及根目录 `LICENSE`、`README.md`、`README.zh-CN.md`；期间不修改根目录 `package.json` 与 `src/`。
2. **合入收口期（Phase 2B）**：
   - 将 `prototype/index.html` 迁至根目录 `./index.html`（入口脚本指向 `/src/renderer/main.tsx`）；
   - 将 `prototype/src/*` 整体迁入 `src/renderer/*`，其中 `src/renderer/types/pots.ts` 收敛为单行 `export * from '../../shared/types/pots';` 以保持全部组件相对导入路径零改动；
   - 执行 `git rm -rf prototype` 彻底移除冗余 `prototype/` 目录，确保仓库仅保留单一正式工程源码树。

### 2.3 `package.json` 脚本、构建链路与打包配置
1. **核心依赖与版本基线**：
   - `dependencies`：`@xyflow/react`（`^12.6.0`）、`lucide-react`（`^0.511.0`）、`react`（`^19.1.0`）、`react-dom`（`^19.1.0`）。
   - `devDependencies`：`electron`（`^45.7.0`，内置 Node 24.9+ 原生支持 `node:sqlite`）、`electron-builder`（`^26.18.0`）、`vite`（`^6.3.5`）、`@vitejs/plugin-react`（`^4.5.0`）、`tailwindcss`（`^4.1.7`）、`@tailwindcss/vite`（`^4.1.7`）、`typescript`（`^5.8.3`）、`@types/node`（`^24.9.0`）、`@types/react`（`^19.1.4`）、`@types/react-dom`（`^19.1.4`）、`vitest`（`^5.1.2`）、`@playwright/test`（`^1.66.0`）、`esbuild`（与 Vite 版本对齐，用于打包自包含 CJS Preload）。
2. **标准 `package.json` 脚本约定**：
   - `"main": "dist-electron/main/index.js"`
   - `"type": "module"`
   - `"scripts"`：
     - `"dev"`：构建 `dist-electron/`，启动 Vite 渲染服务（固定绑定 `http://127.0.0.1:18140`，`strictPort: true`）并以 `POTS_UI_DEV_SERVER_URL=http://127.0.0.1:18140` 拉起 Electron。
     - `"typecheck"`：`tsc -p tsconfig.main.json --noEmit && tsc -p tsconfig.renderer.json --noEmit`
     - `"build:main"`：`tsc -p tsconfig.main.json && esbuild src/preload/index.ts --bundle --platform=node --format=cjs --external:electron --outfile=dist-electron/preload/index.cjs`
     - `"build:renderer"`：`vite build`（`vite.config.ts` 必须设置 `base: './'` 与 `build.outDir: 'dist/renderer'`，确保生产环境 `win.loadFile` 通过 `file://` 协议加载相对静态资源零 404）
     - `"build"`：`npm run typecheck && npm run build:main && npm run build:renderer`
     - `"test:integration"`：`POTS_UI_TEST_MODE=1 POTS_UI_PROTECT_REAL_HOME=1 vitest run --config vitest.config.ts`
     - `"test:e2e"`：`npm run build && POTS_UI_TEST_MODE=1 POTS_UI_PROTECT_REAL_HOME=1 playwright test --config playwright.config.ts`
     - `"pack"`：`npm run build && electron-builder --dir`
3. **`electron-builder.yml` 零踩坑打包约定**：
   - `appId: io.ninehills.pots-ui`
   - `productName: pots-ui`
   - `directories.output: release`
   - `files`: `["dist/renderer/**/*", "dist-electron/**/*", "package.json"]`（显式排除 `tests/`、`docs/`、`.agent/`）
   - `mac`: `target: ["dir"]`, `identity: "-"`（默认 ad-hoc 签名，无需本机配置 Apple Developer 付费证书即可在 macOS arm64 完成正式 `.app` 打包与启动验证）。

### 2.4 Electron 窗口规格与进程隔离安全配置
主进程创建 `BrowserWindow` 时强制执行以下安全基线：
1. **窗口参数**：默认尺寸 `1440 × 900`（支持调整至 `1280 × 800`，最小尺寸 `minWidth: 1200, minHeight: 760`），`backgroundColor: '#F4F6F9'`，`show: false` 并在 `ready-to-show` 时平滑显示，防止首屏白屏闪烁。
2. **`webPreferences` 强隔离配置**：
   - `contextIsolation: true`
   - `nodeIntegration: false`
   - `sandbox: true`（Preload 编译为独立无外部依赖的 CommonJS `dist-electron/preload/index.cjs`，完整兼容 Chromium 渲染进程沙箱）
   - `webSecurity: true`
   - `allowRunningInsecureContent: false`
   - `spellcheck: false`
3. **外部导航与弹窗阻断**：
   - `webContents.setWindowOpenHandler(() => ({ action: 'deny' }))`；
   - `webContents.on('will-navigate', (event) => event.preventDefault())`。
4. **Content-Security-Policy（CSP）**：
   - 生产模式（`file://`）：通过 `session.defaultSession.webRequest.onHeadersReceived` 或 `index.html` `<meta http-equiv="Content-Security-Policy">` 施加：`default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'`。
   - 开发模式（`POTS_UI_DEV_SERVER_URL`）：仅在开发态放行 `connect-src 'self' http://127.0.0.1:18140 ws://127.0.0.1:18140`。

---

## 3. 冻结共享类型与 IPC / `PotsHostAdapter` 契约

### 3.1 IPC 通道命名规范与错误码定义（`src/shared/ipcChannels.ts`）
所有 IPC 调用统一采用 `ipcRenderer.invoke` / `ipcMain.handle` 异步请求响应模型，通道名统一采用 `pots:<domain>:<action>` 三段式常量：

```typescript
export const POTS_IPC_CHANNELS = {
  RUNTIME_GET_CONFIG: 'pots:runtime:get-config',
  RUNTIME_UPDATE_CONFIG: 'pots:runtime:update-config',
  CLUSTER_GET_SNAPSHOT: 'pots:cluster:get-snapshot',
  CLUSTER_GET_INTERBOT_MESSAGES: 'pots:cluster:get-interbot-messages',
  CLUSTER_GET_GLOBAL_TOKENS: 'pots:cluster:get-global-tokens',
  CHANNEL_GET_OVERVIEW: 'pots:channel:get-overview',
  BOT_GET_DETAIL: 'pots:bot:get-detail',
  BOT_GET_CONVERSATION_PAGE: 'pots:bot:get-conversation-page',
  BOT_GET_SUBAGENT_TREE: 'pots:bot:get-subagent-tree',
  BOT_GET_SUBAGENT_SESSION: 'pots:bot:get-subagent-session',
  HOST_SCAN_LOCAL: 'pots:host:scan-local',
  SSH_GET_CANDIDATES: 'pots:ssh:get-candidates',
  SSH_TEST_CONNECTION: 'pots:ssh:test-connection',
  SSH_ADD_HOST: 'pots:ssh:add-host',
  SSH_REMOVE_HOST: 'pots:ssh:remove-host',
  OPS_RESTART_BOT: 'pots:ops:restart-bot',
  OPS_RESTART_GATEWAY: 'pots:ops:restart-gateway',
  EVENT_CLUSTER_UPDATED: 'pots:event:cluster-updated',
} as const;

export type PotsIpcChannel = (typeof POTS_IPC_CHANNELS)[keyof typeof POTS_IPC_CHANNELS];

export type PotsIpcErrorCode =
  | 'ERR_NOT_FOUND'
  | 'ERR_INVALID_INPUT'
  | 'ERR_SQLITE_BUSY'
  | 'ERR_SQLITE_CORRUPT'
  | 'ERR_SSH_AUTH'
  | 'ERR_SSH_TIMEOUT'
  | 'ERR_SSH_REMOTE_NODE'
  | 'ERR_GATEWAY_NOT_RUNNING'
  | 'ERR_OPS_TIMEOUT'
  | 'ERR_PROTECTED_PRODUCTION_HOME';
```

当主进程抛出可预期业务错误时，错误消息以 `[<PotsIpcErrorCode>] <可读中文说明>` 前缀编码，方便集成测试与前端 Toast 精确提取错误类别。

### 3.2 共享领域类型完整增量规范（`src/shared/types/pots.ts`）
在完整保留第一阶段既有全部接口（`Host`、`Bot`、`BotChannelBinding`、`Channel`、`ChannelPlatformGroup`、`TopologyEdge`、`ActiveChildTask`、`BotTimerRecord`、`BotRoutineRecord`、`BotRoutineRunRecord`、`BotWakeRecord`、`LiveSession`、`ConversationEntryItem`、`ConversationPageSegment`、`ConversationHistory`、`SpanNode`、`SpanTrace`、`TokenUsageBucket`、`ModelTokenDistribution`、`TokenUsageMetric`、`MemoryIndexItem`、`BotConfigBundle`、`InterBotMessage`、`ChannelPlaceItem`、`ChannelMessage`、`SshCandidateHost`、`SshConnectionInput`、`SshTestStep`、`SshTestResult`、`ChannelOverviewBundle`、`GlobalClusterSnapshot`、`TopologyFilters`、`TraceFocusIntent`、`TraceReturnContext`、`MessageFilterIntent`、`ToastMessage`）且字段名零破坏的前提下，冻结以下新增与扩展类型：

```typescript
export type DataSourceMode = 'real' | 'demo';

export interface LocalHomeProbeSummary {
  readonly hostId: string;
  readonly potsHome: string;
  readonly displayPath: string;
  readonly exists: boolean;
  readonly gatewayRunning: boolean;
  readonly botCount: number;
}

export interface AppRuntimeConfig {
  readonly mode: DataSourceMode;
  readonly localPotsHomes: readonly string[];
  readonly effectiveLocalHomes: readonly LocalHomeProbeSummary[];
  readonly pollIntervalMs: number;
  readonly isTestMode: boolean;
  readonly protectedRealHome: boolean;
}

export interface AppRuntimeConfigPatch {
  readonly mode?: DataSourceMode;
  readonly localPotsHomes?: readonly string[];
  readonly pollIntervalMs?: number;
}

export type SubmissionRawStatus = 'queued' | 'placed' | 'done' | 'unanswered';
export type SubmissionUiStatus = 'queued' | 'running' | 'completed' | 'failed' | 'aborted';

export interface SubmissionQueueItem {
  readonly id: number;
  readonly conversationId: number;
  readonly requestId?: string;
  readonly submissionType: 'input' | 'write' | 'continue';
  readonly rawStatus: SubmissionRawStatus;
  readonly uiStatus: SubmissionUiStatus;
  readonly entryId?: number;
  readonly answerEntryId?: number;
  readonly failureReason?: string;
  readonly failureDetail?: string;
  readonly traceparent?: string;
  readonly timestamp?: number;
}

export type ConversationEntryFilterKind =
  | 'all'
  | 'user'
  | 'thinking'
  | 'tool'
  | 'system'
  | 'error';

export type ToolCallExecutionSource = 'pi-tool' | 'agy-native';

export interface ConversationToolCallDetail {
  readonly callId: string;
  readonly toolName: string;
  readonly source: ToolCallExecutionSource;
  readonly argsJson: string;
  readonly argsPreview: string;
  readonly status: 'running' | 'completed' | 'failed' | 'aborted';
  readonly exitCode?: number;
  readonly isError: boolean;
  readonly durationMs: number;
  readonly resultText: string;
  readonly resultPreview: string;
}

export interface EntryTokenUsageDetail {
  readonly uncachedInput: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly totalInput: number;
  readonly output: number;
  readonly reasoningTokens?: number;
  readonly totalTokens: number;
  readonly costUsd: number;
}

export interface ConversationEntryDetail {
  readonly id: number;
  readonly conversationId: number;
  readonly commitSeq: number;
  readonly kind:
    | 'bot.wake'
    | 'bot.brief'
    | 'bot.model-back'
    | 'pi.user'
    | 'pi.assistant'
    | 'pi.tool-result'
    | 'pi.tool_result'
    | 'pi.system'
    | 'pi.reset'
    | 'pi.compaction'
    | (string & {});
  readonly role: 'user' | 'assistant' | 'toolResult' | 'system';
  readonly filterCategories: readonly Exclude<ConversationEntryFilterKind, 'all'>[];
  readonly timestamp: number;
  readonly head?: number;
  readonly byTaskId?: number;
  readonly wakeMeta?: {
    readonly reason: string;
    readonly place?: string;
  };
  readonly submission?: SubmissionQueueItem;
  readonly model?: string;
  readonly thinkingLevel?: string;
  readonly stopReason?: string;
  readonly durationMs?: number;
  readonly summary: string;
  readonly fullText: string;
  readonly thinkingSummary?: string;
  readonly thinkingText?: string;
  readonly toolCalls: readonly ConversationToolCallDetail[];
  readonly usage?: EntryTokenUsageDetail;
  readonly isError: boolean;
  readonly errorText?: string;
}

export interface ConversationPageMeta {
  readonly pageIndex: number;
  readonly startEntryId: number;
  readonly endEntryId?: number;
  readonly startedAt: number;
  readonly endedAt?: number;
  readonly isCurrent: boolean;
  readonly handoffNote?: string;
  readonly handoffNotesMd?: string;
  readonly notesChars: number;
  readonly entryCount: number;
  readonly toolCallCount: number;
  readonly totalInputTokens: number;
  readonly cacheReadTokens: number;
  readonly outputTokens: number;
  readonly totalCostUsd: number;
}

export interface ConversationPageQuery {
  readonly conversationId?: number;
  readonly pageIndex?: number;
  readonly filterKind?: ConversationEntryFilterKind;
  readonly searchQuery?: string;
  readonly limit?: number;
  readonly cursor?: number;
}

export interface ConversationPageDetail {
  readonly botId: string;
  readonly conversationId: number;
  readonly pages: readonly ConversationPageMeta[];
  readonly activePage: ConversationPageMeta;
  readonly contextWindow: {
    readonly usedTokens: number;
    readonly windowTokens: number;
    readonly compactAtTokens: number;
    readonly turnPageRecommendedTokens: number;
  };
  readonly currentNotesMd: string;
  readonly submissions: readonly SubmissionQueueItem[];
  readonly entries: readonly ConversationEntryDetail[];
  readonly totalMatchedEntries: number;
  readonly nextCursor?: number;
}

export type SubagentStatus =
  | 'running'
  | 'waiting'
  | 'sleeping'
  | 'completed'
  | 'failed'
  | 'aborted'
  | 'stopped';

export type DurableRawTaskStatus =
  | 'pending'
  | 'running'
  | 'waiting'
  | 'sleeping'
  | 'completing'
  | 'terminal';

export interface SubagentTokenUsageSummary {
  readonly totalInputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly outputTokens: number;
  readonly totalTokens: number;
  readonly costUsd: number;
  readonly requestsCount: number;
  readonly toolCallsCount: number;
}

export interface SubagentTaskNode {
  readonly childId: string;
  readonly taskId?: number;
  readonly reporterTaskIds: readonly number[];
  readonly conversationId: number;
  readonly ownerConversationId: number;
  readonly ownerTaskId?: number;
  readonly parentChildId?: string;
  readonly depth: number;
  readonly title: string;
  readonly kind: string;
  readonly status: SubagentStatus;
  readonly rawTaskStatus: DurableRawTaskStatus;
  readonly isActive: boolean;
  readonly abortRequested: boolean;
  readonly background: boolean;
  readonly model: string;
  readonly thinking: ThinkingLevel;
  readonly place?: string;
  readonly routine?: string;
  readonly startedAt: number;
  readonly endedAt?: number;
  readonly stoppedAt?: number;
  readonly durationMs: number;
  readonly brief: string;
  readonly followUpMessagesCount: number;
  readonly waitingMessagesCount: number;
  readonly currentTool?: ActiveChildTask['currentTool'];
  readonly latestProgressSummary?: string;
  readonly resultText?: string;
  readonly resultPreview?: string;
  readonly errorText?: string;
  readonly tokenUsage: SubagentTokenUsageSummary;
  readonly linkedTraceIds: readonly string[];
  readonly children: readonly SubagentTaskNode[];
}

export interface SubagentTreeFilter {
  readonly scope?: 'all' | 'active' | 'history';
  readonly searchQuery?: string;
}

export interface DurableTaskRecordItem {
  readonly id: number;
  readonly conversationId: number;
  readonly ownerTaskId?: number;
  readonly kind: string;
  readonly status: DurableRawTaskStatus;
  readonly abortRequested: boolean;
  readonly background: boolean;
  readonly startedAt?: number;
  readonly endedAt?: number;
  readonly outcomeStatus?: 'completed' | 'failed' | 'aborted' | 'orphaned' | 'faulted';
  readonly errorText?: string;
}

export interface SubagentBreadcrumbItem {
  readonly label: string;
  readonly childId?: string;
  readonly conversationId: number;
}

export interface SubagentSessionDetail {
  readonly botId: string;
  readonly node: SubagentTaskNode;
  readonly ancestryBreadcrumbs: readonly SubagentBreadcrumbItem[];
  readonly entries: readonly ConversationEntryDetail[];
  readonly submissions: readonly SubmissionQueueItem[];
  readonly tasks: readonly DurableTaskRecordItem[];
  readonly traces: readonly SpanTrace[];
}

export interface SubagentFocusIntent {
  readonly intentSeq: number;
  readonly childId: string;
  readonly sourceTab: 'live' | 'history';
}
```

既有接口的向后兼容扩展字段如下：
1. `Bot`：增加可选字段 `readonly folderId?: string`（对应 `$POTS_HOME/bots/<folderId>` 物理目录名；单主机或无跨机重名时 `bot.id === folderId`，跨主机存在同名目录时第二台主机起 `bot.id` 编码为 `${hostId}:${folderId}`，`bot.name` 保持 `bot.json` 原始 `name`）与 `readonly totalSubagentsCount?: number`（活跃 + 历史子 Agent 总数）。
2. `BotDetailBundle`：保留原有 8 个字段，新增：
   - `readonly subagentTree: readonly SubagentTaskNode[];`
   - `readonly submissions: readonly SubmissionQueueItem[];`

### 3.3 冻结 `PotsHostAdapter` 与 `Window['potsApi']` 接口定义
Preload 桥接对象 `window.potsApi` 与前端适配器接口 `PotsHostAdapter` 保持方法签名完全同构：

```typescript
export interface ClusterUpdatedEvent {
  readonly updatedAt: number;
  readonly reason: 'poll' | 'scan' | 'ops' | 'config';
}

export interface PotsHostAdapter {
  getRuntimeConfig(): Promise<AppRuntimeConfig>;
  updateRuntimeConfig(patch: AppRuntimeConfigPatch): Promise<AppRuntimeConfig>;
  getClusterSnapshot(): Promise<GlobalClusterSnapshot>;
  getBotDetail(botId: string): Promise<BotDetailBundle>;
  getConversationPageDetail(
    botId: string,
    query?: ConversationPageQuery,
  ): Promise<ConversationPageDetail>;
  getSubagentTree(
    botId: string,
    filter?: SubagentTreeFilter,
  ): Promise<readonly SubagentTaskNode[]>;
  getSubagentSessionDetail(botId: string, childId: string): Promise<SubagentSessionDetail>;
  getAllInterBotMessages(): Promise<readonly InterBotMessage[]>;
  getChannelOverview(channelId: string): Promise<ChannelOverviewBundle>;
  getGlobalTokensMetric(): Promise<TokenUsageMetric>;
  getSshCandidates(): Promise<readonly SshCandidateHost[]>;
  scanLocalPots(hostId?: string): Promise<{ readonly host: Host; readonly scannedBots: number }>;
  testSshConnection(input: SshConnectionInput): Promise<SshTestResult>;
  addSshHost(input: SshConnectionInput): Promise<{
    readonly host: Host;
    readonly addedBots: readonly Bot[];
    readonly addedEdges: readonly TopologyEdge[];
  }>;
  removeSshHost(hostId: string): Promise<void>;
  restartBot(botId: string): Promise<Bot>;
  restartHostGateway(hostId: string): Promise<{
    readonly host: Host;
    readonly updatedBots: readonly Bot[];
  }>;
  onClusterUpdated?(listener: (event: ClusterUpdatedEvent) => void): () => void;
}

declare global {
  interface Window {
    readonly potsApi?: PotsHostAdapter;
  }
}
```

`CompositePotsHostAdapter` 路由行为约定：
- 在 Electron 环境中（`window.potsApi !== undefined`），初始化时调用 `window.potsApi.getRuntimeConfig()`：
  - 当 `config.mode === 'real'`（默认值）时，全部数据查询与受限运维方法转发至 `window.potsApi`；
  - 当 `config.mode === 'demo'` 时，`getRuntimeConfig` / `updateRuntimeConfig` 仍与主进程同步持久化偏好，其余集群快照、详情、深度会话、子 Agent 下钻与模拟重启转发至内存态 `MockPotsHostAdapter`，确保演示模式完全隔离且不触碰真实 `~/.pots`；
- 在无 Electron 的纯浏览器开发预览环境中（`window.potsApi === undefined`），自动回退至 `mode: 'demo'` 与 `MockPotsHostAdapter`。

---

## 4. 本机 `$POTS_HOME` 扫描、SQLite 只读解析与脱敏刷新机制

### 4.1 本机 `$POTS_HOME` 发现、`gateway.pid` 与 `control.sock` 协议
1. **`$POTS_HOME` 路径解析优先级**：
   - 若环境变量 `POTS_UI_LOCAL_HOMES` 非空（支持 JSON 字符串数组或 `path.delimiter` 分隔路径列表），以其作为唯一本地扫描列表；
   - 否则读取 `userData/pots-ui-config.json` 中的 `localPotsHomes`（非空时生效）；
   - 默认列表为 `[process.env.POTS_HOME ?? path.join(os.homedir(), '.pots')]`。
   - 第 1 个本地目录的 `Host.id` 固定为 `'local'`（若主机名形如 `mba-*` 或别名配置则展示对应主机名，默认 `alias` 取 `os.hostname().split('.')[0]` 或 `'local'`），配置多个本地 `$POTS_HOME` 时后续目录 `Host.id` 为 `'local-2'`、`'local-3'`。
2. **Gateway 存活与版本识别（对齐 `pi-durable-bot/dist/core/home.js`）**：
   - 读取 `<potsHome>/gateway.pid` 整数 `pid`，先执行 `process.kill(pid, 0)` 探测存活，再通过 `ps -ww -p <pid> -o command=`（Linux 读 `/proc/<pid>/cmdline`）校验命令行包含 `pots`（或 `pots.js` / `pots.ts`）且首个非选项子命令为 `start`，防止主机崩溃后 PID 被其他进程复用导致误判。
   - Pots 版本号按以下顺序提取：① 任一在线 Bot `control.sock` `GET /status` 返回的 `version`；② 解析 `<potsHome>/bin/pots` 中 `exec "<nodePath>" "<potsEntry>"` 所指向包目录下的 `../../package.json` `version`；③ `bot.sqlite` 中 `bot_state` 表的 `prompt_version` 或 `look_added` 值；兜底 `'unknown'`。
   - 服务管理器识别：macOS 检查 `~/Library/LaunchAgents/io.github.crokily.pots.plist` 是否存在且 `<key>WorkingDirectory</key>` 与当前解析后的 `<potsHome>` 一致；Linux 检查 `~/.config/systemd/user/pots.service`（`systemd --user`）与 `/etc/systemd/system/pots.service`（`systemd`）。
3. **`control.sock` 路径计算与只读 HTTP 探测（对齐 `pi-durable-bot/dist/bot/definition.js`）**：
   - macOS Unix Domain Socket 路径上限为 104 字节，`pi-durable-bot` 以 100 字节为阈值回退至系统临时目录，主进程必须使用完全一致的算法：
     ```typescript
     export function resolveControlSocketPath(botDir: string): string {
       const hash = createHash('sha256')
         .update(process.platform === 'win32' ? botDir.toLowerCase() : botDir)
         .digest('hex')
         .slice(0, 16);
       const name = `pots-${hash}`;
       if (process.platform === 'win32') return `\\\\.\\pipe\\${name}`;
       const direct = path.join(botDir, 'control.sock');
       return Buffer.byteLength(direct) < 100 ? direct : path.join(os.tmpdir(), `${name}.sock`);
     }
     ```
   - 通过 `node:http` `request({ socketPath, method: 'GET', path, timeout: 1500 })` 仅调用只读端点 `GET /status`、`GET /context`、`GET /children`（严禁调用任何 `POST` 控制路由）。响应体格式为 `{ ok: true, result: ... }`；当套接字不存在、连接被拒绝或超时，判定该 Bot `control.sock` 未响应并自动回退至纯文件与只读 SQLite 聚合模式。

### 4.2 `bot.sqlite` 只读快照打开与异常降级规范
1. **短生命周期只读连接**：
   - 每次读取单个 Bot 的 `bot.sqlite` 时，执行 `new DatabaseSync(dbPath, { readOnly: true, timeout: 3000 })`。
   - 先查询 `SELECT name FROM sqlite_master WHERE type = 'table'` 构建表集合 `existingTables: ReadonlySet<string>`；缺失某子域表（如新初始化尚未产生 `gw_spans` 或 `pi_documents` 的 Bot）时对应字段返回空列表，禁止因单表未建而抛出异常。
   - 多表关联读取统一包裹在 `db.exec('BEGIN')` 至 `db.exec('COMMIT')` 只读事务快照内，确保同一批次读取的 `pi_conversations`、`pi_entries`、`pi_submissions`、`pi_tasks`、`pi_documents`、`pi_document_revisions` 与 `gw_spans` 处于同一 MVCC 一致性时间点，并在 `finally` 块无条件执行 `db.close()`。
2. **损坏与锁竞争优雅降级**：
   - 若 `bot.sqlite` 不存在，仅基于 `bot.json`、`bot.json.error` 与 Markdown 配置文件构建 `Bot` 节点。
   - 若捕获 `SQLITE_BUSY` 或 `SQLITE_CORRUPT`，记录降级原因至 `Bot.statusReason`（不中断其余 Bot 与其余主机的扫描），避免单库异常导致全局拓扑白屏。

### 4.3 深度会话、双源工具调用与多级子 Agent 精确解析规则

#### 1. Chord Delta 增量重放还原 `pi_documents`
`pi-durable` 在 `pi_documents` 与 `pi_document_revisions` 中采用 `base` 全量帧加 `delta` 增量操作元组持久化文档状态（其中 `bot.children` 的 `checkpointWhen` 恒为 `false`，所有后续状态变更均以 `delta` 帧追加）。`sqliteReader.ts` 与 SSH 远端采集脚本共用以下零依赖纯函数重放算法：
- 查询 `SELECT id FROM pi_documents WHERE scope_kind = 'conversation' AND owner_id = ? AND kind = ? AND retired_at IS NULL ORDER BY created_at DESC LIMIT 1` 获取活跃 `document_id`。
- 查询最新基准帧 `SELECT seq, content FROM pi_document_revisions WHERE document_id = ? AND kind = 'base' ORDER BY seq DESC LIMIT 1`，再按 `seq ASC` 顺序遍历 `seq > base.seq` 的全部 `delta` 帧，逐条执行 7 类 Chord Delta 操作（拦截 `__proto__`、`constructor`、`prototype` 非法路径段）：
  - `["r", value]`：整根替换为 `value`；
  - `["s", path, value]`：设置对象属性或数组下标值；
  - `["d", path]`：删除对象属性或对数组执行 `splice(index, 1)`；
  - `["a", path, text]`：向目标字符串尾部追加 `text`；
  - `["t", path, count]`：截除目标字符串前 `count` 个 UTF-16 代码单元（`str.slice(count)`）；
  - `["p", path, index, remove, items]`：对目标数组执行 `splice(index, remove, ...items)`；
  - `["m", path, permutation]`：按置换索引数组重排目标数组（`next[i] = prev[permutation[i]]`）。

#### 2. 主会话 `Turn Page` 分页切分与 `pi_submissions` 状态映射
- 主会话固定为 `conversation_id = 1`（`ROOT_CONVERSATION_ID`）。按 `id ASC` 扫描 `pi_entries WHERE conversation_id = 1`：
  - 初始条目归入 `Page #1`；每遇到一条 `json_extract(record, '$.kind') === 'pi.reset'`（或 `head === id`）条目即开启新页 `Page #(k+1)`，最后一页标记 `isCurrent = true`。
  - 从 `pi.reset` 条目的 `record.model[0].content`（由 `renderHandoff` 生成）按标题段解析：
    - `## What you wrote to yourself when you turned the page` 下方段落提取为 `handoffNote`；
    - `## Full notes (...)` 下方全文提取为历史快照 `handoffNotesMd`，`notesChars = handoffNotesMd.length`；当前活跃页同时读取磁盘实时 `notes.md` 作为 `currentNotesMd`。
- `pi_submissions` 状态收敛规则：
  - `status === 'queued'` -> `uiStatus: 'queued'`
  - `status === 'placed'` -> `uiStatus: 'running'`
  - `status === 'done'` -> `uiStatus: 'completed'`
  - `status === 'unanswered'` 且 `record.reason === 'aborted'` -> `uiStatus: 'aborted'`
  - `status === 'unanswered'` 且为其他 `reason`（如 `model_error`）-> `uiStatus: 'failed'`，保留 `failureReason` 与 `failureDetail`；并通过 `record.entry` 将提交记录反向绑定至对应的 `bot.wake` / `bot.brief` / `pi.user` 输入条目。

#### 3. `pi_entries` 双源工具调用提取与纯思考剥离
实机核验表明，`pi-durable-bot` 存在两类工具执行记录：一类为 `pi` 宿主工具（`send`、`react`、`call`、`task`、`codemode`、`screen`、`bash`），在 `pi.assistant.model[0].content` 中生成 `{ type: "toolCall", id, name, arguments }` 并在后续生成独立 `pi.tool-result`（或 `pi.tool_result`）条目；另一类为 `agy/*` 模型原生工具（`read_file`、`write_file`、`edit_file`、`run_command`、`call_mcp_tool` 等），在 `pi.assistant.model[0].content` 中以 `{ type: "thinking", thinking: "[agy] ..." }` 结构化块存储并在 `gw_spans` 对应 `agy.tool` Span。解析器必须同时处理两类数据源：
1. **预先建立 `pi.tool-result` 索引**：扫描当前会话全部 `pi.tool-result` / `pi.tool_result` 条目，按 `model[0].toolCallId` 建立映射 `{ toolName, resultText, isError, durationMs, timestamp }`；独立 `pi.tool-result` 条目在已合并挂载至对应 `pi.assistant` 卡片时不再重复渲染为孤立空卡片（若存在未配对的孤立 `pi.tool-result` 则保留独立展示）。
2. **拆分 `pi.assistant` 内容块**：遍历 `record.model[0].content` 数组：
   - `{ type: "text", text }`：拼接至助手回复正文 `fullText`；
   - `{ type: "toolCall", id, name, arguments }`：格式化 `JSON.stringify(arguments, null, 2)` 为 `argsJson`，关联步骤 1 的 `toolResult` 生成 `source: 'pi-tool'` 的 `ConversationToolCallDetail`（若尚未产生 `toolResult` 则 `status: 'running'`）；
   - `{ type: "thinking", thinking }`：
     - 若以 `"[agy] "` 开头：匹配首行头格式 `^\[agy\]\s+(\S+)(?:\s+(\{[\s\S]*\}))?\s+→\s+([a-z_]+)(?:\s+in\s+([\d.]+)\s*s)?$`，首行之后文本作为 `resultText`，解析 `argsJson`、`durationMs = Math.round(Number(sec) * 1000)`、`isError = (status !== 'completed')`，并从 `resultText` 首段匹配 `Command exited with code (-?\d+)` 提取 `exitCode`，生成 `source: 'agy-native'` 的 `ConversationToolCallDetail`；
     - 其余纯推理文本块拼接至 `thinkingText`（截取前 240 字作为折叠态 `thinkingSummary`），确保思考面板干净可读、不被数万字的文件读取输出淹没。
3. **单步 Token 与成本提取**：从 `pi.assistant.model[0].usage` 读取 `uncachedInput = usage.input ?? 0`、`cacheRead = usage.cacheRead ?? 0`、`cacheWrite = usage.cacheWrite ?? 0`、`totalInput = uncachedInput + cacheRead + cacheWrite`、`output = usage.output ?? 0`、`reasoningTokens = usage.reasoning`、`totalTokens = usage.totalTokens ?? (totalInput + output)`、`costUsd = usage.cost?.total ?? 0`。
4. **五维筛选分类预打标（`filterCategories`）**：
   - `'user'`：`kind` 为 `'bot.wake' | 'bot.brief' | 'pi.user'`；
   - `'thinking'`：存在非空 `thinkingText`；
   - `'tool'`：`toolCalls.length > 0` 或孤立 `pi.tool-result`；
   - `'system'`：`kind` 为 `'pi.system' | 'pi.reset' | 'pi.compaction' | 'bot.model-back'` 或 `kind === 'bot.wake'`；
   - `'error'`：`isError === true`、`stopReason === 'error'`、`submission?.uiStatus === 'failed'` 或包含 `isError === true` 的工具调用。

#### 4. 活跃与历史多级子 Agent 树及独立会话关联模型
通过重放主会话（`owner_id = 1`）的 `bot.children` 文档，并与 `pi_conversations`、`pi_tasks`、`pi_entries`、`gw_spans` 联合索引构建完整 `SubagentTaskNode[]` 嵌套树：
1. **节点主集合与父子层级**：
   - 以 `bot.children.children` 字典（键为 `c1`, `c2`, ...）为主集合；同时扫描 `pi_conversations WHERE id != 1`，若存在拥有 `owner_task_id`（关联 `pi_tasks.kind = 'bot.child-anchor'`）且不在内存复刻临时分支（即 `record.parent === undefined`）中的子会话但未出现在 `bot.children` 中，以 `conv-${id}` 兜底补齐。
   - 关联关系：`child.conversationId` 对应 `pi_conversations.id`；`pi_conversations.owner_conversation_id` 与 `pi_conversations.owner_task_id` 提供底层持久化归属；`child.parent`（如 `c3.parent === 'c1'`）构建任意深度的多级 `children: SubagentTaskNode[]` 递归树并计算 `depth`。
2. **状态、任务指令（`brief`）与结果/报错提取**：
   - 状态判定：
     - `child.stoppedAt !== undefined` -> `status: 'stopped'`；
     - `child.since !== undefined` -> 结合实时 `control.sock` `GET /children` 或子会话 `pi.live` / `pi_tasks` 判断 `'running' | 'waiting' | 'sleeping'`；
     - `child.result?.failed !== undefined` -> 若以 `'aborted'` 开头则为 `'aborted'`，否则为 `'failed'`，`errorText = child.result.failed`；
     - 其余已结束节点 -> `status: 'completed'`。
   - `abortRequested` 与 `background`：联合查询子会话下关联 `pi_tasks`（含 `owner_task_id` 锚点任务、最新 `bot.child-reporter` 任务及子会话自身活跃任务）提取 `abort_requested === 1` 与 `background === 1` 标记。
   - `brief` 提取：优先读取 `pi_tasks` 中首条 `id = Number(child.reporters[0])`（`kind = 'bot.child-reporter'`）的 `record.input.message`（或子会话首条 `kind = 'bot.brief'` 条目的 `model[0].content`），剥离首行内部信封头 `[brief from ...; you are child cN]\n` 后保留完整任务指令正文；统计 `child.reporters.length - 1` 作为后续追单消息数 `followUpMessagesCount`。
   - `resultText` 提取：当 `child.reported.length > 0` 时，按 `entryId = child.reported.at(-1)` 查询 `pi_entries` 中的 `pi.assistant` 条目，拼接其 `text` 内容块作为完整最终返回结果 `resultText`（前 200 字作为 `resultPreview`）。
   - 累计 Token 与耗时：汇总子会话 `pi_entries WHERE conversation_id = child.conversationId`（或子会话 `pi.usage` 文档）的全部模型请求分项 Token、成本与工具调用总数；`durationMs = (child.stoppedAt ?? child.endedAt ?? now) - child.startedAt`。
3. **点击子 Agent 下钻独立会话与 `gw_spans`（`getSubagentSessionDetail`）**：
   - 查询 `pi_entries WHERE conversation_id = child.conversationId ORDER BY id ASC`，复用上述步骤 3 的完全相同解析器输出该子 Agent 的全量 `ConversationEntryDetail[]`；
   - 查询 `pi_submissions WHERE conversation_id = child.conversationId ORDER BY id DESC` 与 `pi_tasks WHERE conversation_id = child.conversationId ORDER BY id ASC`；
   - 查询 `gw_spans` 中满足 `name = 'pi.durable.submit' AND json_extract(attributes, '$.conversation.id') = child.conversationId` 的全部 `trace_id`（以及 `links` 双向关联的子 `trace_id`），构建该子 Agent 专属的 `SpanTrace[]` 瀑布图列表；
   - 沿 `parentChildId` 向上回溯至 `主会话 #1` 生成 `ancestryBreadcrumbs`。

#### 5. 真实集群 Channel 具名端点与跨 Bot 拓扑边聚合规则（`topologyBuilder.ts`）
- 遍历全部主机下全部 Bot 的 `bot.json` `channels`（跳过 `type === 'terminal'` 与 `type === 'test'` 本地通道）：
  - 结合各 Bot `gw_places`（优先取近 7 日活跃或位于 `wakeFrom` 白名单内的具名频道/群组/私聊位置）、`wakeFrom` 地址或邮箱账号生成具名 `Channel` 端点节点（按 `platform + placeAddress` 跨主机去重归并，自动填充 `connectedBotIds`、近 1h `messagesPerHour` / `wakesPerHour` 与健康状态）。
  - 若某个已配置的外部 `channel` 尚未在 `gw_places` 产生历史消息记录，为其生成一个具名账号级端点（`placeAddress = "${channel.id}:account"`，`displayName = channel.id`），确保所有真实外部渠道绑定在首屏拓扑均可见。
- 跨 Bot 协作连线（`kind: 'bot-to-bot'`）与 `InterBotMessage` 聚合：
  - 通道一（共享频道提及协作）：在 `gw_messages` / `gw_events` 中识别同一 `place` 内发送者地址（`person`）匹配集群另一 Bot 的 `selfAddress`（或 `gw_people.bot = 1` 且 `name` 匹配另一 Bot 名称），且正文提及当前 Bot（`mentions_me = 1` 或含 `@<botId>` / `[DISPATCH]` / `[DONE]` / `[PASS]` / `[FAIL]` / `[BLOCKED]`），生成有向协作边与 `InterBotMessage`；
  - 通道二（`pots wake` 跨 Bot 唤醒）：在 `bot_timers` / `bot_wakes` 中识别 `source` 匹配集群另一 Bot ID 的唤醒记录，生成 `interactionMode: 'pots-wake'` 连线。

### 4.4 密钥文件探测与统一 `[secret]` 脱敏规则（`src/shared/redact.ts`）
1. **凭据文件只探不读**：对 `bot.json` 中的 `channels[*].secrets` 与 `vnc.passwordFile`，仅拼接 `<potsHome>/secrets/<file>` 调用 `fs.existsSync` 校验文件存在性，输出字符串固定为 `secrets/<fileName> [secret]`（缺失时标注 `secrets/<fileName> [missing]`），严禁调用 `readFileSync` 读取 `$POTS_HOME/secrets/` 内任何字节。
2. **结构化与自由文本双层掩码**：所有离开主进程或远端 SSH 采集脚本的 JSON 与字符串统一经过纯函数 `redactSensitivePayload` 处理：
   - 键名匹配 `/(?:^|[_-])(token|secret|password|passwd|api[_-]?key|access[_-]?key|private[_-]?key|client[_-]?secret|authorization|cookie|webhook[_-]?secret)$/i`（排除 `secretsMasked`、`passwordFileMasked` 及各类 `*Tokens` 计数字段）的字段值一律替换为 `"[secret]"`；
   - 自由文本中匹配常见高熵凭据前缀的模式（`sk-[A-Za-z0-9_-]{20,}`、`xox[baprs]-[A-Za-z0-9-]{10,}`、`gh[pousr]_[A-Za-z0-9]{20,}`、`AIza[0-9A-Za-z_-]{30,}`、`Bearer\s+[A-Za-z0-9._~+/=-]{20,}`、PEM 私钥块 `-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----`）一律替换为 `"[secret]"`。
3. **本机个人目录展示脱敏**：面向 UI 展示的 `Host.potsHome` 与 `BotConfigBundle.folderPath` 若位于当前系统 `os.homedir()` 下，统一将前缀替换为 `~`（例如 `~/.pots`、`~/.pots/bots/architect-mba`）。

### 4.5 实时观测增量轮询与前端防抖机制
1. **单飞后台轮询（Single-Flight Polling）**：默认每 `5000 ms` 触发一次轻量集群快照刷新；若上一轮刷新尚未完成（如某台远端 SSH 高延迟），跳过本次重叠触发；每台 SSH 远端主机独立设置 `8000 ms` 超时，单台远端超时仅将该主机标为 `degraded` / `offline` 并保留上次缓存快照，绝不阻塞本机 `~/.pots` 实时刷新。
2. **窗口隐藏自动休眠**：当渲染进程处于 `document.visibilityState === 'hidden'` 或窗口最小化时暂停定时轮询，窗口恢复聚焦时立即触发一次刷新。
3. **UI 状态零打断保持**：后台轮询更新数据时，禁止递增 `fitTrigger`（不重置用户手动拖拽缩放的拓扑视口），禁止重置详情面板当前选中的 Tab、分页页码、角色筛选词、搜索关键词、已展开的思考/工具卡片集合、当前下钻的子 Agent ID 或当前选中的 Trace/Span。

---

## 5. 零远端插件 SSH 接入与受限宿主运维协议

### 5.1 `~/.ssh/config` 解析与 `userData` 安全持久化
1. **`~/.ssh/config` 递归解析器（`sshConfigParser.ts`）**：
   - 默认读取 `process.env.POTS_UI_SSH_CONFIG_PATH ?? path.join(os.homedir(), '.ssh/config')`。
   - 支持 `Include` 指令（相对路径基于 `~/.ssh/` 解析，支持 `*` / `?` 文件通配展开，记录已访问 `realpath` 防止循环引用，最大递归深度 4）。
   - 解析 `Host`、`HostName`、`User`、`Port`（默认 `22`）、`IdentityFile`（展开 `~/`）；遵循 OpenSSH 同名参数「首次出现生效（First-Match-Wins）」语义。
   - 自动过滤含 `*`、`?`、`!` 的通配规则块及已接入主机列表中的同名项，生成 `SshCandidateHost[]`（未做探测前延迟与远端 PID 置默认值，点击「测试连接」后填充实测值）。
2. **远端主机配置持久化**：
   - 已添加的 SSH 主机列表持久化于 `path.join(userDataDir, 'ssh-hosts.json')`（其中 `userDataDir` 取 `process.env.POTS_UI_USER_DATA_DIR ?? app.getPath('userData')`）。
   - 采用写临时文件再 `rename` 的原子落盘策略，文件权限设为 `0o600`；数据结构仅保存 `{ id, alias, host, port, user, authMethod, identityFile, potsHome, fromSshConfig }`，严禁接受或落盘任何明文密码字段。

### 5.2 基于 `/usr/bin/ssh` 的零注入传输与远端只读采集协议
1. **边界参数白名单校验与零命令注入保障**：
   - 一律使用 `child_process.spawn(sshBin, argsArray, { stdio: ['pipe', 'pipe', 'pipe'] })`（`sshBin` 默认 `/usr/bin/ssh`，测试可经 `POTS_UI_SSH_BIN` 覆盖），严禁使用 `exec` 或拼接 Shell 命令字符串。
   - 在调用 `spawn` 前对全部入参执行严格正则白名单校验（不合规立即抛出 `[ERR_INVALID_INPUT]`）：
     - `host`：必须匹配 `/^[A-Za-z0-9._:-]+$/` 且首字符不得为 `-`（彻底阻断 `-oProxyCommand=...` OpenSSH 参数注入）；
     - `user`：必须匹配 `/^[A-Za-z0-9._-]+$/` 且首字符不得为 `-`；
     - `port`：整数且 `1 <= port <= 65535`；
     - `identityFile`（若选择 `'identity-file'`）：首字符不得为 `-`，不得含空字节；
     - `potsHome`：必须匹配 `/^(?:~\/|\/)[A-Za-z0-9._/-]*$/` 且不得包含 `..` 路径穿越段。
   - 标准 SSH 参数数组：
     ```typescript
     const sshArgs = [
       '-o', 'BatchMode=yes',
       '-o', 'ConnectTimeout=6',
       '-o', 'ServerAliveInterval=5',
       '-o', 'ServerAliveCountMax=2',
       '-p', String(input.port),
       ...(input.authMethod === 'identity-file' && input.identityFile
         ? ['-i', expandLocalHome(input.identityFile)]
         : []),
       '--',
       `${input.user}@${input.host}`,
       'sh', '-s',
     ];
     ```
2. **零插件远端 Node >= 24 定位与单次只读 JSON 采集协议**：
   - 非交互式 `/usr/bin/ssh` 会话通常不加载 `~/.zshrc`、`nvm` 或 `/opt/homebrew/bin`。主进程通过 `stdin` 向远端 `sh -s` 传入一段固定无插值的引导脚本，先从远端 `<potsHome>/bin/pots` 首行 `exec "<nodeBin>" "<potsEntry>"` 提取精确 Node 24+ 可执行文件路径（若不存在则依次探测 `/opt/homebrew/bin/node`、`/usr/local/bin/node`、`~/.nvm/versions/node/*/bin/node`、`~/.fnm/aliases/default/bin/node`、`~/.volta/bin/node` 及 `$PATH` 中的 `node`），再以环境变量/标准输入向该 `node` 进程传入序列化请求载荷 `{ op: 'probe' | 'snapshot' | 'bot-detail' | 'conversation-page' | 'subagent-session', potsHome, botId?, query? }`。
   - 远端 `node` 执行内嵌的同构只读 `node:sqlite` + 文件读取 + `redactSensitivePayload` 脚本（不向远端磁盘写入任何临时文件或插件），将单一 JSON 结果写至 `stdout`。
3. **3 步连接探测协议（`testSshConnection`）**：
   - 第 1 步（`SSH 握手与密钥认证`）：验证 `/usr/bin/ssh` 退出码与认证耗时 `latencyMs`；若认证或网络失败，第 1 步标 `error` 并返回可读诊断（如公钥未授权、连接超时）。
   - 第 2 步（`远端运行环境与 Gateway 状态探测`）：校验远端 Node `>= 24`（支持 `node:sqlite`）、系统信息 `uname -sr`、`<potsHome>` 目录及 `gateway.pid` 运行状态。
   - 第 3 步（`只读扫描远端 Bot 实例`）：列出 `<potsHome>/bots/*/bot.json` 有效实例清单 `discoveredBotNames`。

### 5.3 受限宿主运维协议与隔离夹具注入接口
1. **可测性环境变量清单**：
   - `POTS_UI_MODE`：强制指定初始数据源模式（`real` 或 `demo`）；
   - `POTS_UI_LOCAL_HOMES`：覆盖本地扫描的 `$POTS_HOME` 路径列表；
   - `POTS_UI_USER_DATA_DIR`：覆盖 Electron `userData` 配置持久化目录；
   - `POTS_UI_SSH_CONFIG_PATH`：覆盖 `~/.ssh/config` 解析路径；
   - `POTS_UI_SSH_BIN`：覆盖 SSH 客户端二进制路径；
   - `POTS_UI_TEST_MODE=1` / `POTS_UI_PROTECT_REAL_HOME=1`：开启生产 `~/.pots` 强保护锁。
2. **生产保护前置断言（`safetyGuard.assertMutablePotsHome`）**：
   - 在执行任何 `restartBot` 或 `restartHostGateway` 前，将目标 `potsHome` 解析为 `realpath`；当 `POTS_UI_TEST_MODE === '1'` 或 `POTS_UI_PROTECT_REAL_HOME === '1'` 时，若目标为本机连接且 `realpath` 等于 `fs.realpathSync(path.join(os.homedir(), '.pots'))`，立即拒绝操作并抛出 `[ERR_PROTECTED_PRODUCTION_HOME] 测试保护锁已拦截针对本机生产 ~/.pots 的重启操作`。
3. **重启单个 Bot 执行协议（`restartBot`，零配置文件修改）**：
   - `pi-durable-bot` 单主机全部 Bot 运行于同一 Gateway 守护进程内，Gateway 每 `5000 ms`（`SCAN_MS`）扫描一次 `<potsHome>/bots/` 目录：目录移出时调用 `Bot.stop()` 平滑关闭渠道与 `control.sock`，目录恢复时调用 `Bot.start()` 重新拉起并按 `pi-durable` 日志续跑。
   - 执行步骤（本机直接执行，远端经 `/usr/bin/ssh` 参数化脚本执行）：
     1. 校验该主机 Gateway 正在运行（若 Gateway 未运行，抛出 `[ERR_GATEWAY_NOT_RUNNING]` 提示先重启主机 Gateway）；
     2. 将 `<potsHome>/bots/<folderId>` 原子重命名为同目录下的 `<potsHome>/bots/.restarting-<folderId>`（由于以 `.` 开头不匹配 `BOT_ID = /^[a-z0-9][a-z0-9_-]*$/`，`bot.json` 内容与时间戳零改动）；
     3. 在 `try ... finally` 保护下，每 `250 ms` 轮询 `control.sock` 直至连接断开（最长等待 `12,000 ms`，覆盖一个完整 `5000 ms` 扫描周期）；
     4. 在 `finally` 块中无条件将 `<potsHome>/bots/.restarting-<folderId>` 原子重命名回 `<potsHome>/bots/<folderId>`；
     5. 每 `250 ms` 轮询 `control.sock` `GET /status`（最长 `15,000 ms`）直至新实例响应就绪（或生成新的 `bot.json.error`），重新采集并返回最新 `Bot` 状态。
   - 幂等崩溃自愈：`localCollector` 与 `sshCollector` 每次扫描 `<potsHome>/bots/` 时，若发现遗留的 `.restarting-<folderId>` 且 `<folderId>` 不存在，且当前无进行中的 `restartBot(<botId>)` 内存锁，自动将其原子恢复为 `<folderId>`。
4. **重启主机 Gateway 执行协议（`restartHostGateway`，严格区分全局系统服务与独立夹具）**：
   - `pi-durable-bot` 的 `pots service restart` 在 macOS 上固定重启全局 `gui/<uid>/io.github.crokily.pots` LaunchAgent，在 Linux 上固定重启 `pots.service`。为防止在自定义或测试夹具 `$POTS_HOME` 上误重启全局生产 `~/.pots` 服务，必须先校验服务绑定归属：
     - **分支 A（目标 `potsHome` 与系统已安装 `launchd` plist / `systemd` unit 的 `WorkingDirectory` 完全一致）**：执行 `<potsHome>/bin/pots service restart`（或 `pots service restart`），等待返回新 Gateway PID 及下属 Bot 恢复。
     - **分支 B（目标 `potsHome` 为独立守护进程或隔离测试夹具 `$POTS_HOME`，未绑定全局 `launchd`/`systemd` 服务）**：
       1. 读取 `<potsHome>/gateway.pid` 并校验进程命令行确为该目录的 `pots start`（若存在且非生产受保护 PID，发送 `SIGTERM` 并轮询等待进程退出，最长 `15,000 ms`）；
       2. 从 `<potsHome>/bin/pots`（或系统 `pots`）解析 `<nodeBin>` 与 `<potsEntry>`，以 `spawn(nodeBin, [potsEntry, 'start'], { cwd: potsHome, env: { ...process.env, POTS_HOME: potsHome }, detached: true, stdio: ['ignore', logFd, logFd] })` 重新拉起独立 Gateway 并调用 `child.unref()`；
       3. 轮询 `<potsHome>/gateway.pid` 直至新 PID 写入且下属 Bot `control.sock` 恢复响应，返回 `{ host, updatedBots }`。

---

## 6. 深度会话与多级子 Agent UI 交互规范

在完整继承已验收的展开式 Channel 拓扑、正交圆角走廊走线、双分辨率自适应（`1440×900` 与 `1280×800`）、亮/暗双主题语义变量与一次性导航意图（One-shot Navigation Intent）基础上，冻结以下新增与深化视图交互规格：

### 6.1 真实数据优先、数据源模式切换与空态引导
1. **默认真实扫描优先**：Electron 启动后默认以 `mode: 'real'` 自动扫描本机 `~/.pots`（及已持久化的 SSH 主机），开箱直显本机真实运行集群。
2. **顶栏数据源状态胶囊与路径配置**：
   - 在 `TopBar.tsx`「主机管理」按钮左侧增设紧凑数据源切换胶囊：
     - `real` 模式下显示绿色实心点与 `真实数据` 标签；
     - `demo` 模式下显示醒目琥珀色徽章 `演示模式 (Demo)` 与一键「切回真实数据」快捷动作，防止将演示数据误认为线上状态。
   - 在 `HostManagerModal.tsx` 顶部增加「数据源与本地 `$POTS_HOME` 路径」配置区，支持一键切换 `真实集群 / 只读演示模式`，并支持增删自定义本地 `$POTS_HOME` 目录路径列表与立即重新扫描。
3. **未安装 `pots` 空态引导页**：
   - 当处于 `real` 模式且扫描到 `0` 个有效 Bot、亦无已接入 SSH 主机时，中央画布渲染清晰的结构化空态引导卡片：展示当前探测路径（如 `~/.pots` 未发现 `bots/*/bot.json`），提供终端初始化指引（`pots init`），并并列提供三个直接操作按钮：**「重新扫描本机」**、**「配置自定义 `$POTS_HOME` / 添加 SSH 主机」**、**「进入多机只读演示模式 (Demo Mode)」**。

### 6.2 `实时 Session`：活跃与历史多级子 Agent 树升级
将 `LiveSessionTab.tsx` 原「活跃子 Agent 树」升级为**「子 Agent 任务树（活跃 + 历史 · `pi_tasks` / `bot.children`）」**：
1. **头部范围切换胶囊**：提供 `全部 (N)`、`活跃中 (A)`、`历史已结束 (H)` 三档紧凑切换（当存在活跃任务时默认选中 `全部` 并将活跃任务及其祖先链置顶；无活跃任务时默认展示 `全部` 含近期历史子 Agent，确保用户随时可直接点开历史子 Agent 排查）。
2. **多级父子缩进树卡片**：按 `depth` 递归缩进（`depth * 18px` 并绘制 `└─` 树形引导符）：
   - 顶行：`childId`（如 `c1`）、任务标题 `title`、状态胶囊（`running` / `waiting` / `sleeping` / `completed` / `failed` / `aborted` / `stopped`）、标记微胶囊（`background`、`abort_requested`、`routine:<name>`）、模型与 `thinking` 等级、归属 `place`、持续耗时及累计 Tokens / 成本（如 `184k tok · $0.14`）。
   - 摘要区：展示 `brief` 单行预览（支持原地展开查看完整 `brief`）；活跃态展示当前正在运行工具与 `lastOutputLine`；已结束态展示 `resultPreview` 或红色 `errorText` 摘要。
   - 下钻入口：每张子 Agent 卡片右侧固定提供高辨识度按钮 **「查看独立会话 →」**，点击后发射单调递增 `intentSeq` 的一次性意图 `SubagentFocusIntent`，平滑切入 `会话历史与追踪` Tab 的子 Agent 独立会话视图并精确定位至该子 Agent。

### 6.3 `会话历史与追踪`：主会话深度检视器与多级子 Agent 独立会话下钻
`HistoryAndTraceTab.tsx` 顶部分段切换器扩展为三项子视图：**`主会话与分页`**、**`子 Agent 会话 (${totalSubagents})`**、**`7 日 gw_spans 追踪 (${traces.length})`**。

1. **子视图一：主会话与分页深度明细（`ConversationPageDetail`）**
   - **分页选择器与交接/提交队列面板**：
     - 顶部横向分页卡片列出全部 `Page #N（当前活跃页）` 至 `Page #1`，显示起始时间、条目数、总消耗 Tokens 与 `notes.md` 字数；
     - 选中页下方展示紧凑可折叠的**「Turn Page 交接说明（`notes.md`）与提交队列（`pi_submissions`）」**面板：左侧展示翻页口信 `handoffNote`（点击可展开完整 `handoffNotesMd` 或当前实时 `currentNotesMd` 及上下文占用水位）；右侧以状态胶囊列出本页最近提交队列（`#id`、`requestId`、`queued` / `running` / `completed` / `failed` / `aborted`）。
   - **角色筛选与全文搜索工具栏**：
     - 筛选胶囊（`ConversationEntryFilterKind`）：`全部`、`用户输入`、`思考`、`工具调用`、`系统/唤醒`、`报错`（均附实时匹配计数）；
     - 关键词搜索框：即时检索唤醒输入、思考全文、回复正文、工具名、工具入参 JSON 与返回文本，支持一键清空。
   - **高透明度 `ConversationEntryDetail` 条目卡片**：
     - 卡片头部：条目 `#id`、`kind` 徽章（`bot.wake`、`pi.assistant`、`pi.reset`、`pi.compaction`、`pi.system`）、唤醒源 `reason` / `place`、关联 `submission` `#id` + `requestId` + 状态胶囊、模型名与单轮耗时 `durationMs`，以及完整的**单步 Token 分项徽章**（明确列出 `in` 未缓存新输入、`cacheRead`、`cacheWrite`、`out`、`total` 与 `$cost`）。
     - **思考/推理折叠块（`thinkingText`）**：点击展开完整推理全文（零截断），右上角附 **「复制思考」** 按钮（复制后短暂反馈「已复制」）。
     - **正文区（`fullText`）**：清晰呈现完整唤醒报文、交接全文或助手回复正文（对超长 `pi.system` 系统提示词默认折叠至 12 行并提供「展开全文 / 收起」与「复制」按钮）。
     - **统一工具调用明细列表（`toolCalls`）**：每项工具调用独立成卡，完整展示：
       - 工具名 `toolName`、调用 ID `callId`、执行源标签（`pi` 或 `agy`）、执行状态胶囊、退出码徽章（如 `exit 0` / `exit 1`）与耗时 `durationMs`；
       - **完整输入参数 JSON（`argsJson`）**：等宽代码块格式化展示，右上角配 **「复制入参」** 按钮；
       - **完整执行输出（`resultText`）**：超过 12 行或 800 字符时默认展示前 12 行并附 **「展开全部（共 N 行）/ 收起」** 按钮，右上角配 **「复制输出」** 按钮。

2. **子视图二：多级子 Agent 树与独立会话流下钻（`SubagentSessionDetail`）**
   - **心智连贯的层级导航与一次性返回面包屑**：
     - 若从 `实时 Session` 点击某子 Agent 跳入，顶部展示醒目返回按钮 `← 返回实时 Session`；
     - 恒定展示祖先路径面包屑：`主会话 #1` `/` `c1 "父任务"` `/` **`c3 "当前子任务" (conv #147)`**，点击面包屑任意祖先节点可直接切回主会话或父级子 Agent 会话，左侧/上方同时提供紧凑子 Agent 树下拉或列表切换器供同级快速跳转，全程无死胡同、无 `useEffect` 锁死。
   - **子 Agent 完整档案头卡**：
     - 展示 `childId`、`taskId`、`conversationId`、`ownerConversationId`、`ownerTaskId`、`kind`、`status`、`abort_requested`、`background`、`model`、`thinking`、`place`、`routine`、起止时间戳与总耗时、累计分项 Tokens 与等效成本；
     - 并列或上下展示两张高可读详情卡：**「完整任务指令（`brief`）」**（支持折叠/展开全文与一键复制）与**「最终返回结果（`result`）/ 失败报错栈（`error`）」**（失败时以红色警示框完整展示错误栈，支持一键复制）。
   - **子 Agent 内部双模式检视（与主会话同级可观测透明度）**：
     - **`独立会话流（pi_entries · N 条）`**：直接复用主会话的 `ConversationEntryDetail` 列表组件（同样支持 5 类角色筛选、关键词搜索、思考全文展开、每次工具调用完整 JSON 入参/返回展开与复制、单步 Token 分项）；
     - **`关联执行追踪（gw_spans · M 条）`**：直接复用 Trace 瀑布图组件渲染该子 Agent 专属的 `SpanTrace[]`，点击任意 Span 检视完整 `attributes` 与错误明细。

---

## 7. 测试架构、安全红线与开源发布防泄漏清单

### 7.1 自动化集成测试规范（`tests/integration/`，零单元测试）
遵循项目测试策略，不编写孤立 Mock 单元测试；全部自动化测试在 `tests/integration/` 下通过 `tests/fixtures/createPotsFixture.ts` 创建真实临时文件系统与真实 WAL 模式 `bot.sqlite` 数据库进行端到端模块集成验证：
1. **`local-scan-and-sqlite.integration.test.ts`**：
   - 验证单/多 `$POTS_HOME` 扫描、`gateway.pid` 校验、`control.sock` 正常响应与离线降级（含超 100 字节长路径 `/tmp/pots-<hash>.sock` 回退验证）；
   - 验证在写连接持续写入 WAL 的并发场景下，`sqliteReader` 只读事务无锁冲突、零 `SQLITE_BUSY` 报错；
   - 验证 `Turn Page` 多页切分、`handoffNotesMd` 提取、`pi_submissions` 五态映射、`pi-tool` 与 `[agy]` 双源工具调用完整 JSON 入参/退出码/输出解析；
   - 验证 Chord Delta 7 类操作重放还原多级嵌套 `bot.children`（`c1 -> c2 -> c3` 含活跃、已完成、失败与已停止状态）及 `getSubagentSessionDetail` 独立 `pi_entries` 与 `gw_spans` 精确下钻。
2. **`secrets-redaction.integration.test.ts`**：
   - 在夹具 `$POTS_HOME/secrets/` 写入高特征测试密钥令牌，并在 `bot.json`、工具输出与原始事件 JSON 中混入敏感键值与 `sk-*` / `xoxb-*` / `ghp_*` 令牌；断言全部 `PotsHostAdapter` 接口返回结果的序列化 JSON 中测试密钥明文命中数为 `0`，且凭据引用统一显示为 `[secret]`。
3. **`ssh-config-and-collector.integration.test.ts`**：
   - 验证 `~/.ssh/config`（含多级 `Include`、通配符过滤、First-Match-Wins）解析准确性；
   - 验证非法主机名/用户名（如 `-oProxyCommand=touch /tmp/pwn`、含 `..` 的 `potsHome`）在边界层被 `ERR_INVALID_INPUT` 100% 拦截；
   - 通过受控本地回环模拟脚本（`POTS_UI_SSH_BIN`）完整验证 3 步探测、远端 `node` 采集 JSON 解析及单机超时隔离降级。
4. **`restricted-ops-and-safety.integration.test.ts`**：
   - 验证 `POTS_UI_PROTECT_REAL_HOME=1` 下对真实 `~/.pots` 调用 `restartBot` 与 `restartHostGateway` 100% 抛出 `ERR_PROTECTED_PRODUCTION_HOME`；
   - 在独立临时夹具 `$POTS_HOME` 中拉起真实受控夹具 Gateway 与 Bot `ControlServer` 进程，真实执行 `restartBot`（验证 `.restarting-<id>` 平滑停止拉起闭环且 `bot.json` 字节级零改动）与 `restartHostGateway`（验证旧 PID 退出、新 PID 生成且下属 Bot 恢复在线）。

### 7.2 真实 Electron 应用用户点击 E2E 测试规范（`tests/e2e/`）
使用 Playwright `_electron.launch` 启动编译后的真实 Electron 桌面应用，全程监听渲染进程 `page.on('console')`、`page.on('pageerror')` 与主进程未捕获异常，断言错误计数全部为 `0`：
1. **套件 A：本机真实 `~/.pots` 全路径只读点击验收（`real-cluster.e2e.spec.ts`）**：
   - 携带 `POTS_UI_MODE=real` 与 `POTS_UI_PROTECT_REAL_HOME=1` 启动真实 Electron 窗口，自动加载本机 `~/.pots` 真实集群；
   - 依次执行真实用户点击并截图落盘：首屏 `1440×900` 与 `1280×800` 展开式 Channel 拓扑、亮/暗主题切换、主机/状态/频道筛选、点击具体 Channel 端点与兄弟端点切换、点击多个真实运行/休眠 Bot 查看 `实时 Session`、点击活跃与历史子 Agent 下钻查看其完整独立 `pi_entries` 会话流（展开思考、展开工具完整 JSON 入参与长输出、点击复制按钮、切换子 Agent 关联 `gw_spans`、通过面包屑返回主会话与原 Tab）、切换主会话历史 `Turn Page` 分页与 5 类角色筛选及关键词搜索、自由点击切换多条 Trace 与 Span 明细、单 Bot 与全局 `Tokens 统计` 切换、`只读配置` 5 类文件切换与 `[secret]` 脱敏核验、`消息与事件流` 双子视图筛选、打开「主机管理」检视 `~/.ssh/config` 候选主机、点击「重启 Bot」**弹出二次确认框后点击「取消」关闭弹窗**（严禁对本机真实 `~/.pots` 点击确认重启）。
2. **套件 B：隔离夹具真实重启验证与开源 Demo 脱敏截图采集（`fixture-ops-and-demo.e2e.spec.ts`）**：
   - 子流程 1：携带 `POTS_UI_LOCAL_HOMES=<isolatedFixtureHome>` 启动 Electron，点击「重启 Bot」并在二次确认框点击**「确认重启」**，验证 `restarting` 过渡动画、真实夹具进程恢复与底部安全区 Toast 闭环；同样点击「重启 Gateway」并确认，验证新 Gateway PID 刷新闭环。
   - 子流程 2：携带 `POTS_UI_MODE=demo` 在 `1440×900` 高清视口下启动 Electron，采集 100% 脱敏开源展示截图输出至 `docs/images/`。

### 7.3 开源文档规范与公开仓库防泄漏审计清单
1. **根目录开源必备文件**：
   - `.gitignore`：必须显式忽略 `.agent/`、`node_modules/`、`dist/`、`dist-electron/`、`release/`、`coverage/`、`playwright-report/`、`test-results/`、`*.log`、`.DS_Store`、`.env`、`.env.*`。
   - `LICENSE`：标准 MIT License，`Copyright (c) 2026 ninehills`。
   - `README.md`（英文主文档）与 `README.zh-CN.md`（简体中文文档，顶部互链）：平实客观阐述项目定位、核心特性与权限边界、高清界面展示（引用 `docs/images/` 下脱敏截图：`topology-light.png`、`topology-dark.png`、`live-session-subagents.png`、`subagent-drilldown-trace.png`、`conversation-history-tools.png`、`tokens-analytics.png`、`ssh-host-manager.png`）、本机只读 `node:sqlite` + 零插件 SSH 架构与 `[secret]` 脱敏机制、环境要求（Node.js `>= 24`）、安装/开发/测试/打包命令与故障排查说明。
2. **公开 Git 历史重建与全量防泄漏扫描门禁（推送 `github.com/ninehills/pots-ui` 前强制 `0` 命中）**：
   - 推送前须基于干净工作树（本地保留 `.agent/` 但不被 Git 追踪）构建不含任何 `.agent/` 历史记录的公开提交历史。
   - 审查门禁须对**当前工作树全部受追踪文件**及**完整 Git 提交历史（`git log -p --all`）**执行以下 6 类特征扫描，任一类命中数大于 `0` 即判定 `[FAIL]` 阻断推送：
     1. 内部编排目录特征：`git ls-files .agent` 或历史树中存在 `.agent/` 路径；
     2. 本机个人路径与主机名特征：匹配 `/(?:\/Users\/(?!Shared\b)[A-Za-z0-9._-]+|\/home\/[A-Za-z0-9._-]+)/` 真实个人主目录路径或本机私人计算机名；
     3. 真实密钥与凭据特征：匹配 `/(?:sk-[A-Za-z0-9_-]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|gh[pousr]_[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{30,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)/`；
     4. 真实社交平台账号与频道 Snowflake / ID：本机 `~/.pots/bots/*/bot.json` 与共享记忆中出现的真实 Discord 服务器/频道/用户长数字 ID、真实 Slack User/Channel ID、真实私人邮箱地址（示例域名须统一使用 RFC 2606 `.example` / `.invalid` / `.test`）；
     5. 真实内网与 VPN 地址：除本地回环 `127.0.0.1` 与 RFC 5737 文档示例网段（`192.0.2.0/24`、`198.51.100.0/24`、`203.0.113.0/24`）外的私有 IPv4 网段（`10.x.x.x`、`192.168.x.x`、`172.16-31.x.x`、`100.64-127.x.x`）；
     6. `docs/images/*.png` 图像来源校验：所有入库公开文档截图必须 100% 源自 `POTS_UI_MODE=demo` 脱敏演示模式，严禁将本机真实 `~/.pots` 私密会话截图放入 `docs/images/`。

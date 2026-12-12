# pots-ui Electron 桌面应用与开源发布技术架构设计（RFC）

## 1. 背景、目标与关键架构决策

### 1.1 设计范围与权限边界
本文档对齐 [pots-ui 产品需求文档](../prd/pots-ui-prd.md)、`pi-durable-bot` 真实运行时源码、`bot.sqlite` 存储结构以及 `Models.dev` 目录协议，冻结 `pots-ui` Electron 桌面应用的工程目录、共享类型、IPC 通信契约、模型定价引擎、`gw_spans` 服务端分页协议、子 Agent 真实状态机、拓扑连线活跃度视觉与防遮挡算法、零插件 SSH 采集、受限宿主运维机制及开源防泄漏门禁。

系统严格执行以下四项安全与权限边界：
1. **只读观测主边界**：仅以只读方式访问 `control.sock`（`GET /status`、`GET /context`、`GET /children`）、`bot.sqlite` 及 Bot 配置文件（`bot.json`、`bot.json.error`、`AGENTS.md`、`responsibilities.md`、`notes.md`、`memory/MEMORY.md`、`memory/*.md`、`$POTS_HOME/settings.json`、`$POTS_HOME/memory/MEMORY.md`）。不提供创建或删除 Bot、编辑配置与记忆、发送聊天消息、增删定时器或例程的接口。
2. **受限宿主运维范围**：仅提供重启单个 Bot、重启主机 Gateway、扫描本机 `$POTS_HOME`、配置本地扫描路径列表，以及添加、测试、扫描、移除 SSH 远端主机。
3. **密钥零读取与双层脱敏**：禁止读取 `$POTS_HOME/secrets/` 目录下任何文件的字节内容；仅通过 `fs.existsSync` / `fs.statSync` 探测文件是否存在并格式化为 `secrets/<fileName> [secret]`，所有出站 JSON 与文本统一执行敏感键名与高熵令牌掩码。
4. **生产集群硬保护锁**：在 `POTS_UI_TEST_MODE=1` 或 `POTS_UI_PROTECT_REAL_HOME=1` 下，主进程边界拦截任何针对本机默认目录 `~/.pots` 的 `restartBot` 与 `restartHostGateway` 请求并抛出 `ERR_PROTECTED_PRODUCTION_HOME`；真实重启自动化测试一律在独立临时夹具 `$POTS_HOME` 中执行。

### 1.2 核心架构方案对比与定案

| 决策域 | 备选方案 A | 选定方案 B | 定案依据 |
| :--- | :--- | :--- | :--- |
| Electron 主进程只读 SQLite 驱动 | 引入原生 C++ 插件 `better-sqlite3` 并通过 `@electron/rebuild` 编译 | 采用 Electron 45 内置 Node.js `>= 24` 标准库 `node:sqlite`（`DatabaseSync`），每次查询以 `{ readOnly: true, timeout: 3000 }` 打开短生命周期事务并在 `finally` 中立即 `close()` | 与 `pi-durable-bot` 底层引擎一致，消除 Node.js 与 Electron 之间的原生 ABI 编译冲突；短连接避免长期持有 WAL 读锁阻塞 Gateway checkpoint |
| 数据源架构与开源截图生成 | 在渲染层保留硬编码演示模式（`MockPotsHostAdapter` + `src/renderer/data/*`）并提供模式切换开关 | 彻底移除渲染层演示模式与全部硬编码模拟数据，前端统一收敛至唯一 IPC 适配器；测试与公开脱敏截图统一由 `tests/fixtures/` 构建真实临时 SQLite 夹具经正式主进程链路驱动渲染 | 消除数千行硬编码假数据与真实采集逻辑之间的行为漂移，精简顶栏与主机管理交互心智，保证公开截图 100% 反映真实采集与渲染管线 |
| 多渠道与订阅模型费用计算 | 仅读取 `pi_entries` / `gw_spans` 原生 `usage.cost.total`，缺失时显示 `$0.00` | 原生 `cost.total > 0` 优先保留；原生为 `0` 时经确定性前缀归一化匹配主进程异步缓存的 `Models.dev` 原厂单价表（24h TTL）及内置离线兜底单价表，并通过 stdin 载荷将最新价格快照同步注入 SSH 远端采集器 | `agy/*` 等订阅通道原生美元账单恒为 `0`；异步缓存加内置兜底实现启动零网络阻塞、离线确定性可用及本机与 SSH 跨机计费口径一致 |
| 7 日 `gw_spans` 执行追踪加载 | 在 `getBotDetail` 中一次性全量返回或硬编码截断前 60 条 Trace | 新增 `getBotTracePage` 服务端两阶段分页契约（先按 `trace_id` 聚合过滤与分页 `LIMIT 20 OFFSET ?`，再仅拉取当页 `trace_id` 的完整 Span 树），支持原因/错误/关键词过滤及 `focusTraceId` 跨页一次性定位 | 高频运行 Bot 近 7 日可累积 300~500+ 条 Trace 与数千个 Span；两阶段分页既保留 100% 7 日历史可检索性，又将单次渲染控制在 20 条以内 |
| 拓扑连线视觉语义与时间标签 | 以实线表示外部频道、虚线表示跨 Bot `@mention`，仅悬停时显示指标 | 正交解耦「时间活跃度 4 档（`<=1h` 实线流光 / `1~24h` 静态实线 / `>24h` 虚线 / 无消息极淡点虚线）」与「途径类型（色系 + 方向箭头 + `@`/`wake` 胶囊徽标）」，并在空白走廊执行确定性防碰撞时间胶囊排布 | 消除「24 小时内高频活跃 `@mention` 因虚线样式显得沉寂」的视觉歧义，用户首屏即可直接读取整网通信时效与拓扑热点 |

---

## 2. 工程目录结构、并行开发边界与演示模式清理清单

### 2.1 目标工程目录结构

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
│   ├── images/                             # 经隔离真实 SQLite 夹具驱动 Electron 渲染采集的公开脱敏截图
│   ├── prd/
│   │   └── pots-ui-prd.md
│   └── rfc/
│       └── pots-ui-electron-rfc.md
├── src/
│   ├── shared/
│   │   ├── types/
│   │   │   └── pots.ts                     # 前后端唯一共享领域模型与契约类型
│   │   ├── ipcChannels.ts                  # IPC 通道名常量与错误码定义
│   │   ├── modelPricing.ts                 # 纯函数模型前缀归一化、内置离线兜底单价表与分项/阶梯计费器
│   │   └── redact.ts                       # 纯函数密钥掩码与路径脱敏规范化工具
│   ├── main/
│   │   ├── index.ts                        # Electron 生命周期、BrowserWindow 创建、CSP 与导航锁
│   │   ├── runtimeConfig.ts                # userData 配置读写与 POTS_UI_* 环境变量解析（无 mode 字段）
│   │   ├── safetyGuard.ts                  # 生产 ~/.pots 硬保护锁与路径边界校验
│   │   ├── ipcHandlers.ts                  # PotsBackendService 与 ipcMain.handle 注册
│   │   ├── pricing/
│   │   │   └── modelPricingService.ts      # Models.dev 异步同步、userData 原子缓存 (24h TTL) 与热更新服务
│   │   ├── collectors/
│   │   │   ├── localCollector.ts           # 本机多 $POTS_HOME、control.sock 与配置文件只读采集
│   │   │   ├── sqliteReader.ts             # node:sqlite 只读快照、子 Agent 7 态状态机、gw_spans 两阶段分页
│   │   │   ├── sshConfigParser.ts          # ~/.ssh/config（含 Include）递归解析
│   │   │   ├── sshCollector.ts             # /usr/bin/ssh 参数数组零插件探测与远端 node JSON 采集
│   │   │   ├── sshRemoteWorker.ts          # 自包含远端只读采集 Worker 打包器（内联 modelPricing）
│   │   │   └── topologyBuilder.ts          # 具名端点聚合、跨 Bot 连线与 EdgeRecencyTier 推导
│   │   └── ops/
│   │       └── hostOps.ts                  # 单 Bot 零改配置重启与 Gateway 重启（区分系统服务与夹具）
│   ├── preload/
│   │   └── index.ts                        # contextBridge.exposeInMainWorld('potsApi', ...)
│   └── renderer/
│       ├── main.tsx
│       ├── App.tsx
│       ├── index.css
│       ├── vite-env.d.ts
│       ├── types/
│       │   └── pots.ts                     # 重导出 `export * from '../../shared/types/pots'`
│       ├── services/
│       │   └── potsAdapter.ts              # 唯一真实 IPC 适配器 IpcPotsHostAdapter
│       ├── utils/
│       │   ├── format.ts                   # 数字、金额（高精度微额自适应）、相对时间格式化
│       │   ├── subagentTree.ts             # 纯函数子 Agent 树计数、扁平化、筛选与会话条目匹配
│       │   ├── topologyLayout.ts           # 双侧容器与两级重心亲和度坐标计算
│       │   └── edgeBadgeLayout.ts          # 时间胶囊走廊安全锚点、扇出/双向归并与扫线防碰撞算法
│       └── components/
│           ├── common/
│           ├── layout/
│           ├── topology/
│           ├── detail/
│           └── modals/
└── tests/
    ├── fixtures/
    │   └── createPotsFixture.ts            # 支持多主机/多活跃档连线/多页 Trace/多态子 Agent 的真实 SQLite 夹具
    ├── integration/                        # Vitest 自动化集成测试套件（零单元测试）
    └── e2e/                                # Playwright _electron 真实窗口点击 E2E 与公开截图生成套件
```

### 2.2 并发 Worktree 物理隔离边界
为保证后端与前端并行开发分支在合入阶段零冲突，严格冻结文件写权限边界：
1. **后端开发分支（Backend Worktree）写范围**：
   - `src/shared/**`（严格按本 RFC 第 3、4 节冻结签名落盘 `types/pots.ts`、`ipcChannels.ts`、`modelPricing.ts`、`redact.ts`）
   - `src/main/**`（含 `pricing/modelPricingService.ts`、`runtimeConfig.ts`、`ipcHandlers.ts`、`collectors/*`、`ops/*`）
   - `src/preload/index.ts`
   - `tests/fixtures/**`（扩展多主机/多活跃度/多页 Trace/多态子 Agent 真实脱敏夹具能力）
   - 严禁修改 `src/renderer/**`、`README*.md`、`docs/**`、`tests/e2e/**`。
2. **前端开发分支（Frontend Worktree）写范围**：
   - `src/renderer/**`（按本 RFC 第 3 节冻结的共享类型同步适配 `src/renderer/`，删除 `src/renderer/data/**`）
   - `README.md`、`README.zh-CN.md`（清理全部 `Demo Mode` 与 `POTS_UI_MODE` 说明，更新新特性文档）
   - 严禁修改 `src/main/**`、`src/preload/**`、`tests/**`、`docs/prd/**`、`docs/rfc/**`（注：若前端分支工作树启动时尚未合入后端分支的 `src/shared/` 更新，仅可在本地对齐本 RFC 第 3 节完全相同的 `src/shared/` 类型声明以通过 `tsconfig.renderer.json` 类型检查，合入时以冻结契约为唯一权威版本）。

### 2.3 彻底移除演示模式逐项删除与迁移清单
前端与后端分支须按以下清单彻底清除 Demo Mode 全部代码、配置与文档入口，零死代码残留：

| 目标路径 | 处置动作 | 关键依赖解耦与迁移要求 |
| :--- | :--- | :--- |
| `src/renderer/utils/subagentTree.ts` | 新增（纯函数迁移） | 从原 `src/renderer/data/deepSessions.ts` 提取 4 个被正式组件引用的纯工具函数：`countSubagentNodes`、`flattenSubagentNodes`、`filterSubagentTree`、`matchesConversationEntry`，更新 `LiveSessionTab.tsx`、`HistoryAndTraceTab.tsx`、`SubagentSessionPanel.tsx` 的导入路径 |
| `src/renderer/data/hostsAndBots.ts` | 物理删除 | 删除全部硬编码模拟主机、Bot、Channel 与连线常量 |
| `src/renderer/data/botDetails.ts` | 物理删除 | 删除全部模拟详情生成函数；`TokensAnalyticsTab.tsx` 改用 `src/shared/modelPricing.ts` 的 `resolveModelBillingKind` 以及后端真实返回的 `globalMetric.byBot[bot.id]`（彻底移除 `buildTokenUsageForBot` 正弦模拟函数与 `"较上一周期 +2.4%"` 硬编码文本）；`App.tsx` 改用 `InterBotMessage.traceOwnerBotId` 跨 Bot 定位 Trace（彻底移除 `getTraceOwnerBotId` 硬编码前缀匹配） |
| `src/renderer/data/deepSessions.ts` | 物理删除 | 纯函数迁入 `utils/subagentTree.ts` 后删除整个 `src/renderer/data/` 目录 |
| `src/renderer/services/potsAdapter.ts` | 重构收敛 | 删除 `MockPotsHostAdapter` 与 `CompositePotsHostAdapter`；仅保留直接委托 `window.potsApi` 的 `IpcPotsHostAdapter`（当 `window.potsApi` 未注入时抛出 `[ERR_IPC_UNAVAILABLE]`） |
| `src/shared/types/pots.ts` | 字段清理 | 删除 `DataSourceMode` 类型；删除 `AppRuntimeConfig.mode` 与 `AppRuntimeConfigPatch.mode` |
| `src/main/runtimeConfig.ts` & `src/main/ipcHandlers.ts` | 逻辑清理 | 删除 `mode` 状态、`isDataSourceMode`、`resolveMode`、`POTS_UI_MODE` 环境变量解析及 `patch.mode` 入参校验 |
| `src/renderer/utils/format.ts` | 逻辑清理 | 删除 `BASE_NOW_MS` 与 `resolveReferenceNowMs`，相对时间统一使用实时时钟 `Date.now()` |
| `src/renderer/components/layout/TopBar.tsx` | UI 清理 | 移除顶栏「真实数据 / 演示模式 (Demo)」切换按钮及相关 Props（`dataSourceMode`、`canSwitchToReal`、`onSwitchDataSourceMode`） |
| `src/renderer/components/modals/HostManagerModal.tsx` | UI 清理 | 移除弹窗顶部「数据源模式切换」分段按钮组，仅保留「本地 `$POTS_HOME` 扫描路径管理」 |
| `src/renderer/components/topology/EmptyClusterGuide.tsx` | UI 重构 | 移除 `onEnterDemoMode` 按钮与演示文案，升级为第 7.3 节规定的正式版首次接入向导 |
| `src/renderer/App.tsx`、`BotDetailWorkspace.tsx`、`LiveSessionTab.tsx` | 状态清理 | 移除 `currentDataSourceMode`、`handleSwitchDataSourceMode` 及向下透传的 `dataSourceMode` Props；窗口可见时默认执行后台定时轮询 |
| `README.md` & `README.zh-CN.md` | 文档清理 | 移除 `POTS_UI_MODE` 环境变量行与所有 `Demo Mode` 特性/排障描述，更新 `Models.dev` 定价缓存环境变量说明 |

### 2.4 构建打包与 Electron 进程隔离配置
1. **构建与打包脚本（`package.json`）**：
   - `"typecheck"`: `tsc -p tsconfig.main.json --noEmit && tsc -p tsconfig.renderer.json --noEmit`
   - `"build:main"`: `tsc -p tsconfig.main.json && esbuild src/preload/index.ts --bundle --platform=node --format=cjs --external:electron --outfile=dist-electron/preload/index.cjs`
   - `"build:renderer"`: `vite build`（`base: './'`, `outDir: 'dist/renderer'`）
   - `"build"`: `npm run typecheck && npm run build:main && npm run build:renderer`
   - `"pack"`: `npm run build && electron-builder --dir`（每次合入验收前必须重新执行 `npm run pack`，确保 `release/` 下的 `.app` 包内 `app.asar` 与最新 `dist-electron/`、`dist/renderer/` 完全同步）。
2. **Electron 安全基线**：保持 `contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`、`webSecurity: true`、拦截外部导航与新窗口打开、生产环境施加严格 CSP（渲染进程 `connect-src 'none'`；`Models.dev` 定价拉取仅在 Electron 主进程内由受控超时 `fetch` 执行，渲染进程零外网访问权限）。

---

## 3. 冻结共享类型与 IPC / `PotsHostAdapter` 契约

### 3.1 IPC 通道命名与错误码定义（`src/shared/ipcChannels.ts`）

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
  BOT_GET_TRACE_PAGE: 'pots:bot:get-trace-page',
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
  | 'ERR_IPC_UNAVAILABLE'
  | 'ERR_SQLITE_BUSY'
  | 'ERR_SQLITE_CORRUPT'
  | 'ERR_SSH_AUTH'
  | 'ERR_SSH_TIMEOUT'
  | 'ERR_SSH_REMOTE_NODE'
  | 'ERR_GATEWAY_NOT_RUNNING'
  | 'ERR_OPS_TIMEOUT'
  | 'ERR_PROTECTED_PRODUCTION_HOME';
```

### 3.2 共享领域类型变更与新增规范（`src/shared/types/pots.ts`）

在保留既有全部基础接口的前提下，冻结以下新增与修订类型声明：

```typescript
export type CostSource = 'native' | 'models_dev' | 'fallback' | 'local_free' | 'unknown';

export type ModelBillingKind = 'subscription' | 'api-key' | 'local';

export type EdgeRecencyTier = 'active' | 'recent' | 'dormant' | 'idle';

export type TopologyEdgeInteractionMode =
  | 'external-message'
  | 'shared-channel-mention'
  | 'pots-wake'
  | 'pots-chat-relay';

export interface TopologyEdge {
  readonly id: string;
  readonly kind: TopologyEdgeKind;
  readonly sourceId: string;
  readonly targetId: string;
  readonly channelPlatform?: ChannelPlatform;
  readonly placeName?: string;
  readonly interactionMode: TopologyEdgeInteractionMode;
  readonly lastMessageAt: number | null;
  readonly recencyTier: EdgeRecencyTier;
  readonly messageCount24h: number;
  readonly totalMessageCount: number;
  readonly messages24h: number;
  readonly wakes24h: number;
  readonly lastActiveAt: number;
  readonly activeNow: boolean;
  readonly hasError?: boolean;
}

export interface LocalHomeProbeSummary {
  readonly hostId: string;
  readonly potsHome: string;
  readonly displayPath: string;
  readonly exists: boolean;
  readonly gatewayRunning: boolean;
  readonly botCount: number;
}

export interface AppRuntimeConfig {
  readonly localPotsHomes: readonly string[];
  readonly effectiveLocalHomes: readonly LocalHomeProbeSummary[];
  readonly pollIntervalMs: number;
  readonly isTestMode: boolean;
  readonly protectedRealHome: boolean;
}

export interface AppRuntimeConfigPatch {
  readonly localPotsHomes?: readonly string[];
  readonly pollIntervalMs?: number;
}

export interface TraceReasonCount {
  readonly reason: string;
  readonly count: number;
}

export interface TraceSummary {
  readonly totalTraces: number;
  readonly errorTraces: number;
  readonly availableReasons: readonly TraceReasonCount[];
}

export interface TracePageQuery {
  readonly page?: number;
  readonly pageSize?: number;
  readonly reason?: string;
  readonly status?: 'all' | 'error';
  readonly searchQuery?: string;
  readonly focusTraceId?: string;
}

export interface TracePageResult {
  readonly botId: string;
  readonly items: readonly SpanTrace[];
  readonly total: number;
  readonly errorTotal: number;
  readonly page: number;
  readonly pageSize: number;
  readonly totalPages: number;
  readonly availableReasons: readonly TraceReasonCount[];
  readonly focusedTrace?: SpanTrace;
}
```

既有接口的精确字段扩展如下：
1. `Bot.tokenSummary24h`：新增可选字段 `readonly costSource?: CostSource;`。
2. `LiveSession.promptCachePageStats`：新增可选字段 `readonly costSource?: CostSource;`。
3. `EntryTokenUsageDetail`：新增可选字段 `readonly costSource?: CostSource;`。
4. `ConversationPageMeta`：新增可选字段 `readonly costSource?: CostSource;`。
5. `SubagentTokenUsageSummary`：新增可选字段 `readonly costSource?: CostSource;`。
6. `SubagentTaskNode`：新增必填字段 `readonly lastActivityAt: number;`（Unix ms，取 `stoppedAt ?? endedAt ?? 最新会话/任务活动时间戳 ?? startedAt`）。
7. `SpanTrace`：新增可选字段 `readonly costSource?: CostSource;`。
8. `ModelTokenDistribution`：`billingKind` 类型为 `ModelBillingKind`（`'subscription' | 'api-key' | 'local'`），新增可选字段 `readonly costSource?: CostSource;`。
9. `TokenUsageMetric`：新增可选字段 `readonly byBot?: Readonly<Record<string, TokenUsageMetric>>;`（在 `getGlobalTokensMetric()` 返回值中填充各 `bot.id` 对应的真实 SQLite 分桶与按模型统计，供前端全局看板按主机、按模型筛选及明细表直接消费）。
10. `InterBotMessage`：新增可选字段 `readonly traceOwnerBotId?: string;`（记录产出 `traceId` 的目标 Bot ID，支持跨 Bot 消息一键跳转至对应 Bot 的 `gw_spans` 分页）。
11. `BotDetailBundle`：新增必填字段 `readonly traceSummary: TraceSummary;`；原有 `readonly traces: readonly SpanTrace[];` 固定返回默认第 1 页（前 `20` 条）Trace，消除首开闪烁并避免数百条记录全量传输。

### 3.3 冻结 `PotsHostAdapter` 与 `Window['potsApi']` 接口定义

```typescript
export interface PotsHostAdapter {
  getRuntimeConfig(): Promise<AppRuntimeConfig>;
  updateRuntimeConfig(patch: AppRuntimeConfigPatch): Promise<AppRuntimeConfig>;
  getClusterSnapshot(): Promise<GlobalClusterSnapshot>;
  getBotDetail(botId: string): Promise<BotDetailBundle>;
  getConversationPageDetail(
    botId: string,
    query?: ConversationPageQuery,
  ): Promise<ConversationPageDetail>;
  getBotTracePage(
    botId: string,
    query?: TracePageQuery,
  ): Promise<TracePageResult>;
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

---

## 4. 模型定价解析器与同步缓存架构（`modelPricing`）

### 4.1 模块拆分与本机 / SSH 同构设计
借鉴 `yetone/magpie` 的 `internal/catalog`（`fresh.go`、`catalog.go`、`v2models.go`、`samemodel.go`、`unprefixed.go`）与 `internal/usage` 设计，将定价系统拆分为「零依赖纯计算核」与「主进程在线缓存服务」两层：

1. **`src/shared/modelPricing.ts`（零外部依赖纯模块）**：
   - 同时由主进程、渲染进程及 `sshRemoteWorker.ts`（加入 `COMPILED_WORKER_FILES`）直接引用；
   - 包含 `ModelPriceTier`、`ModelPriceEntry`、内置离线兜底单价表 `BUILTIN_MODEL_PRICES`、计费形态分类器 `resolveModelBillingKind(model)`、多级前缀与变体归一化器 `buildModelLookupCandidates(rawModel)`、价格匹配器 `resolveModelPriceEntry(rawModel, dynamicCatalog?)` 以及统一费用计算函数 `calculateTokenUsageCost(params)`。
2. **`src/main/pricing/modelPricingService.ts`（主进程缓存与异步更新服务）**：
   - 管理 `<userDataDir>/models-dev-cache.json` 的同步冷启动加载、后台非阻塞 HTTP 拉取、原厂 Provider 过滤提取、24 小时 TTL 刷新与指数退避重试，并向 `localCollector` 与 `sshCollector` 提供当前生效的价格字典快照 `Readonly<Record<string, ModelPriceEntry>>`。

```typescript
export interface ModelPriceTier {
  readonly abovePromptTokens: number;
  readonly inputPerMillionUsd: number;
  readonly outputPerMillionUsd: number;
  readonly cacheReadPerMillionUsd: number;
  readonly cacheWritePerMillionUsd: number;
}

export interface ModelPriceEntry {
  readonly canonicalId: string;
  readonly inputPerMillionUsd: number;
  readonly outputPerMillionUsd: number;
  readonly cacheReadPerMillionUsd: number;
  readonly cacheWritePerMillionUsd: number;
  readonly tiers?: readonly ModelPriceTier[];
  readonly source: 'models_dev' | 'fallback';
}

export interface TokenCostCalcInput {
  readonly model: string;
  readonly nativeCostUsd?: number;
  readonly uncachedInputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly outputTokens: number;
  readonly dynamicCatalog?: Readonly<Record<string, ModelPriceEntry>>;
}

export interface TokenCostCalcResult {
  readonly costUsd: number;
  readonly costSource: CostSource;
  readonly billingKind: ModelBillingKind;
  readonly matchedCanonicalId?: string;
}
```

### 4.2 `Models.dev` 在线提取规则与 `userData` 原子缓存策略
1. **双端点数据源与环境变量覆盖**：
   - 主目录端点（v1）：`process.env.POTS_UI_MODELS_DEV_URL ?? 'https://models.dev/api.json'`；顶层结构为 `Record<providerId, { id: string; models: Record<modelKey, { id?: string; canonical_model_id?: string; cost?: RawMdCost }> }>`，所有单价字段（`input`、`output`、`cache_read`、`cache_write`）单位均为 **USD / 1,000,000 Tokens**。
   - 决策分类器补充端点（v2）：`process.env.POTS_UI_MODELS_DEV_V2_URL ?? 'https://models.dev/experimental/v2.0/api.json?type=decision'`；用于同步 v1 未导出的分类器模型（如 `google/gemini-decision-1`、`typesafe/jev-latest`）。当测试环境仅显式设置 `POTS_UI_MODELS_DEV_URL` 而未设置 `POTS_UI_MODELS_DEV_V2_URL` 时，自动跳过默认外网 v2 请求以确保离线测试完全可控。
   - 远程同步开关：当 `POTS_UI_DISABLE_REMOTE_PRICING === '1'`，或（`POTS_UI_TEST_MODE === '1'` 且未显式设置 `POTS_UI_MODELS_DEV_URL`）时，禁止发起任何网络请求，仅使用本地已有缓存文件与内置离线兜底表。
2. **原厂基准价提取优先级（防止第三方中转商折扣污染）**：
   - `models.dev/api.json` 包含 300+ 个 Provider（含大量加价或打折的第三方中转商）。解析器按以下两级优先级提取价格：
     - **第一优先级（官方原厂 Provider）**：依次扫描 `['anthropic', 'openai', 'google', 'google-vertex', 'google-decisions', 'typesafe', 'deepseek', 'xai', 'mistral', 'alibaba', 'moonshotai', 'zhipuai', 'minimax']`，记录 `canonical_model_id`、`<providerId>/<modelKey>` 与裸 `<modelKey>` 的原厂定价（已写入原厂价的键不被后续 Provider 覆盖）；
     - **第二优先级（主流聚合目录补充）**：扫描 `['openrouter', 'vercel', 'togetherai', 'fireworks-ai']`，仅补齐第一优先级尚未覆盖的长尾开源或托管模型。
   - `tiers` 提取：若 `cost.tiers` 数组存在，提取 `tier.type === 'context'` 且 `tier.size > 0` 的条目映射为 `abovePromptTokens = tier.size`，按 `abovePromptTokens ASC` 排序保存（缺省分项继承基础档对应单价）。
3. **非阻塞生命周期与原子持久化**：
   - 应用启动构造 `ModelPricingService` 时，同步读取 `<userDataDir>/models-dev-cache.json`（JSON Schema：`{ schemaVersion: 1, fetchedAt: number, entries: Record<string, ModelPriceEntry> }`）；若文件不存在或 JSON 损坏，立即回退为空动态表（由 `BUILTIN_MODEL_PRICES` 兜底），**启动阻塞耗时严格为 0ms**。
   - 后台异步刷新：若 `now - fetchedAt >= 86_400_000`（24 小时 TTL）或缓存不存在，在事件循环后台发起带 `AbortSignal.timeout(8_000)` 的 `fetch`；解析成功后先写入 `<userDataDir>/models-dev-cache.json.tmp.<pid>` 再 `fs.renameSync` 原子替换正式缓存文件，热更新内存字典；失败时静默捕获错误并按 `2min -> 4min -> 8min -> 30min` 指数退避重试，绝不向用户弹窗报错或阻塞集群轮询。

### 4.3 多级路由前缀与版本变体确定性归一化流水线
`buildModelLookupCandidates(rawModel: string): readonly string[]` 按固定顺序生成去重候选键数组，依次在 `dynamicCatalog` 与 `BUILTIN_MODEL_PRICES` 中精确查找首个命中项：
1. **预处理**：`s = rawModel.trim().toLowerCase()`；剥离尾部修饰标记：`/\s*\[[^\]]+\]$/`（如 `[1m]`、`[200k]`）、`/:(?:thinking|fast|free|beta|exacto|nitro|online)$/`、`/@default$/`。
2. **多级路由前缀剥离**：
   - 按 `/` 切分为路径段 `parts`（过滤掉中间值为 `'models'` 的虚段，使得 `magpie/google/models/gemini-4-carbon` 规整为 `['magpie', 'google', 'gemini-4-carbon']`）；
   - 依次推入原路径、后两段 `<vendor>/<model>`（并将路由别名映射回标准厂商名：`agy` / `gemini-web` / `ai-studio` / `google-vertex` / `google-decisions` / `vertex` -> `google` 或按模型前缀 `claude-` -> `anthropic`、`gpt-`/`o1`/`o3`/`o4` -> `openai`、`gemini-` -> `google`、`jev-` -> `typesafe`、`codex` -> `openai`）、以及最后一段裸模型名 `bareModel = parts[parts.length - 1]`。
3. **快照日期后缀剥离**：对每个候选键额外生成剥离以下后缀的基础型号键：
   - `/[@-]20\d{2}-?\d{2}-?\d{2}$/`（如 `-20250514`、`@20250514`、`-2025-05-14`）；
   - `/-\d{6}$/`（6 位短日期快照如 `-250711`）；
   - `/-(?:latest|preview|exp)$/`（同时保留原键优先匹配，以便 `jev-latest` 或 `gemini-3.1-pro-preview` 直接命中）。
4. **版本号点号与短横线双向同义转换**：
   - 将数字间的 `.` 转为 `-`（如 `claude-opus-5.5` -> `claude-opus-5-5`、`claude-sonnet-4.5` -> `claude-sonnet-4-5`）；
   - 将主次版本号间的 `-` 转为 `.`（如 `gpt-6-2-sol` -> `gpt-6.2-sol`、`gemini-3-1-pro` -> `gemini-3.1-pro`）；
   - 兼容 Anthropic 历史语序倒置别名（`claude-3-5-sonnet` <-> `claude-sonnet-3-5`、`claude-3-7-sonnet` <-> `claude-sonnet-3-7`、`claude-3-5-haiku` <-> `claude-haiku-3-5`）。

### 4.4 内置离线兜底单价表（`BUILTIN_MODEL_PRICES`）
内置离线兜底单价取自 `Models.dev` 官方原厂目录实测值（单位：USD / 1M Tokens）：

| 标准模型键 (`canonicalId`) | Input ($/1M) | Output ($/1M) | Cache Read ($/1M) | Cache Write ($/1M) | 长上下文阶梯 (`tiers`) |
| :--- | ---: | ---: | ---: | ---: | :--- |
| `google/gemini-4-carbon` | `4.00` | `20.00` | `0.20` | `0.00` | 无 |
| `google/gemini-4-argon` | `4.00` | `20.00` | `0.20` | `0.00` | 无 |
| `google/gemini-4-neon` | `3.00` | `15.00` | `0.15` | `0.00` | 无 |
| `google/gemini-4-hydrogen` | `1.50` | `7.50` | `0.075` | `0.00` | 无 |
| `google/gemini-3.1-pro-preview` | `2.00` | `12.00` | `0.20` | `0.00` | `>200k`: `4.00 / 18.00 / 0.40 / 0` |
| `google/gemini-3.8-flash` | `0.75` | `3.75` | `0.075` | `0.00` | 无 |
| `google/gemini-2.5-pro` | `1.25` | `10.00` | `0.125` | `0.00` | `>200k`: `2.50 / 15.00 / 0.25 / 0` |
| `google/gemini-2.5-flash` | `0.30` | `2.50` | `0.03` | `0.00` | 无 |
| `google/gemini-decision-1` | `0.10` | `0.00` | `0.00` | `0.00` | 无 |
| `anthropic/claude-fable-5-2` | `8.00` | `40.00` | `0.20` | `10.00` | 无 |
| `anthropic/claude-fable-5-1` | `10.00` | `50.00` | `0.25` | `12.50` | 无 |
| `anthropic/claude-fable-5` | `10.00` | `50.00` | `1.00` | `12.50` | 无 |
| `anthropic/claude-opus-5-5` | `4.00` | `20.00` | `0.20` | `5.00` | 无 |
| `anthropic/claude-opus-5` | `5.00` | `25.00` | `0.50` | `6.25` | 无 |
| `anthropic/claude-opus-4-6` | `5.00` | `25.00` | `0.50` | `6.25` | 无 |
| `anthropic/claude-opus-4-5` | `5.00` | `25.00` | `0.50` | `6.25` | 无 |
| `anthropic/claude-opus-4-1` | `15.00` | `75.00` | `1.50` | `18.75` | 无 |
| `anthropic/claude-sonnet-5-5` | `2.00` | `10.00` | `0.10` | `2.50` | 无 |
| `anthropic/claude-sonnet-5` | `2.00` | `10.00` | `0.20` | `2.50` | 无 |
| `anthropic/claude-sonnet-4-6` | `3.00` | `15.00` | `0.30` | `3.75` | 无 |
| `anthropic/claude-sonnet-4-5` | `3.00` | `15.00` | `0.30` | `3.75` | `>200k`: `6.00 / 22.50 / 0.60 / 7.50` |
| `anthropic/claude-haiku-4-5` | `1.00` | `5.00` | `0.10` | `1.25` | 无 |
| `openai/gpt-6.3-astra` | `8.00` | `40.00` | `0.40` | `10.00` | `>272k`: `16.00 / 60.00 / 0.80 / 20.00` |
| `openai/gpt-6.2-astra` | `8.00` | `40.00` | `0.40` | `10.00` | `>272k`: `16.00 / 60.00 / 0.80 / 20.00` |
| `openai/gpt-6-astra` | `10.00` | `50.00` | `1.00` | `12.50` | `>272k`: `20.00 / 75.00 / 2.00 / 25.00` |
| `openai/gpt-6.2-sol` | `2.00` | `10.00` | `0.10` | `2.50` | `>272k`: `4.00 / 15.00 / 0.20 / 5.00` |
| `openai/gpt-6.1-sol` | `2.00` | `10.00` | `0.10` | `2.50` | `>272k`: `4.00 / 15.00 / 0.20 / 5.00` |
| `openai/gpt-6.1-terra` | `1.00` | `5.00` | `0.05` | `1.25` | `>272k`: `2.00 / 7.50 / 0.10 / 2.50` |
| `openai/gpt-6-luna` | `0.10` | `0.50` | `0.01` | `0.125` | 无 |
| `openai/gpt-5` | `1.25` | `10.00` | `0.125` | `0.00` | 无 |
| `openai/gpt-4.1` | `2.00` | `8.00` | `0.50` | `0.00` | 无 |
| `openai/o3` | `2.00` | `8.00` | `0.50` | `0.00` | 无 |
| `typesafe/jev-latest` | `0.042` | `0.00` | `0.00` | `0.00` | 无 |
| `deepseek/deepseek-chat` | `0.28` | `0.42` | `0.028` | `0.00` | 无 |
| `deepseek/deepseek-reasoner` | `0.28` | `0.42` | `0.028` | `0.00` | 无 |

### 4.5 费用计算与聚合精度规范
1. **计费形态判定 `resolveModelBillingKind(rawModel)`**：
   - 前缀匹配 `/^(?:ollama|lmstudio|vllm|llamacpp|llama\.cpp|local)\//i` -> `'local'`；
   - 前缀匹配 `/^(?:agy|claude-code|gemini-web)\//i` 或 `/^magpie\/(?:codex|gemini-web)\//i` 或包含 `-plan/` -> `'subscription'`；
   - 其余 -> `'api-key'`。
2. **`calculateTokenUsageCost` 严格决策序**：
   - 若 `nativeCostUsd !== undefined && Number.isFinite(nativeCostUsd) && nativeCostUsd > 0`：返回 `{ costUsd: nativeCostUsd, costSource: 'native', billingKind }`；
   - 若 `billingKind === 'local'`：返回 `{ costUsd: 0, costSource: 'local_free', billingKind }`；
   - 若 `uncachedInputTokens + cacheReadTokens + cacheWriteTokens + outputTokens <= 0`：返回 `{ costUsd: 0, costSource: nativeCostUsd === 0 ? 'native' : 'unknown', billingKind }`；
   - 查找 `entry = resolveModelPriceEntry(model, dynamicCatalog)`：未命中返回 `{ costUsd: 0, costSource: 'unknown', billingKind }`；
   - 命中 `entry` 时：令 `promptTokens = uncachedInputTokens + cacheReadTokens + cacheWriteTokens`，在 `entry.tiers` 中选取满足 `promptTokens > tier.abovePromptTokens` 的最高阈值档位（无命中则用基础档），计算：
     `costUsd = (uncachedInputTokens * rate.inputPerMillionUsd + outputTokens * rate.outputPerMillionUsd + cacheReadTokens * rate.cacheReadPerMillionUsd + cacheWriteTokens * rate.cacheWritePerMillionUsd) / 1_000_000`，返回 `costSource: entry.source`。
3. **聚合精度保护**：
   - `sqliteReader.ts` 在计算单条 `pi_entries`、单个 `gw_spans` AI 请求、分桶 `TokenUsageBucket` 与 `LiveSession.promptCachePageStats` 时**禁止调用 `.toFixed(2)` 截断小数**（最多在最终输出边界做 `Math.round(val * 1e6) / 1e6` 消除 IEEE-754 尾数噪点），确保数千次微额调用（如单次 `$0.0004` 的 `wake.judge` 或轻量对话）累加不丢失精度。
   - 多个请求聚合后的 `costSource` 合并优先级：若包含 `'native'` 且无估算项则为 `'native'`；否则依次按 `'models_dev' > 'fallback' > 'local_free' > 'unknown'` 取主导来源。

---

## 5. SQLite 只读解析修正：服务端 Trace 分页、子 Agent 状态机与拓扑边聚合

### 5.1 7 日 `gw_spans` 服务端两阶段分页（`readBotTracePage`）
`gw_spans` 表拥有索引 `gw_spans_trace ON gw_spans(trace_id)` 与 `gw_spans_name ON gw_spans(name, start_at)`。针对单库数百条 Trace 场景，`sqliteReader.ts` 实现 `readBotTracePage(db, params)`：

1. **查询窗口与链路原因分类**：
   - 过滤近 7 日记录：`WHERE start_at >= :since7d`（`:since7d = now - 7 * 86_400_000`）。
   - 每个 `trace_id` 的分类原因（`wakeReason`）按以下确定性优先级提取：
     1. 若该 Trace 内存在 `name = 'wake'` 的 Span 且 `json_extract(attributes, '$.reason')` 非空，取该 `reason`（如 `mention`、`dm`、`relevant`、`judge_no`、`timer`、`routine`、`steer`、`child`、`model`）；
     2. 否则按时间最早的根 Span（`parent_id IS NULL`）的 `name` 映射：`inbox.receive` / `inbox.apply` -> `'inbox'`；`pi.durable.submit` / `pi.durable.phase` -> `'submit'`；`call` / `send` / `channel.send` / `react` -> `'channel'`；其余（如 `gateway.start`、`channel.connect`、`channel.backfill`） -> `'system'`。严禁将无 `wake` Span 的后台链路硬编码伪装为 `'relevant'`。
2. **阶段一：按 `trace_id` 聚合元数据、统计筛选项与分页定位**：
   - 在只读事务内对近 7 日 `gw_spans` 按 `trace_id` 分组读取轻量摘要：`min_start = MIN(start_at)`、`max_start = MAX(start_at)`、`has_error = MAX(CASE WHEN status = 'error' OR (error IS NOT NULL AND error != '') THEN 1 ELSE 0 END)`、唤醒 `reason` 与根 Span `name`；
   - 在全量 7 日聚合集上统计 `availableReasons: TraceReasonCount[]`（按 `count DESC, reason ASC` 排序）与全局 `errorTraces`；
   - 应用筛选条件：
     - `query.status === 'error'`：仅保留 `has_error === 1`；
     - `query.reason && query.reason !== 'all'`：仅保留 `resolvedReason === query.reason`；
     - `query.searchQuery`（非空去首尾空白 `q`）：仅保留满足 `trace_id` 含 `q` 或存在于 `SELECT DISTINCT trace_id FROM gw_spans WHERE start_at >= :since7d AND (name LIKE :pat OR error LIKE :pat OR attributes LIKE :pat)` 的 `trace_id`；
   - 按 `max_start DESC, trace_id DESC` 排序得到有序命中列表 `matchedSummaries`（长度 `total`）；
   - **跨页焦点定位（`focusTraceId`）**：
     - `pageSize = clamp(query.pageSize ?? 20, 5, 100)`，`totalPages = Math.max(1, Math.ceil(total / pageSize))`；
     - 若传入非空 `query.focusTraceId`：在 `matchedSummaries` 中查找其下标 `idx`；若 `idx >= 0`，自动令 `resolvedPage = Math.floor(idx / pageSize) + 1`，否则令 `resolvedPage = clamp(query.page ?? 1, 1, totalPages)`，并额外单独按 `trace_id = query.focusTraceId` 查出 `focusedTrace`（若库中存在）随结果返回；
   - 截取当前页切片 `pageSlice = matchedSummaries.slice((resolvedPage - 1) * pageSize, resolvedPage * pageSize)`（最多 `pageSize` 个 `trace_id`）。
3. **阶段二：仅拉取当前页 `trace_id` 的完整 Span 明细**：
   - 执行 `SELECT span_id, trace_id, parent_id, name, start_at, end_at, status, error, attributes, links FROM gw_spans WHERE trace_id IN (?, ...) ORDER BY start_at ASC`（完全命中 `gw_spans_trace` 索引）；
   - 对每个 `pi.ai.request`（或携带 `usage.*` 属性的模型请求 Span）调用 `calculateTokenUsageCost` 汇总该 Trace 的 `totalTokens`、`cacheHitRatio`、`totalCostUsd` 与 `costSource`，组装 `SpanTrace[]`。
4. **`getBotDetail` 协同减负**：
   - `getBotDetail` 内部直接复用 `readBotTracePage(db, { page: 1, pageSize: 20 })`，将 `firstPage.items` 填入 `BotDetailBundle.traces`，将 `{ totalTraces: firstPage.total, errorTraces: firstPage.errorTotal, availableReasons: firstPage.availableReasons }` 填入 `BotDetailBundle.traceSummary`。

### 5.2 子 Agent 真实状态机与 `control.sock /children` 类型对齐
对照 `pi-durable-bot/dist/agent/children.js`、`dist/agent/agent.js` 与 `dist/bot/bot.js` 源码，冻结以下解析规范：

1. **`LiveControlChild` 精确接口对齐（修复 `output` 对象类型失配）**：
   `pi-durable-bot` 的 `childActivity` 返回的 `calls[*].output` 结构为 `{ line?: string; at?: number }`（且 `codemode` 调用可包含递归嵌套 `inner`），顶层 `childInfo` 包含 `failed?: string`：
   ```typescript
   export interface LiveControlChildCall {
     readonly id?: string;
     readonly name?: string;
     readonly preview?: string;
     readonly since?: number;
     readonly output?: string | { readonly line?: string; readonly at?: number };
     readonly inner?: LiveControlChildActivity;
   }

   export interface LiveControlChildActivity {
     readonly calls?: readonly LiveControlChildCall[];
     readonly compacting?: boolean;
     readonly model?: {
       readonly provider?: string;
       readonly id?: string;
       readonly thinking?: string;
       readonly retry?: { readonly count?: number; readonly at: number; readonly error: string };
     };
     readonly waiting?: {
       readonly children?: readonly string[];
       readonly any?: boolean;
       readonly until?: number;
     };
   }

   export interface LiveControlChild {
     readonly id: string;
     readonly conversationId?: number;
     readonly parent?: string;
     readonly title?: string;
     readonly place?: string;
     readonly routine?: string;
     readonly model?: string;
     readonly thinking?: string;
     readonly startedAt?: number;
     readonly since?: number;
     readonly endedAt?: number;
     readonly stoppedAt?: number;
     readonly failed?: string;
     readonly waitingMessages?: number;
     readonly activity?: LiveControlChildActivity | null;
   }
   ```
   提取 `currentTool` 时若 `firstCall.inner?.calls?.length` 非空可展示内层正在运行的工具，读取 `lastOutputLine` 时必须兼容 `typeof call.output === 'string' ? call.output : call.output?.line`，确保传入 `redactText` 的参数恒为 `string`。

2. **7 态确定性优先级判定算法（`deriveSubagentStatus`）**：
   - 输入证据：
     - `controlChildrenLoaded: boolean`（主机 `Gateway` 在线且 `GET /children` HTTP 200 成功解析时为 `true`；注意 `GET /children` 返回 `bot.children` 全量历史+活跃记录）；
     - `liveChild?: LiveControlChild`（`controlChildrenById.get(childId)`）；
     - `docRecord?: ChordChildRecord`（重放 `bot.children` 文档得到的记录；注意多轮 `task send` 追单在 `deliver()` 中设置 `record.since ??= now` 时**不会清除上一轮残留的 `record.endedAt`**，因此严禁使用 `endedAt === undefined` 作为活跃前置条件）；
     - `hasLiveActivityDoc: boolean`（重放 `bot.children.live` 文档中存在该 `childId` 活动项）；
     - `nonTerminalTasksCount: number`（该 `childId` 关联的 `bot.child-reporter` 任务及子会话 `conversationId` 下非 `bot.child-anchor` 的 `pi_tasks` 中 `status !== 'terminal'` 的数量；注：`bot.child-anchor` 在子 Agent 存活或等待追单期间可能保持或终结，以实际执行任务 `pi.generation` / `pi.tool` / `bot.child-reporter` 为准）；
     - `activeSubmissionsCount: number`（子会话 `pi_submissions` 中 `status IN ('queued', 'placed')` 的数量）；
     - `routineRun?: { result: string; exitCode?: number; endedAt?: number }`（`bot_routine_runs` 中 `result === 'child'` 或 `output === childId` 的关联记录）；
     - `latestReporterOutcome?: 'done' | 'failed' | 'aborted'`、`latestSubmissionFailureReason?: string`、`lastAssistantStopReason?: string`。
   - **步骤 1（判定是否处于真实活跃态 `isTrulyWorking`）**：
     - 分支 A（`controlChildrenLoaded === true`，实时网关内存为唯一权威）：
       `isTrulyWorking = liveChild !== undefined && typeof liveChild.since === 'number' && liveChild.stoppedAt === undefined`；
     - 分支 B（`controlChildrenLoaded === false`，离线快照或套接字超时回退）：
       记 `dbHasActiveExecution = nonTerminalTasksCount > 0 || activeSubmissionsCount > 0 || hasLiveActivityDoc || (routineRun?.result === 'running' && routineRun.endedAt === undefined)`；
       若有 `docRecord`：`isTrulyWorking = docRecord.stoppedAt === undefined && typeof docRecord.since === 'number' && dbHasActiveExecution`；
       若为孤立子会话回退节点（无 `docRecord`）：`isTrulyWorking = gatewayRunning && dbHasActiveExecution`。
   - **步骤 2（活跃态细分，当 `isTrulyWorking === true`）**：
     - 若 `liveChild?.activity?.waiting` 非空 -> `'waiting'`；
     - 否则若 `liveChild?.activity?.model?.retry` 非空或子会话存在 `status === 'sleeping'` 的 `pi_tasks` -> `'sleeping'`；
     - 否则 -> `'running'`。
   - **步骤 3（终态细分，当 `isTrulyWorking === false`）**：
     - 若 `(liveChild?.stoppedAt ?? docRecord?.stoppedAt) !== undefined` 或 `routineRun?.result === 'stopped'` -> `'stopped'`；
     - 否则若 `latestReporterOutcome === 'aborted'` 或 `latestSubmissionFailureReason === 'aborted'` 或 `lastAssistantStopReason === 'aborted'` -> `'aborted'`；
     - 否则若 `Boolean(liveChild?.failed || docRecord?.failed)` 或 `latestReporterOutcome === 'failed'` 或 `(latestSubmissionFailureReason !== undefined && latestSubmissionFailureReason !== 'aborted')` 或 `routineRun?.result === 'error' || routineRun?.result === 'timeout'` 或 `lastAssistantStopReason === 'error'` -> `'failed'`；
     - 否则 -> `'completed'`。
   - **步骤 4（时间戳与计数同步）**：
     - `isActive = (status === 'running' || status === 'waiting' || status === 'sleeping')`；
     - `lastActivityAt = stoppedAt ?? endedAt ?? maxEntryOrTaskTimestamp ?? startedAt`；
     - `Bot.activeChildrenCount` 严格取树中 `isActive === true` 的节点总数（当 `GET /status` 返回 `children` 数值且 `controlChildrenLoaded` 为真时两者一致）。

### 5.3 拓扑连线全历史消息时间聚合（`sqliteReader.ts` & `topologyBuilder.ts`）
为支撑 4 档时间活跃度（特别是区分 `> 24h` 有历史消息的 `dormant` 边与从未产生任何消息的 `idle` 边），修复此前仅按 `at >= since24h` 截断查询并伪造默认时间戳的逻辑：

1. **外部频道位置统计（`PlaceTrafficStat`）**：
   - 利用 `gw_messages_place(place, at)` 与 `gw_events_place(place, at)` 索引，按 `(channel, place)` 聚合全表未删除消息与事件：
     ```sql
     SELECT
       channel,
       place,
       COUNT(*) AS total_messages,
       SUM(CASE WHEN at >= ? THEN 1 ELSE 0 END) AS messages_24h,
       SUM(CASE WHEN at >= ? THEN 1 ELSE 0 END) AS messages_1h,
       MAX(at) AS last_message_at
     FROM gw_messages
     WHERE place IS NOT NULL AND deleted_at IS NULL
     GROUP BY channel, place
     ```
     同时从 `gw_events WHERE place IS NOT NULL` 补充 `wakes_24h`、`wakes_1h` 及非普通消息交互事件（如 `interaction`、`form`、`command`）的最近时间戳。
   - 在 `topologyBuilder.ts` 构建 `channel-to-bot` 边时：
     - `lastMessageAt` 取该 Bot 在对应 `placeAddress`（账号级回退端点取该 `channel` 账号下）的真实 `last_message_at`，若无任何历史消息记录则严格设为 `null`（`lastActiveAt` 设为 `0`，严禁回退填入 `now - 86_400_000`）；
     - `messageCount24h`（及 `messages24h`）取 `messages_24h`，`totalMessageCount` 取 `total_messages`。
2. **跨 Bot 协作事件统计（`collaborationEvents`）**：
   - `sqliteReader.ts` 查询跨 Bot 协作候选消息时不再受全局最后 120 条 `gw_events` 挤占，单独查询含提及或由 Bot 发送的近期消息（`LIMIT 500`）与 `bot_timers` / `bot_wakes` 中的跨 Bot `pots wake` 记录，同时关联 `bot_wakes` / `gw_spans` 填入接收方真实 `traceId`；
   - `topologyBuilder.ts` 生成 `InterBotMessage` 时写入 `traceOwnerBotId: toBot.id`；构建有向 `bot-to-bot` 边时汇总全窗口 `lastMessageAt = MAX(evt.timestamp)`、`messageCount24h` 与 `totalMessageCount`。
3. **统一分档函数 `resolveEdgeRecencyTier(lastMessageAt: number | null, nowMs: number): EdgeRecencyTier`**：
   - `lastMessageAt === null || lastMessageAt <= 0` -> `'idle'`；
   - `nowMs - lastMessageAt <= 3_600_000` -> `'active'`；
   - `nowMs - lastMessageAt <= 86_400_000` -> `'recent'`；
   - 其余（`> 86_400_000`） -> `'dormant'`。

---

## 6. 零远端插件 SSH 同构协议扩展

`sshRemoteWorker.ts` 与 `sshCollector.ts` 在保持 `/usr/bin/ssh` 参数数组白名单校验、`BatchMode=yes` 与零远端磁盘落盘安全边界不变的前提下，完成两项同构扩展：

1. **内联共享定价模块与动态目录注入**：
   - `COMPILED_WORKER_FILES` 列表设为 `['shared/redact.js', 'shared/modelPricing.js', 'main/collectors/sqliteReader.js', 'main/collectors/localCollector.js']`；
   - 所有携带 SQLite 解析的 `RemoteWorkerRequest`（`snapshot`、`bot-detail`、`conversation-page`、`trace-page`、`subagent-tree`、`subagent-session`）支持可选字段 `readonly pricingOverrides?: Readonly<Record<string, ModelPriceEntry>>`；主进程 `sshCollector` 自动注入 `modelPricingService.getDynamicCatalogSnapshot()`，保证 SSH 远端主机无需访问外网即可使用与本机完全一致的最新 `Models.dev` 单价。
2. **新增远端 `trace-page` 操作**：
   - `RemoteWorkerRequest` 联合类型新增：
     ```typescript
     | {
         readonly op: 'trace-page';
         readonly potsHome: string;
         readonly hostId: string;
         readonly folderId: string;
         readonly botId: string;
         readonly query?: TracePageQuery;
         readonly now?: number;
         readonly pricingOverrides?: Readonly<Record<string, ModelPriceEntry>>;
       }
     ```
   - `sshCollector.ts` 新增 `collectSshBotTracePage(...)`，`PotsBackendService.getBotTracePage(botId, query)` 根据 `botId` 所属主机连接模式透明路由至本机 `sqliteReader` 或 `collectSshBotTracePage`。

---

## 7. 前端视觉重构与交互规范

### 7.1 拓扑连线双维正交编码与双层流光实现（`TopologyEdgeComponent.tsx` & `index.css`）
1. **CSS 语义变量新增（`src/renderer/index.css`）**：
   - 亮色主题（`:root, [data-theme="light"]`）：
     `--edge-channel-active: #0284C7; --edge-channel-active-bg: #E0F2FE; --edge-channel-recent: #2563EB; --edge-channel-dormant: #64748B; --edge-mention-active: #7C3AED; --edge-mention-bg: #F3E8FF; --edge-wake-active: #0D9488; --edge-wake-bg: #CCFBF1; --edge-error: #DC2626; --edge-error-bg: #FEF2F2;`
   - 暗色主题（`[data-theme="dark"]`）：
     `--edge-channel-active: #38BDF8; --edge-channel-active-bg: #0C4A6E; --edge-channel-recent: #60A5FA; --edge-channel-dormant: #64748B; --edge-mention-active: #A78BFA; --edge-mention-bg: #2E1065; --edge-wake-active: #2DD4BF; --edge-wake-bg: #115E59; --edge-error: #F87171; --edge-error-bg: #450A0A;`
2. **正交样式映射表（严禁用虚线区分 `@mention`）**：
   - **线型（仅取决于 `recencyTier`）**：
     - `'active'` 与 `'recent'`：`strokeDasharray: undefined`（100% 连续实线，涵盖外部频道边与跨 Bot `@mention` / `pots wake` 边）；
     - `'dormant'`：`strokeDasharray: '5 4'`；
     - `'idle'`：`strokeDasharray: '2 6'`。
   - **双层流光脉冲（仅当 `recencyTier === 'active'` 且未被聚焦衰减压暗时渲染）**：
     - 底层 `<BaseEdge>` 保持完整连续实线（确保肉眼识别恒为实线）；
     - 顶层叠加第二条同 `d` 属性的 `<path className="pots-edge-pulse" />`：`fill="none"`、`stroke={pathwayColor}`、`strokeWidth={baseWidth + 0.8}`、`strokeLinecap="round"`、`strokeDasharray="10 86"`，通过 CSS `@keyframes potsEdgePulse { from { stroke-dashoffset: 96; } to { stroke-dashoffset: 0; } }` 以 `2.6s linear infinite` 沿 `source -> target` 方向平滑推进；在 `@media (prefers-reduced-motion: reduce)` 下自动隐藏脉冲层。
   - **终点方向箭头（自定义 SVG `<marker>` 或差异化 Marker）**：
     - 外部频道流：紧凑开放折线箭头（`6×6px`）；
     - 跨 Bot `@mention`（`shared-channel-mention`）：靛紫实心闭合三角箭头（`7×7px`）；
     - 跨 Bot `pots wake` / `pots chat`：青绿实心闭合有向箭头（`7×7px`）；
     - 异常告警（`hasError`）：珊瑚红实心闭合箭头。

### 7.2 时间胶囊确定性走廊防遮挡布局算法（`src/renderer/utils/edgeBadgeLayout.ts`）
为确保常驻时间胶囊在 `1440×900` 与 `1280×800` 下零遮挡卡片、零相互压盖，由纯函数 `computeEdgeBadgePlacements` 统一计算每条可见边的胶囊显示策略与精确画布坐标 `(badgeX, badgeY)`：

1. **紧凑文案格式**：
   - `formatEdgeAgeShort(lastMessageAt, nowMs)`：`< 60s` 为 `<1m ago`，`< 60m` 为 `${m}m ago`，`< 24h` 为 `${h}h ago`，`>= 24h` 为 `${d}d ago`；
   - 胶囊完整短标签：外部频道边为 `${age}`（主干归并时为 `${age} · ${fanoutCount}`）；跨 Bot `@mention` 为 `@ ${age}`（双向归并时为 `@ ⇄ ${age}`）；`pots wake` 为 `wake ${age}`；异常边带 `! ` 前缀。标准胶囊包围盒按 `width = 68px, height = 18px`（归并胶囊 `width = 82px`）参与几何碰撞检测。
2. **禁放包围盒集合（`forbiddenRects`）**：
   - 收集全部 `ChannelGroupNode`（`x ∈ [20, 264]`）、全部 `HostGroupNode` 顶部标题栏（`[host.x, host.y, host.width, 52]`）以及全部 `BotCardNode` 绝对坐标外扩 `4px` 边距（`[botAbsX - 4, botAbsY - 4, 252, 112]`）。
3. **默认全览态归并降噪（仅在无节点选中/悬停聚焦时生效）**：
   - `recencyTier === 'idle'` 的边默认不生成常驻胶囊；
   - **同源广播扇出主干归并**：对同一 `sourceId`（具名频道端点）发出的所有 `channel-to-bot` 边，若存在 `> 3` 条边具有相同的 `recencyTier`（非 `idle`）且彼此 `lastMessageAt` 差值 `<= 60_000 ms`，仅保留纵坐标最接近扇出重心的 1 条代表边挂载汇总胶囊 `${age} · ${count}`，其余同批次扇出分支隐藏重复常驻胶囊；时间戳不同的独立频道边各自保留胶囊；
   - **双向跨 Bot 对等边归并**：若 `A -> B` 与 `B -> A` 同种 `interactionMode` 同时存在，在默认态仅在最新一条边上挂载 `@ ⇄ ${latestAge}` 合并胶囊；
   - **节点聚焦/悬停无损展开**：一旦用户悬停或点击选中某 `Bot` 或 `Channel`，该节点关联的全部连线解除上述归并（`idle` 边同步显示 `无消息`），逐条独立参与走廊防碰撞排布。
4. **走廊安全锚点选取与扫线斥力求解**：
   - `channel-to-bot` 边：对于第 0 主机列（`host.x === 388`），锚点 `x` 置于 `128px` 主干走廊安全带（默认主轨 `x = 324`，高密度交错双轨 `x ∈ { 298, 350 }`），初始 `y0 = 0.35 * sourceY + 0.65 * targetY`；对于右侧扩展主机列（`host.x > 400`），锚点置于目标主机左边界外侧 `36px` 纵向走廊内。
   - `bot-to-bot` 边：从正交折线段集合中选取**完全不与任何 `forbiddenRects` 相交的最长走廊直线段**（如 `24px` 水平行走廊中线 `y = rowBottom + 12` 或 `48px` 垂直列走廊中线 `x = colRight + 24`），取该无遮挡走廊段中点为初始 `(x0, y0)`。
   - **优先级碰撞消解**：将候选胶囊按 `isHoveredEdge > isFocusedEdge > hasError > active > recent > dormant` 排序依次放入已占用胶囊矩形集 `placedBadges`；若新胶囊与已有胶囊距离 `< 4px` 或触碰 `forbiddenRects`，在所属走廊允许轴向上按 `[+22, -22, +44, -44]`（主干走廊同步尝试左右微轨 `298 / 350`）搜索最近无冲突安全位；若全部安全候选位均冲突且当前处于未聚焦默认态，自动折叠低优先级 `dormant` 常驻胶囊（悬停单边时恒以最高 Z-index 浮层完整渲染）。

### 7.3 正式版空态接入向导与 `gw_spans` 分页视图规范
1. **正式版 `EmptyClusterGuide.tsx`**：
   - 标题：`当前未发现已接入的 Pots Bot 实例`；
   - 状态区：以等宽列表展示 `runtimeConfig.effectiveLocalHomes` 的探测路径、目录存在性与 `Gateway` 运行状态；
   - 操作区：主按钮 `配置 $POTS_HOME / 添加 SSH 主机`（触发 `onOpenHostManager`）、次按钮 `重新扫描本机`（触发 `onScanLocal`）；
   - 指引区：简要列出标准实例目录结构 `~/.pots/bots/<bot-id>/bot.json` 与初始化命令 `pots init`，零演示模式按钮。
2. **`HistoryAndTraceTab.tsx` 与 `TraceWaterfallPanel.tsx` 分页升级**：
   - 子视图切换按钮文案显示真实总数：`7 日 gw_spans 追踪 (${detail.traceSummary.totalTraces})`；
   - 顶部增设紧凑筛选分页头栏：
     - 原因筛选下拉框：`全部原因 (${totalTraces})` 及 `availableReasons` 动态选项（`${reason} (${count})`）；
     - 错误过滤按钮：`仅看错误 (${errorTraces})`；
     - 搜索输入框（300ms 防抖）：`搜索 trace_id、Span 名称、错误或属性...`；
     - 右侧分页状态与翻页按钮：`第 ${page} / ${totalPages} 页（共 ${total} 条）`、`上一页`、`下一页`；
   - 当 `traceFocusIntent` 到达且 `intentSeq` 未消费时：重置筛选为 `{ reason: 'all', status: 'all', searchQuery: '' }`，调用 `potsAdapter.getBotTracePage(botId, { pageSize: 20, focusTraceId: intent.traceId })`，将返回页设为当前页并选中 `intent.traceId`，随即调用 `onConsumeTraceFocusIntent(intent.intentSeq)` 释放意图，确保后续点击其他 Trace 与翻页 100% 自由响应。

---

## 8. 测试架构、增强夹具与开源防泄漏门禁

### 8.1 增强隔离测试与开源展示截图夹具（`tests/fixtures/createPotsFixture.ts`）
扩展 `createPotsFixture`（或提供 `createShowcaseClusterFixture` 模式），生成 100% 遵循 RFC 2606 / RFC 5737 虚构标识的真实临时多 `$POTS_HOME` 目录与真实 32 表 `bot.sqlite` 数据库：
1. **多主机与多状态覆盖**：通过多个隔离本地 `$POTS_HOME` 目录（或结合受控本地 SSH 回环探测脚本）呈现 2~3 个主机容器与 8~10 个涵盖 `working`、`waiting`、`idle`、`error`、`offline` 的 Bot 实例（通用命名如 `coordinator`、`architect`、`backend-worker`、`ui-builder`、`qa-runner`、`ops-agent`、`mail-triage`、`alert-watcher`）。
2. **4 档连线活跃度全覆盖**：在 `gw_messages` 与 `gw_events` 中精确构造距 `now` 为 `4m` / `22m`（`active <= 1h`）、`3h` / `14h`（`recent 1h~24h`）、`2d` / `5d`（`dormant > 24h`）及无消息记录（`idle`）的外部具名频道与跨 Bot `@mention`、`pots wake` 样本。
3. **多页 `gw_spans` 样本**：为 `coordinator` 构造 `>= 36` 条近 7 日独立 `trace_id`（横跨至少 2 页，含 `mention`、`timer`、`judge_no`、`submit` 及 `status = 'error'` 的 Span 树）。
4. **多级前缀零账单模型样本**：写入 `agy/gemini-4-neon`、`agy/gemini-4-carbon`、`magpie/google/models/gemini-4-hydrogen`、`agy/claude-opus-5-5`、`google-decisions/gemini-decision-1` 且原生 `usage.cost.total = 0` 的真实 Token 记录，以及 `ollama/qwen3:32b` 本地免费模型记录。
5. **多态嵌套子 Agent 样本**：构造 3 层子 Agent 树，同时覆盖在线 `control.sock` 汇报活跃的 `running` / `waiting` 子 Agent，以及 `control.sock` 汇报 `since: undefined`（或离线 `pi_tasks.status = 'terminal'`）的 `completed`、`failed`、`aborted`、`stopped` 历史子 Agent（含多轮追单残留旧 `endedAt` 但新 `since` 正在运行的边界用例）。

### 8.2 自动化集成测试与 Electron 点击 E2E 规范
1. **自动化集成测试（`tests/integration/`，零单元测试）**：
   - `model-pricing.integration.test.ts`：启动本地临时 HTTP 服务模拟 `Models.dev` JSON（经 `POTS_UI_MODELS_DEV_URL` 注入），验证 `userData/models-dev-cache.json` 原子落盘、24h TTL 命中、HTTP 超时/500 静默降级至离线兜底表、多级前缀与快照日期归一化、长上下文 `tiers` 阶梯计费、本地 `ollama/*` 保持 `$0.00` 以及本机与 SSH Worker 计费结果完全一致；
   - `trace-pagination-and-subagents.integration.test.ts`：验证 > 35 条 Trace 的两阶段服务端分页、按 `reason` / `error` / `searchQuery` 过滤、`focusTraceId` 跨页页码自动定位，以及子 Agent 7 态状态机在「`GET /children` 返回全量历史记录」「多轮追单保留旧 `endedAt`」「离线陈旧 `since` 但 `pi_tasks` 已 `terminal`」「`call.output` 为 `{ line, at }` 对象」四种边界下的零误判与零异常；
   - `topology-recency-and-redaction.integration.test.ts`：验证 `TopologyEdge` 的 `lastMessageAt`、`recencyTier`（4 档）、`messageCount24h`、`totalMessageCount` 精确聚合，以及双层 `[secret]` 掩码零明文泄漏；
   - `restricted-ops-and-safety.integration.test.ts`：验证 `POTS_UI_PROTECT_REAL_HOME=1` 生产保护锁拦截与隔离夹具内真实 `restartBot`、`restartHostGateway` 闭环。
2. **真实 Electron 应用点击 E2E 与公开截图生成（`tests/e2e/`）**：
   - `real-cluster.e2e.spec.ts`：直连本机真实 `~/.pots`（开启 `POTS_UI_PROTECT_REAL_HOME=1`），验证双分辨率（`1440×900` / `1280×800`）亮/暗拓扑连线活跃度与时间胶囊零遮挡、本机非 `$0.00` 等效费用显示、历史已终结子 Agent 零误报为 `running`、数百条 `gw_spans` 分页翻页与筛选及跨视图跳转定位零锁死、只读配置 `[secret]` 脱敏与重启弹窗取消闭环；
   - `fixture-ops-and-showcase.e2e.spec.ts`：基于隔离真实 SQLite 夹具验证空态首次接入向导（断言零 Demo 按钮残留）、真实单 Bot 与 Gateway 重启闭环，并在 `1440×900` 下经真实 Electron 采集链路重新生成 `docs/images/*.png` 全部 7 张公开脱敏展示截图。

### 8.3 公开仓库防泄漏门禁
在提交或发布前，对全部 Git 受追踪文件（含 `docs/prd/`、`docs/rfc/`、`README*.md`、`src/`、`tests/`）执行正则审计，以下任一类别命中数大于 `0` 即阻断合入：
1. `.agent/` 内部编排路径被纳入 Git 追踪；
2. 真实操作系统个人主目录绝对路径、私人计算机名或私有集群实例名；
3. 真实 API 密钥、OAuth 令牌或 PEM 私钥块；
4. 真实 Discord / Slack / Telegram / Feishu / WeChat 频道或用户 ID、真实个人邮箱及非 RFC 5737 测试段的私有内网/Tailscale IP。

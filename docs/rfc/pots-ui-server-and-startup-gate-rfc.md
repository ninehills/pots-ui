# pots-ui 启动全局进度锁定与独立 Node / Docker 服务端技术架构设计（RFC）

## 1. 背景、设计范围与候选架构方案对比

### 1.1 背景与设计范围
本文档作为 [pots-ui Electron 桌面应用与开源发布技术架构设计](./pots-ui-electron-rfc.md) 的配套架构扩展规范，对齐 [pots-ui 产品需求文档](../prd/pots-ui-prd.md)，冻结以下两项核心能力的工程边界、状态机、类型定义、HTTP 协议与容器交付契约：
1. **启动全局进度显示与界面锁定（Electron 桌面端与 Web 服务端共用）**：在应用启动或鉴权通过后执行首轮多主机集群状态拉取期间，通过显式状态机展示全局加载进度与阶段文案，锁定并灰化底层工作台界面以阻断鼠标点击、滚轮与键盘焦点穿透，保留原生窗口关闭与最小化能力；首轮拉取完成后彻底卸载遮罩以维持空闲 CPU 基线，拉取超时或异常时提供错误详情与手动重试入口。
2. **独立 Node HTTP 服务端与 Docker 容器化部署（支持宿主机 `.ssh` 只读挂载）**：将纯 Node 核心后端服务与 Electron 进程壳解耦，构建零第三方运行时依赖的同源 HTTP + SSE 服务端，支持浏览器端自动切换 `HttpPotsHostAdapter`、可选 `POTS_UI_AUTH_TOKEN` 令牌鉴权、`POTS_UI_READ_ONLY=1` 只读保护锁，以及生产级多阶段 Docker 镜像与跨平台宿主机 `.ssh:ro` 只读挂载适配。

系统延续既有四项安全红线：只读观测主边界、受限宿主运维范围、`$POTS_HOME/secrets/` 与 `.ssh` 私钥明文零业务读取及全出口双层脱敏、`POTS_UI_PROTECT_REAL_HOME=1` 生产 `~/.pots` 重启硬拦截。

### 1.2 候选架构方案对比与定案

#### 1. 启动锁定与底层交互阻断机制

| 评估维度 | 候选方案 A1：整页视图替换骨架屏 | 候选方案 A2：仅使用 CSS `pointer-events: none` 半透明层覆盖 | 采用方案 A3：`StartupGateState` 判别联合状态机 + 底层容器原生 `inert` 属性 + `ready` 态遮罩 DOM 彻底卸载 |
| :--- | :--- | :--- | :--- |
| 界面结构感知与防闪烁 | 首轮加载期不挂载主应用壳，解锁瞬间整树首次挂载引发大幅布局重排 | 挂载主应用壳并叠加遮罩，需额外抑制 `EmptyClusterGuide` 抢先渲染 | 挂载主应用壳（首轮完成前禁止渲染 `EmptyClusterGuide`），底层呈灰化降噪轮廓，解锁过渡平滑无跳变 |
| 指针与键盘焦点隔离 | 无底层控件，但缺失锁定禁用态视觉反馈 | 仅拦截鼠标指针，键盘 `Tab` / `Enter` 仍可聚焦并触发顶栏按钮，辅助技术仍会遍历未就绪节点 | HTML 标准 `inert` 属性一次性将底层容器从指针命中测试、滚轮滚动、键盘 Tab 焦点序与无障碍树中移除 |
| 空闲 CPU 与后台能耗 | 解锁后卸载骨架屏 | 若遮罩仅设 `opacity: 0` 保留在 DOM 中，不确定性进度动画将持续消耗合成帧 | 进入 `ready` 态后 `<StartupGateOverlay>` 返回 `null` 从 DOM 彻底卸载；激活期动画受 `data-window-activity` 非 `active` 态全局 `animation-play-state: paused` 约束 |
| 异常与超时恢复 | 需单独设计独立错误路由页 | 异常仅弹临时 Toast，易导致遮罩常驻死锁 | `StartupGateState` 显式区分 `authenticating` / `bootstrapping` / `ready` / `error` 四态，20 秒硬超时或接口报错自动转入带防重入「重试连接」按钮的 `error` 卡片 |

- **废弃原因**：方案 A1 缺失底层界面灰化锁定感且解锁重排剧烈；方案 A2 无法阻断键盘焦点穿透，存在未就绪状态误触发风险。
- **触发工程原则**：`Experience First`、`Model the Domain`、`Type System Discipline`、`Explain the Number`。

#### 2. 独立 Node HTTP 服务端框架与实时事件推送选型

| 评估维度 | 候选方案 B1：引入 Express / Fastify + `ws` WebSocket 依赖 | 采用方案 B2：基于 Node `>= 24` 原生 `node:http` + 单一边界路由分发器 + 原生 SSE（`text/event-stream`） |
| :--- | :--- | :--- |
| 运行时依赖与包体积 | 新增数十个传递 npm 运行时包，导致 Electron `app.asar` 与 Docker 生产层同步膨胀，增加供应链维护成本 | 零新增 `dependencies`；完全基于 Node 24 标准库（`node:http`、`node:crypto`、`node:fs`、`node:zlib`），Docker 运行镜像无需携带 `node_modules` |
| 边界校验与错误脱敏一致性 | 框架内置错误序列化器与既有 `PotsIpcError` / `formatRedactedErrorDetail` 存在双轨格式差异 | 单一路由出口集中执行鉴权校验、只读锁拦截、256 KB 请求体上限、`PotsIpcErrorCode -> HTTP Status` 映射与统一脱敏 |
| 实时变更通知开销 | `ClusterUpdatedEvent` 仅为服务端向客户端单向广播 `{ updatedAt, reason }`，双向 WebSocket 协议升级冗余 | 浏览器原生 `EventSource('/api/events')` 自动携带同源 `HttpOnly` 会话 Cookie 并支持断线重连，配合 `25s` 注释心跳适配反向代理 |

- **废弃原因**：方案 B1 为固定 23 条同源路由引入不必要的外部运行时依赖树并污染桌面端打包产物。
- **触发工程原则**：`Subtract Before You Add`、`Laziness Protocol`、`Boundary Discipline`。

#### 3. Electron 主进程与纯 Node 核心解耦形态

| 评估维度 | 候选方案 C1：将 `src/main/` 整目录迁移重构为外部 Workspace 子包 | 采用方案 C2：从 `src/main/ipcHandlers.ts` 抽离纯 Node `src/main/backendService.ts`，新增 `src/server/` 与独立 `tsconfig.server.json` |
| :--- | :--- | :--- |
| 改动爆炸半径 | 破坏 `COMPILED_WORKER_FILES` 远端 `pots-mem:///main/...` 虚拟模块相对路径及既有全部集成测试导入路径 | `src/main/{collectors,ops,pricing,runtimeConfig,safetyGuard}` 原地保留零 `electron` 导入；`ipcHandlers.ts` 退化为薄 IPC 绑定层并重导出 `PotsBackendService`，远端采集与既有测试 100% 零路径回归 |
| 静态隔离保证 | 依赖子包 `package.json` 隔离 | `tsconfig.server.json` 显式排除 `src/main/index.ts`、`src/main/ipcHandlers.ts` 与 `src/preload/**` 且仅声明 `"types": ["node"]`，在编译器层拒绝任何 `electron` 模块引入 |

- **废弃原因**：方案 C1 引入高风险路径搬迁且破坏远端内存模块加载器约定路径。
- **触发工程原则**：`Laziness Protocol`、`Boundary Discipline`、`Encode Lessons in Structure`。

#### 4. Docker 容器挂载宿主机 `.ssh:ro` 跨平台适配方案

| 评估维度 | 候选方案 D1：直接挂载 `-v ~/.ssh:/root/.ssh:ro` 由容器内 `/usr/bin/ssh` 原样直读 | 采用方案 D2：只读挂载源目录（默认 `/mnt/host-ssh:ro`）+ `SshRuntimeSandbox` 进程内存临时沙箱（`0700`/`0600` 归一化 + 配置净化 + 可写 `known_hosts`） |
| :--- | :--- | :--- |
| UID/GID 与宽权限兼容性 | 宿主机文件 UID 与容器进程 UID 不一致或挂载权限为 `0644` 时，OpenSSH `sshkey_perm_ok` 直接报 `Bad owner or permissions`（`exit 255`） | 在 `${os.tmpdir()}/pots-ui-ssh-runtime-${uid}-${pid}` 下构建归属当前进程 UID、目录 `0700`、文件 `0600` 的运行时影子目录，100% 通过 OpenSSH 权限校验 |
| macOS 专属配置项与宿主机绝对路径 | macOS `~/.ssh/config` 常见的 `UseKeychain yes` 导致 Linux OpenSSH 报 `Bad configuration option` 退出；`/Users/<name>/.ssh/...` 绝对路径在容器内失效 | 沙箱配置顶部自动注入 `IgnoreUnknown UseKeychain,AddKeysToAgent`，重写 `/(?:Users\|home)/[^/]+/\.ssh` 为沙箱路径，剥离容器内不存在的宿主机 `IdentityAgent` 路径 |
| `:ro` 下的 `known_hosts` 校验与新增主机 | 只读文件系统无法写入新连接主机指纹，非交互 `BatchMode=yes` 连接新主机直接失败 | 沙箱初始复制宿主机 `known_hosts` 种子，配合 `-o StrictHostKeyChecking=accept-new`（可配置为 `yes`）：既有主机指纹不匹配立即硬拦截，新主机写入沙箱临时 `known_hosts`，宿主机 `:ro` 目录零修改 |
| 私钥安全边界 | 直接暴露挂载目录 | 仅通过内核态 `fs.copyFileSync` 复制至进程专属 `0700` 临时目录，进程退出立即递归清理；严禁写入 `POTS_UI_USER_DATA_DIR` 持久化卷，业务代码零字节读取私钥内容，API 展示路径统一折叠还原为 `~/.ssh/<file>` |

- **废弃原因**：方案 D1 在 macOS `UseKeychain` 配置、Linux 非 `root` UID 挂载及容器内新增 SSH 主机三类真实场景下均会触发 OpenSSH `exit 255` 失败。
- **触发工程原则**：`Redesign from First Principles`、`Attack the Premise`、`Make Operations Idempotent`、`Boundary Discipline`。

---

## 2. 冻结共享类型与错误码扩展契约（`src/shared/`）

### 2.1 错误码扩展（`src/shared/ipcChannels.ts`）
在既有 13 个错误码基础上新增 `ERR_UNAUTHORIZED` 与 `ERR_READ_ONLY`，总计 15 个结构化错误码，`IPC_ERROR_CODE_SET` 同步更新：

```typescript
export type PotsIpcErrorCode =
  | 'ERR_NOT_FOUND'
  | 'ERR_INVALID_INPUT'
  | 'ERR_IPC_UNAVAILABLE'
  | 'ERR_UNAUTHORIZED'
  | 'ERR_READ_ONLY'
  | 'ERR_SQLITE_BUSY'
  | 'ERR_SQLITE_CORRUPT'
  | 'ERR_SSH_AUTH'
  | 'ERR_SSH_TIMEOUT'
  | 'ERR_SSH_REMOTE_NODE'
  | 'ERR_SSH_EXEC'
  | 'ERR_POTS_HOME_MISSING'
  | 'ERR_GATEWAY_NOT_RUNNING'
  | 'ERR_OPS_TIMEOUT'
  | 'ERR_PROTECTED_PRODUCTION_HOME';
```

| 新增错误码 | HTTP 状态码映射 | 触发条件与语义边界 |
| :--- | :---: | :--- |
| `ERR_UNAUTHORIZED` | `401` | 服务端已配置 `POTS_UI_AUTH_TOKEN`，且请求未携带有效 `pots_ui_session` 会话 Cookie 或有效 `Authorization: Bearer <token>` 请求头，或登录提交的令牌校验不匹配 |
| `ERR_READ_ONLY` | `403` | 运行时已启用 `POTS_UI_READ_ONLY=1` 只读保护锁，调用方尝试执行配置修改、SSH 主机连接测试、SSH 主机增删、重启单 Bot 或重启主机 Gateway |

### 2.2 启动状态机、鉴权会话与运行时配置类型（`src/shared/types/pots.ts`）

```typescript
export type PotsRuntimeKind = 'electron' | 'server';

export type StartupBootstrapStage =
  | 'probing-session'
  | 'loading-config'
  | 'collecting-cluster'
  | 'finalizing';

export type StartupGateState =
  | {
      readonly kind: 'authenticating';
      readonly authError?: string;
      readonly submitting: boolean;
    }
  | {
      readonly kind: 'bootstrapping';
      readonly attempt: number;
      readonly startedAt: number;
      readonly stage: StartupBootstrapStage;
      readonly completedSteps: number;
      readonly totalSteps: number;
    }
  | {
      readonly kind: 'ready';
      readonly readyAt: number;
    }
  | {
      readonly kind: 'error';
      readonly attempt: number;
      readonly code?: PotsIpcErrorCode;
      readonly summary: string;
      readonly detail?: string;
      readonly timedOut: boolean;
    };

export interface ServerAuthSessionStatus {
  readonly authRequired: boolean;
  readonly authenticated: boolean;
  readonly readOnly: boolean;
}

export interface AppRuntimeConfig {
  readonly localPotsHomes: readonly string[];
  readonly effectiveLocalHomes: readonly LocalHomeProbeSummary[];
  readonly pollIntervalMs: number;
  readonly isTestMode: boolean;
  readonly protectedRealHome: boolean;
  readonly readOnly?: boolean;
  readonly runtimeKind?: PotsRuntimeKind;
  readonly authRequired?: boolean;
}
```

---

## 3. 目标 A 深度设计：启动全局进度显示与界面锁定

### 3.1 启动门禁状态机（`StartupGateState`）与阶段流转

```mermaid
stateDiagram-v2
    [*] --> Bootstrapping_Probe: "应用挂载 (Web 先探测 /api/auth/session，Electron 直接拉取配置)"
    Bootstrapping_Probe --> Authenticating: "Web 返回 authRequired=true 且 authenticated=false (或任意首轮请求返回 401)"
    Authenticating --> Authenticating: "POST /api/auth/login 返回 401 (展示 authError)"
    Authenticating --> Bootstrapping_Collect: "POST /api/auth/login 成功建立 HttpOnly 会话"
    Bootstrapping_Probe --> Bootstrapping_Collect: "Electron 模式或 Web 已鉴权 / 免鉴权"
    Bootstrapping_Collect --> Ready: "首轮集群快照与基础状态在 20s 内成功返回 (含主机级 collectionStatus='error')"
    Bootstrapping_Collect --> Error: "网络/IPC 异常、非 401 服务端错误或超出 20s 启动硬超时"
    Error --> Bootstrapping_Collect: "用户点击「重试连接」(递增 attempt 与世代号，防重入)"
    Ready --> Authenticating: "Web 模式下用户点击顶栏「退出」或后续请求返回 401 (清空内存集群状态)"
```

#### 1. 四阶段进度与文案定义
首轮拉取总步数固定为 `totalSteps = 5`（步骤 1：会话与配置读取；步骤 2–5：并行执行 `getClusterSnapshot`、`getAllInterBotMessages`、`getGlobalTokensMetric`、`getSshCandidates`，每项 Promise 落定即原子递增 `completedSteps`）：

| `stage` 值 | 主状态标题 | 阶段明细文案 | 触发时机 |
| :--- | :--- | :--- | :--- |
| `probing-session` | `正在连接 pots-ui 控制台` | `正在校验访问会话与运行环境...` | Web 模式挂载首跳 `GET /api/auth/session` 期间 |
| `loading-config` | `正在初始化集群工作台` | `正在读取运行时配置与本地 $POTS_HOME 目录...` | 调用 `getRuntimeConfig()` 期间（`completedSteps: 0 -> 1`） |
| `collecting-cluster` | `正在同步多主机集群状态` | `正在扫描本地与 SSH 远端主机拓扑（已完成 ${completedSteps}/${totalSteps}）...` | 并行拉取快照、跨 Bot 消息、全局 Tokens 与 SSH 候选主机期间 |
| `finalizing` | `正在就绪拓扑视图` | `已完成首轮采集，正在构建拓扑布局...` | 数据写入 React 状态并切换 `ready` 前的收尾阶段 |

当 `bootstrapping` 持续时长超过 `3_000ms` 时，在进度条下方补充弱提示文案：`包含 SSH 远端主机采集时首轮同步约需 3–15 秒，请稍候。`

#### 2. 超时阈值、错误边界与重试防重入规则
1. **首轮硬超时阈值**：前端常量 `STARTUP_BOOTSTRAP_TIMEOUT_MS = 20_000`（20 秒，高于后端单主机 SSH 默认超时 `15_000ms`）。超出 `20_000ms` 未完成首轮拉取时，当前启动世代立即中止等待并转入 `{ kind: 'error', timedOut: true, summary: '首轮集群状态拉取超时（>20s）', detail: '请检查后端服务状态或远端 SSH 网络连通性后重试' }`。
2. **系统传输失败与主机采集失败的解耦边界**：
   - 当 `getRuntimeConfig()` 或 `getClusterSnapshot()` 本身抛出异常（IPC 不可用、HTTP 网络断开、5xx 错误、超时）时：若 `extractIpcErrorCode(err) === 'ERR_UNAUTHORIZED'`，转入 `authenticating`；其余异常一律转入 `StartupGateState` 的 `error` 态，在遮罩卡片展示错误码徽标、脱敏摘要与「重试连接」主按钮；
   - 当 `getClusterSnapshot()` 成功返回结构化 `GlobalClusterSnapshot`，即使其中全部 `Host` 均为 `collectionStatus === 'error'`（例如本机 `~/.pots` 尚未创建且远端 SSH 认证失败），状态机仍正常转入 `{ kind: 'ready' }` 解锁界面，由拓扑画布与侧栏渲染红色主机采集失败卡片（或无主机时渲染 `EmptyClusterGuide`），允许用户直接打开「主机管理」修正路径或密钥配置，杜绝因单机配置有误而将用户死锁在遮罩层外。
   - 在首轮并行的附属请求中，`getClusterSnapshot()` 与 `getRuntimeConfig()` 为必成项；`getGlobalTokensMetric()`、`getAllInterBotMessages()`、`getSshCandidates()` 若单路非 `401` 失败，记录非阻塞告警 Toast 并降级为空集合，避免因附属统计慢查询阻塞主拓扑解锁。
3. **世代号防重入与后台轮询门控**：
   - `App.tsx` 维护 `bootstrapGenerationRef`（每次启动、登录成功或点击重试时自增 `1`）与 `bootstrapRunningRef` 布尔锁；`bootstrapping` 运行期间忽略重复重试点击，旧世代异步回调返回时若世代号不匹配直接丢弃；
   - 在 `startupGate.kind !== 'ready'` 期间，后台分级定时轮询（`5s / 30s`）与 `onClusterUpdated` 静默刷新监听全部处于挂起态，仅在进入 `ready` 后激活。

### 3.2 交互锁定、无障碍、原生窗口保留与零空闲 CPU 回退规范
遵循 **Modern Web Guidance**（`html` 第 6 节 Focus Boundaries、`progress` 指南）：
1. **底层工作台 `inert` 硬锁定与防空态闪烁**：
   - `const isStartupLocked = startupGate.kind !== 'ready';`
   - `showEmptyGuide` 判定条件收紧为：`startupGate.kind === 'ready' && bots.length === 0 && !hasConfiguredSshHost`，确保首轮拉取期间绝不闪现 `EmptyClusterGuide` 空引导页；
   - 主界面包裹于 `<div id="pots-app-shell" data-startup-locked={isStartupLocked ? 'true' : 'false'} inert={isStartupLocked || undefined} aria-hidden={isStartupLocked || undefined}>`；
   - `src/renderer/index.css` 定义锁定降噪样式：
     ```css
     #pots-app-shell[inert] {
       opacity: 0.42;
       filter: grayscale(0.35);
       pointer-events: none;
       user-select: none;
     }
     ```
2. **门禁遮罩层 `<StartupGateOverlay>` 与焦点管理**：
   - 当 `startupGate.kind === 'ready'` 时，组件直接 `return null`，遮罩节点与进度条动画从 DOM 彻底卸载，稳态运行期零额外 DOM 节点与零动画帧消耗；
   - 激活期遮罩层采用 `position: fixed; inset: 0; z-index: 60`，背景在亮色主题下为 `rgba(244, 246, 249, 0.72)`、暗色主题下为 `rgba(11, 15, 20, 0.76)` 并叠加 `backdrop-filter: blur(3px)`；
   - 中央卡片宽 `420px`（`max-width: calc(100vw - 32px)`），完全复用 `--bg-surface-elevated`、`--border-default`、`--text-primary`、`--text-secondary`、`--accent-primary`、`--shadow-lg` 亮/暗双主题语义变量，在 `1280×800` 与 `1440×900` 视口下居中无溢出，卡片右上角提供亮/暗主题切换按钮；
   - 进度指示器采用原生 `<progress className="pots-startup-progress" aria-labelledby={stageHeadingId} />`（不传 `value` 以保持语义化 indeterminate 状态，阶段文本置于 `role="status" aria-live="polite"` 容器中），CSS 使用 `container-type: inline-size` 与 `translate: -100% -> 100cqi` 合成器位移动画；在 `@media (prefers-reduced-motion: reduce)` 下将动画周期放缓至 `8s`，并受全局 `:root[data-window-activity="hidden"] *, :root[data-window-activity="unfocused"] * { animation-play-state: paused !important; }` 冻结约束；
   - 焦点自动归位：进入 `authenticating` 自动聚焦密码输入框；进入 `bootstrapping` 聚焦遮罩卡片容器（`tabIndex={-1}`）；进入 `error` 自动聚焦「重试连接」按钮。
3. **Electron 原生窗口能力保留**：
   - `BrowserWindow` 保持操作系统原生标题栏与系统级红黄绿/右上角窗口控制按钮（关闭、最小化、缩放），不开启拦截原生窗口按钮的无边框锁定；
   - `<StartupGateOverlay>` 顶部保留 `28px` 高的窗口安全区（样式设 `-webkit-app-region: drag`，其内任何交互按钮显式设 `-webkit-app-region: no-drag`），且键盘事件处理不调用全局 `preventDefault` 拦截 `Cmd+W`、`Cmd+M`、`Cmd+H`、`Cmd+Q` 或 `Alt+F4`。

### 3.3 受控测试延迟与失败注入参数（仅 `POTS_UI_TEST_MODE=1` 生效）
为支持自动化集成与 E2E 测试确定性验证锁定态、阻断穿透与错误重试，在 `PotsBackendService` 中定义两项仅当 `env.POTS_UI_TEST_MODE === '1'` 时读取的受控参数（非测试模式下恒忽略，零模拟假数据）：
1. `POTS_UI_TEST_STARTUP_DELAY_MS`：正整数毫秒值（有效范围 `1..30000`）。进程启动后的**第 1 次** `getClusterSnapshot()`（或在首轮失败注入结束后的第 1 次成功拉取）在返回真实采集结果前异步等待指定毫秒数。
2. `POTS_UI_TEST_FAIL_FIRST_SNAPSHOT`：非负整数 `N`（设为 `'1'` 即前 1 次失败）。进程内维护计数器 `remainingInjectedSnapshotFailures`，当计数 `> 0` 时递减 `1` 并抛出 `createIpcError('ERR_IPC_UNAVAILABLE', '受控测试注入：首轮集群快照拉取失败')`；当用户点击「重试连接」发起下一次请求且计数归 `0` 时，恢复正常采集并返回真实夹具数据。

---

## 4. 目标 B 深度设计：纯 Node 核心解耦、HTTP 服务端与鉴权只读架构

### 4.1 工程分层重构与构建打包隔离

#### 1. 目录与职责接缝
```text
src/
├── shared/
│   ├── ipcChannels.ts                      # 21 个 IPC 通道与 15 个结构化错误码
│   ├── modelPricing.ts                     # 零依赖模型定价核
│   ├── redact.ts                           # 密钥与路径双层脱敏工具
│   └── types/pots.ts                       # 冻结领域模型、StartupGateState、PotsHostAdapter
├── main/
│   ├── backendService.ts                   # [新增抽离] 100% 纯 Node 后端核心服务 PotsBackendService + 边界入参解析器 + 只读锁/测试钩子（零 electron 导入）
│   ├── ipcHandlers.ts                      # [瘦身] Electron ipcMain.handle 薄适配层，重导出 PotsBackendService 保持向后兼容
│   ├── index.ts                            # Electron BrowserWindow 生命周期与原生 CSP（connect-src 'none'）
│   ├── windowActivity.ts                   # 纯函数窗口三态推导
│   ├── runtimeConfig.ts                    # userData 配置持久化与环境变量解析
│   ├── safetyGuard.ts                      # 生产 ~/.pots 硬保护锁与路径越界校验
│   ├── pricing/modelPricingService.ts      # Models.dev 24h 异步缓存服务
│   ├── ops/hostOps.ts                      # 本地单 Bot 与 Gateway 重启执行器
│   └── collectors/
│       ├── localCollector.ts
│       ├── sqliteReader.ts
│       ├── sshRuntimeSandbox.ts            # [新增] 只读 .ssh 挂载运行时影子沙箱与跨平台配置净化器
│       ├── sshConfigParser.ts              # 接入 SshRuntimeSandbox 与 POTS_UI_SSH_DIR
│       ├── sshCollector.ts                 # 接入沙箱 -F 配置、StrictHostKeyChecking=accept-new 与错误脱敏导出
│       ├── sshRemoteWorker.ts
│       └── topologyBuilder.ts
├── server/                                 # [新增] 独立纯 Node HTTP 服务端
│   ├── index.ts                            # CLI 启动入口、环境变量解析、优雅停机（SIGINT/SIGTERM）
│   ├── httpServer.ts                       # createPotsHttpServer：23 条 API 路由 + SSE + 同源静态托管 + 统一脱敏响应
│   └── auth.ts                             # POTS_UI_AUTH_TOKEN timingSafeEqual 校验与内存 HttpOnly 会话管理
├── preload/
│   └── index.ts                            # Electron Preload 桥
└── renderer/
    ├── services/potsAdapter.ts             # IpcPotsHostAdapter + HttpPotsHostAdapter 自动运行时切换
    ├── components/common/StartupGateOverlay.tsx # [新增] 启动全局锁定、错误重试与令牌登录门禁组件
    └── ...
```

#### 2. TypeScript 编译隔离、构建脚本与 CSP 双端协同
1. **新增 `tsconfig.server.json`**（并在根 `tsconfig.json` `references` 中注册）：
   - `"rootDir": "src"`，`"outDir": "dist-server"`，`"module": "NodeNext"`，`"moduleResolution": "NodeNext"`，`"types": ["node"]`，`"strict": true`；
   - `"include"` 仅收录 `src/server/**/*.ts`、`src/shared/**/*.ts` 以及 `src/main/` 下除 `index.ts`、`ipcHandlers.ts` 外的纯 Node 模块；`"exclude"` 显式排除 `src/main/index.ts`、`src/main/ipcHandlers.ts`、`src/preload/**/*.ts`、`src/renderer/**/*`；
   - 由于 `outDir` 为 `dist-server` 且 `rootDir` 为 `src`，编译后 `dist-server/main/collectors/sshCollector.js` 可直接按原相对路径读取 `dist-server/{shared,main}/...` 下预编译的 `COMPILED_WORKER_FILES` 虚拟模块，生产运行环境零 `esbuild` 依赖。
2. **`package.json` 脚本扩展（零新增 `dependencies`）**：
   - `"typecheck"`: `"tsc -p tsconfig.main.json --noEmit && tsc -p tsconfig.server.json --noEmit && tsc -p tsconfig.renderer.json --noEmit"`
   - `"build:server"`: `"tsc -b --force tsconfig.server.json"`
   - `"build"`: `"npm run typecheck && npm run build:main && npm run build:server && npm run build:renderer"`
   - `"start:server"`: `"node dist-server/server/index.js"`
   - `.gitignore` 新增 `dist-server/`；`electron-builder.yml` 的 `files` 白名单保持 `dist/renderer/**/*`、`dist-electron/**/*`、`package.json` 不变，确保 `app.asar` 零包含 `dist-server/`、`Dockerfile`、`docker-compose.yml`、本地隐藏工作目录、`tests/`、`docs/`。
3. **生产构建 CSP 双端安全交集（`vite.config.ts` vs Electron vs HTTP Server）**：
   - `vite.config.ts` 注入 `dist/renderer/index.html` 的 `<meta http-equiv="Content-Security-Policy">` 更新为：
     `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'`；
   - **Web 服务端效果**：允许且仅允许浏览器向同源 `/api/*` 发起 `fetch` 与 `EventSource` 连接，阻断一切跨源外联，同时 HTTP 服务端响应头额外下发 `frame-ancestors 'none'`、`X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY`、`Referrer-Policy: no-referrer`；
   - **Electron 桌面端效果**：`src/main/index.ts` 的 `webRequest.onHeadersReceived` 保持下发 `connect-src 'none'; form-action 'none'`；按 W3C CSP 多策略交集规范，Electron 渲染进程最终生效策略仍为更严格的 `connect-src 'none'`。

### 4.2 HTTP 服务端协议、路由表与错误脱敏契约

#### 1. 监听端口与静态托管规则
- **默认端口**：`18148`（处于 `18140–18149` 规划端口段内，与 Vite 开发端口 `18140` 隔离）；解析优先级为 `POTS_UI_PORT` -> `PORT` -> `18148`（支持传入 `0` 由内核分配临时端口供集成测试并发运行）。
- **默认监听地址**：`POTS_UI_HOST` 未设置时默认绑定 `127.0.0.1`；Docker 容器镜像通过 `ENV POTS_UI_HOST=0.0.0.0` 监听容器网卡。
- **同源静态文件托管**：
  - 静态根目录默认指向编译产物 `dist/renderer`（支持 `POTS_UI_STATIC_DIR` 覆盖）；
  - 对非 `/api/` 前缀的 `GET` / `HEAD` 请求：使用 `path.resolve` 与 `assertSafeSubpath` 严格拦截 `..` 路径穿越与空字节；命中真实静态文件时按扩展名返回精确 `Content-Type`（带哈希的 `/assets/*` 设 `Cache-Control: public, max-age=31536000, immutable`，`index.html` 设 `Cache-Control: no-cache`）；未命中具体扩展名文件的客户端导航路径回退返回 `index.html`（SPA Fallback）；对未知 `/api/*` 路径一律返回 JSON `404`（`ERR_NOT_FOUND`），禁止回退为 HTML。

#### 2. 统一 JSON 信封与错误状态码映射
所有 JSON API 响应均附加 `Content-Type: application/json; charset=utf-8` 与 `Cache-Control: no-store`：
- **成功响应**：`{ "ok": true, "data": T }`（`void` 返回值对应 `"data": null`），出站前对动态采集载荷保持敏感字段 `[secret]` 掩码与主目录 `~` 折叠。
- **失败响应**：`{ "ok": false, "error": { "code": PotsIpcErrorCode, "message": string } }`，其中 `message` 固定为 `formatIpcErrorMessage(code, sanitizedDetail)`，`sanitizedDetail` 必须经 `formatRedactedErrorDetail` 剥离敏感令牌并将服务端物理主目录路径（`/Users/<name>`、`/home/<name>` 及当前 `homeDir`）折叠为 `~`。

| `PotsIpcErrorCode` | HTTP 状态码 | 说明 |
| :--- | :---: | :--- |
| `ERR_INVALID_INPUT` | `400` | 请求体 JSON 非法、字段类型不匹配或参数越界 |
| `ERR_UNAUTHORIZED` | `401` | 未登录、会话失效或访问令牌错误 |
| `ERR_READ_ONLY` | `403` | `POTS_UI_READ_ONLY=1` 只读锁定拦截 |
| `ERR_PROTECTED_PRODUCTION_HOME` | `403` | `POTS_UI_PROTECT_REAL_HOME=1` 生产 `~/.pots` 保护锁拦截 |
| `ERR_NOT_FOUND` / `ERR_POTS_HOME_MISSING` | `404` | Bot、Channel、Host、路由或目标 `$POTS_HOME` 不存在 |
| `ERR_SQLITE_BUSY` / `ERR_GATEWAY_NOT_RUNNING` | `409` | 数据库繁忙或目标运行态前置条件不满足 |
| `ERR_SSH_AUTH` / `ERR_SSH_REMOTE_NODE` / `ERR_SSH_EXEC` / `ERR_SQLITE_CORRUPT` | `502` | 上游远端主机采集或底层存储损坏 |
| `ERR_SSH_TIMEOUT` / `ERR_OPS_TIMEOUT` | `504` | 远端 SSH 采集或宿主重启等待超时 |
| `ERR_IPC_UNAVAILABLE`（及未分类内部错误） | `500` | 服务内部异常或测试故障注入 |

#### 3. 全量 HTTP 路由与 `PotsHostAdapter` 映射契约
所有路径参数（`:botId`、`:channelId`、`:hostId`、`:childId`）在客户端必须经 `encodeURIComponent` 编码（兼容含 `:` 的复合 ID 如 `ssh-prod:coordinator`、`slack:C0123`），服务端经 `decodeURIComponent` 解码（非法百分号编码返回 `400` `ERR_INVALID_INPUT`）。请求体大小上限为 `262_144` 字节（256 KB），超限立即断开并返回 `400` `ERR_INVALID_INPUT`。

| 序号 | HTTP 方法与路径 | 鉴权要求 | `POTS_UI_READ_ONLY=1` | 请求参数（Query / JSON Body） | 对应后端动作 / 返回 `data` 类型 |
| :---: | :--- | :---: | :---: | :--- | :--- |
| 1 | `GET /api/health` | 免鉴权 | 放行 | 无 | 顶层直接返回 `{ ok: true, status: 'healthy', authRequired: boolean, readOnly: boolean }`（零主机/路径信息） |
| 2 | `GET /api/auth/session` | 免鉴权 | 放行 | 无 | `ServerAuthSessionStatus`（恒返回 HTTP `200`） |
| 3 | `POST /api/auth/login` | 免鉴权 | 放行 | Body: `{ token: string }` | 校验成功写 `Set-Cookie` 并返回 `ServerAuthSessionStatus`；失败延迟 `250ms` 返回 `401` `ERR_UNAUTHORIZED` |
| 4 | `POST /api/auth/logout` | 免鉴权 | 放行 | 无 | 销毁服务端会话并下发过期 Cookie，返回 `ServerAuthSessionStatus` |
| 5 | `GET /api/events` | 受保护 | 放行 | 无（SSE `text/event-stream`） | 实时推送 `event: cluster-updated\ndata: ClusterUpdatedEvent\n\n` 与 `25s` 保活心跳 |
| 6 | `GET /api/runtime/config` | 受保护 | 放行 | 无 | `service.getRuntimeConfig()` -> `AppRuntimeConfig` |
| 7 | `PATCH /api/runtime/config` | 受保护 | 拦截 (`403`) | Body: `AppRuntimeConfigPatch` | `service.updateRuntimeConfig(patch)` -> `AppRuntimeConfig` |
| 8 | `GET /api/cluster/snapshot` | 受保护 | 放行 | 无 | `service.getClusterSnapshot()` -> `GlobalClusterSnapshot` |
| 9 | `GET /api/cluster/interbot-messages` | 受保护 | 放行 | 无 | `service.getAllInterBotMessages()` -> `readonly InterBotMessage[]` |
| 10 | `GET /api/cluster/global-tokens` | 受保护 | 放行 | 无 | `service.getGlobalTokensMetric()` -> `TokenUsageMetric` |
| 11 | `GET /api/channels/:channelId/overview` | 受保护 | 放行 | Path: `channelId` | `service.getChannelOverview(channelId)` -> `ChannelOverviewBundle` |
| 12 | `GET /api/bots/:botId/detail` | 受保护 | 放行 | Path: `botId` | `service.getBotDetail(botId)` -> `BotDetailBundle` |
| 13 | `GET /api/bots/:botId/conversation-page` | 受保护 | 放行 | Query: `conversationId?`, `pageIndex?`, `filterKind?`, `searchQuery?`, `limit?`, `cursor?` | `service.getConversationPageDetail(botId, query)` -> `ConversationPageDetail` |
| 14 | `GET /api/bots/:botId/trace-page` | 受保护 | 放行 | Query: `page?`, `pageSize?`, `reason?`, `status?`, `searchQuery?`, `focusTraceId?` | `service.getBotTracePage(botId, query)` -> `TracePageResult` |
| 15 | `GET /api/bots/:botId/subagent-tree` | 受保护 | 放行 | Query: `scope?`, `searchQuery?` | `service.getSubagentTree(botId, filter)` -> `readonly SubagentTaskNode[]` |
| 16 | `GET /api/bots/:botId/subagents/:childId` | 受保护 | 放行 | Path: `botId`, `childId` | `service.getSubagentSessionDetail(botId, childId)` -> `SubagentSessionDetail` |
| 17 | `POST /api/hosts/scan-local` | 受保护 | 放行（纯只读重扫） | Body: `{ hostId?: string }` | `service.scanLocalPots(hostId)` -> `{ host: Host; scannedBots: number }` |
| 18 | `GET /api/ssh/candidates` | 受保护 | 放行 | 无 | `service.getSshCandidates()` -> `readonly SshCandidateHost[]` |
| 19 | `POST /api/ssh/test-connection` | 受保护 | 拦截 (`403`) | Body: `SshConnectionInput` | `service.testSshConnection(input)` -> `SshTestResult` |
| 20 | `POST /api/ssh/hosts` | 受保护 | 拦截 (`403`) | Body: `SshConnectionInput` | `service.addSshHost(input)` -> `{ host; addedBots; addedEdges }` |
| 21 | `DELETE /api/ssh/hosts/:hostId` | 受保护 | 拦截 (`403`) | Path: `hostId` | `service.removeSshHost(hostId)` -> `null` |
| 22 | `POST /api/ops/bots/:botId/restart` | 受保护 | 拦截 (`403`) | Path: `botId` | `service.restartBot(botId)` -> `Bot` |
| 23 | `POST /api/ops/hosts/:hostId/restart-gateway` | 受保护 | 拦截 (`403`) | Path: `hostId` | `service.restartHostGateway(hostId)` -> `{ host; updatedBots }` |

### 4.3 可选令牌鉴权（`POTS_UI_AUTH_TOKEN`）与只读保护（`POTS_UI_READ_ONLY=1`）

#### 1. 鉴权模块规范（`src/server/auth.ts`）
1. **开关策略**：
   - `POTS_UI_AUTH_TOKEN` 未设置或去除首尾空白后长度为 `0`：免鉴权模式（`authRequired = false`），全部受保护路由直接放行；
   - `POTS_UI_AUTH_TOKEN` 非空：强制鉴权模式（`authRequired = true`）。
2. **定长摘要常量时间比对**：
   - 初始化时计算 `expectedDigest = crypto.createHash('sha256').update(configuredToken, 'utf8').digest()`（32 字节）；
   - 校验输入 `candidate` 时计算 `candidateDigest = crypto.createHash('sha256').update(candidate, 'utf8').digest()`，执行 `crypto.timingSafeEqual(candidateDigest, expectedDigest)`，消除长度差异分支与时序泄漏。
3. **双通道凭据与会话生命周期**：
   - **Cookie 会话通道**：`POST /api/auth/login` 验证通过后，生成 `crypto.randomBytes(32).toString('hex')` 随机 `sessionId` 存入服务端内存会话表（默认有效期 `12h`，最大并发会话数 `256`，超限淘汰最早过期项），下发响应头：
     `Set-Cookie: pots_ui_session=<sessionId>; Path=/; HttpOnly; SameSite=Strict; Max-Age=43200`（当 `req.socket.encrypted` 或 `req.headers['x-forwarded-proto'] === 'https'` 时追加 `; Secure`）；
   - **Bearer 令牌通道**：请求头携带 `Authorization: Bearer <token>` 时，直接执行 `verifyToken(token)` 常量时间校验，无需先行换取 Cookie，便于自动化脚本与集成测试调用；
   - **CSRF 防护**：全部写/运维请求（`POST` / `PATCH` / `DELETE`）在启用 Cookie 鉴权时，除 `SameSite=Strict` 外额外校验 `Content-Type` 必须包含 `application/json`（浏览器跨站简单表单无法伪造自定义 `application/json` Content-Type 且不触发 CORS 预检，服务端不返回任何宽松 `Access-Control-Allow-Origin` 头）。
4. **前端令牌登录界面与登出流程**：
   - `StartupGateOverlay` 在 `startupGate.kind === 'authenticating'` 时渲染访问令牌登录卡片：包含标题 `输入访问令牌解锁控制台`、说明 `当前服务端已启用 POTS_UI_AUTH_TOKEN 访问保护`、`<form>` 包裹的 `<input type="password" autocomplete="current-password" required />`、错误提示行与「验证并进入」提交按钮；
   - 登录成功后立即转入 `bootstrapping` 拉取首轮集群数据；
   - 当 `runtimeConfig?.authRequired === true` 时，`TopBar` 右侧渲染「退出」按钮；点击后调用 `POST /api/auth/logout`、关闭 SSE `EventSource`、清空前端已缓存的 `hosts`/`bots`/`channels`/`edges`/`botDetail`/`channelOverview`/`sshCandidates`/`globalTokenUsage`，并将 `startupGate` 重置为 `{ kind: 'authenticating', submitting: false }`；当运行中任意 API 返回 `401`（`ERR_UNAUTHORIZED`）时执行相同清理并回到 `authenticating` 态。

#### 2. 只读锁定规范（`POTS_UI_READ_ONLY=1`）
1. **后端双重防线**：当 `env.POTS_UI_READ_ONLY === '1'` 时，`PotsBackendService` 的 `updateRuntimeConfig`、`testSshConnection`、`addSshHost`、`removeSshHost`、`restartBot`、`restartHostGateway` 入口处统一调用 `assertWritableMode(this.env)`，直接抛出 `createIpcError('ERR_READ_ONLY', '当前控制台处于只读锁定模式（POTS_UI_READ_ONLY=1），已禁止配置修改与宿主重启操作')`；`getRuntimeConfig()` 返回 `readOnly: true`。
2. **前端同步禁用反馈**：当 `runtimeConfig?.readOnly === true` 时：
   - `TopBar` 品牌副标题胶囊显示琥珀色/强调框 `只读锁定` 标识；
   - `BotCardNode` 与 `BotDetailWorkspace` 的「重启 Bot」按钮、`HostGroupNode` 的「重启 Gateway」按钮设为 `disabled` 并附 `title="当前实例处于只读锁定模式（POTS_UI_READ_ONLY=1）"`；
   - `HostManagerModal` 顶部展示只读锁定提示条，保留「重新扫描」只读按钮可用，禁用本地路径增删、SSH 连接测试、添加 SSH 主机、移除主机与重启 Gateway 控件。

### 4.4 浏览器端 `HttpPotsHostAdapter` 与窗口三态轮询联动（`src/renderer/services/potsAdapter.ts`）
1. **运行时自动检测**：
   - 若 `typeof window !== 'undefined' && window.potsApi !== undefined`，导出 `IpcPotsHostAdapter` 实例（Electron 桌面端零行为变更）；
   - 否则导出 `HttpPotsHostAdapter` 实例（同时导出鉴权辅助接口 `getServerAuthSession()`、`loginServerSession(token)`、`logoutServerSession()`，在 Electron 模式下 `getServerAuthSession()` 直接返回 `{ authRequired: false, authenticated: true, readOnly: false }`）。
2. **SSE 按需连接与后台节能**：
   - `HttpPotsHostAdapter.onClusterUpdated(listener)` 在存在活跃订阅者且 `document.visibilityState !== 'hidden'` 时建立单实例 `new EventSource('/api/events')`，监听 `cluster-updated` 事件解析 `ClusterUpdatedEvent` 分发给订阅者；
   - 当浏览器标签页进入 `document.visibilityState === 'hidden'` 时主动 `close()` `EventSource` 释放长连接；切回可见时自动重建连接，并由 `App.tsx` 既有 `FOREGROUND_RESUME_MIN_GAP_MS (1500ms)` 逻辑触发一次即时静默刷新；
   - `HttpPotsHostAdapter.getWindowActivity()` 与 `onWindowActivityChanged()` 基于 `document.visibilityState` 与 `window` `focus`/`blur`/`pageshow`/`pagehide` 推导 `'active' | 'unfocused' | 'hidden'`，直接复用 `App.tsx` 既有单一驱动分级轮询（`active` 5s / `unfocused` 30s / `hidden` 停止）。

---

## 5. Docker 容器交付与宿主机 `.ssh:ro` 只读挂载适配契约

### 5.1 只读 `.ssh` 运行时影子沙箱（`src/main/collectors/sshRuntimeSandbox.ts`）

#### 1. 源目录解析与沙箱触发条件
1. **源目录解析优先级**：
   - 若设置 `POTS_UI_SSH_DIR`：取 `expandLocalHome(env.POTS_UI_SSH_DIR, homeDir)`；
   - 否则若设置 `POTS_UI_SSH_CONFIG_PATH`：取 `path.dirname(expandLocalHome(env.POTS_UI_SSH_CONFIG_PATH, homeDir))`；
   - 否则默认取 `path.join(homeDir, '.ssh')`。
2. **激活判定**：当满足以下任一条件时，通过 `SshRuntimeSandbox` 将源目录投影至临时运行时沙箱 `${os.tmpdir()}/pots-ui-ssh-runtime-${process.getuid?.() ?? 0}-${process.pid}`（否则直接使用原路径，保持桌面端常规 `~/.ssh` 零拷贝）：
   - 显式设置了 `POTS_UI_SSH_DIR`；
   - 源目录或 `config` 对当前进程不可写（如 Docker `:ro` 只读挂载触发 `EROFS`/`EACCES`）；
   - 源目录内 `config` 或私钥文件的 `st_uid` 与当前进程 `process.getuid?.()` 不一致，或文件权限包含组/其他用户读写位（`(st_mode & 0o077) !== 0`）；
   - 源 `config`（含递归 `Include`）文本中检测到 macOS 专属指令（`UseKeychain`）或跨系统宿主机主目录前缀（`/(?:Users|home)/[^/\s"']+/\.ssh`）。

#### 2. 沙箱同步、配置净化与安全不变量
1. **幂等 `mtime` 增量同步**：
   - 计算源目录参与文件（深度 `<= 3`，跳过 Unix Socket、FIFO、设备文件、`control-*`、`*.lock` 及 `> 1 MiB` 非密钥大文件）的 `(relPath, size, mtimeMs)` 摘要；摘要未变化且沙箱目录存在时直接复用；
   - 同步时沙箱根目录及子目录权限强制设为 `0o700`，复制生成的全部文件权限强制设为 `0o600`；密钥与证书文件仅调用 `fs.copyFileSync` 执行内核态文件拷贝，禁止将私钥内容读入 JS 字符串或缓存结构；
   - **宿主机 `known_hosts` 增量保留**：首次初始化沙箱时若源目录存在 `known_hosts`，将其复制为沙箱 `<sandboxDir>/known_hosts`（`0o600`）；后续源目录重建同步时，保留沙箱运行期由 `accept-new` 新追加的主机指纹行并与源 `known_hosts` 合并去重。
2. **OpenSSH 配置文件跨平台净化重写**：
   - 对沙箱内的 `config` 及所有 `Include` 子配置文件：
     - 首行前置 `IgnoreUnknown UseKeychain,AddKeysToAgent`；
     - 将宿主机绝对路径 `/(?:Users|home)/[^/\s"']+(/\.ssh(?:/[^\s"']*)?)` 与 `~/.ssh(/[^\s"']*)?` 重写为 `<sandboxDir>$1`；
     - 若检测到 `IdentityAgent` 指向的文件路径在当前容器文件系统中不存在（如 macOS `/private/tmp/com.apple.launchd.../Listeners`），注释或剔除该失效行，使其回退至容器 `SSH_AUTH_SOCK`（若挂载）或 `IdentityFile` 私钥认证。
3. **`ssh` 命令行参数适配（`buildSshArgs`）**：
   - 当存在有效沙箱（或显式 `POTS_UI_SSH_CONFIG_PATH`）时，向 `/usr/bin/ssh` 传入 `-F <effectiveConfigPath>`；
   - 传入 `-o UserKnownHostsFile=<sandboxKnownHostsPath>` 与 `-o StrictHostKeyChecking=${strictMode}`（其中 `strictMode` 读取 `POTS_UI_SSH_STRICT_HOST_KEY_CHECKING`，合法值 `'accept-new' | 'yes' | 'no'`，默认 `'accept-new'`）；
   - 保持 `-o BatchMode=yes -o ConnectTimeout=6 -o ServerAliveInterval=5 -o ServerAliveCountMax=2 -o ControlMaster=no -o ControlPath=none`；
   - 当 `input.authMethod === 'identity-file'` 且 `input.identityFile` 为 `~/.ssh/<rel>` 或宿主机 `/.ssh/<rel>` 时，自动映射至 `<sandboxDir>/<rel>` 的 `0600` 私钥副本。
4. **出站展示路径折叠还原与退出清理**：
   - `sshConfigParser.ts` 与错误脱敏器将任何 `<sandboxDir>/<rel>` 或 `<sourceSshDir>/<rel>` 路径统一折叠显示为 `~/.ssh/<rel>`，前端 UI 与 HTTP 响应零暴露容器临时沙箱路径或挂载点路径；
   - `PotsBackendService.dispose()` 及服务端 `SIGINT`/`SIGTERM`/`exit` 钩子调用 `sandbox.dispose()` 执行 `fs.rmSync(sandboxDir, { recursive: true, force: true })`。

### 5.2 多阶段 `Dockerfile`、`.dockerignore` 与 `docker-compose.yml` 规范

#### 1. 多阶段构建 `Dockerfile` 设计
- **Stage 1（`builder`，基于 `node:24-bookworm-slim`）**：
  - 设置 `ENV ELECTRON_SKIP_BINARY_DOWNLOAD=1 PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1`，跳过数百 MB 的桌面端与浏览器测试二进制下载；
  - 复制 `package.json`、`package-lock.json` 执行 `npm ci`；
  - 复制 `index.html`、`vite.config.ts`、`tsconfig*.json`、`src/`，依次执行 `npm run typecheck && npm run build:server && npm run build:renderer`。
- **Stage 2（`runtime`，基于 `node:24-bookworm-slim`）**：
  - 通过 `apt-get update && apt-get install -y --no-install-recommends openssh-client ca-certificates && rm -rf /var/lib/apt/lists/*` 安装标准 OpenSSH 客户端与根证书；
  - **零 `node_modules` 拷贝**：仅从 `builder` 阶段复制 `package.json`、`dist-server/` 与 `dist/renderer/` 至 `/app`；
  - 预创建 `/data/pots-ui`（权限 `0700`）与 `/mnt/host-ssh`、`/.pots` 挂载点；
  - 默认容器进程以已注册 `root` 用户运行（配合宿主机卷 `:ro` 内核级只读挂载，确保在 macOS OrbStack/Docker Desktop 及任意普通用户 UID 的 Linux 宿主机上均可只读遍历 `0700`/`0600` 的挂载 `.ssh` 文件并构建 `0600` 运行时沙箱，同时内核强制阻断对 `:ro` 源卷的任何写操作）；
  - 默认环境变量：
    ```dockerfile
    ENV NODE_ENV=production \
        POTS_UI_HOST=0.0.0.0 \
        POTS_UI_PORT=18148 \
        POTS_UI_USER_DATA_DIR=/data/pots-ui \
        POTS_UI_SSH_DIR=/mnt/host-ssh
    ```
  - 声明 `EXPOSE 18148` 与零外部命令依赖的原生 Node `HEALTHCHECK`：
    ```dockerfile
    HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
      CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.POTS_UI_PORT || '18148') + '/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]
    ```
  - 启动入口：`CMD ["node", "dist-server/server/index.js"]`。

#### 2. `.dockerignore` 必含排除清单
必须排除 `.git`、本地未追踪隐藏工作目录（如 `.vscode`、`.idea` 及本地自动化缓存目录）、`node_modules`、`dist`、`dist-electron`、`dist-server`、`release`、`tests`、`docs`、`*.log`、`.DS_Store`、`secrets`、`*.pem`、`id_*`，确保构建上下文精简且零敏感文件打入镜像层。

#### 3. `docker-compose.yml` 标准编排示例
提供开箱可用的服务编排：
- 端口映射：`${POTS_UI_PORT:-18148}:18148`；
- 卷挂载：
  - `${POTS_UI_HOST_SSH_DIR:-~/.ssh}:/mnt/host-ssh:ro`（默认只读挂载宿主机 `.ssh`）；
  - `pots-ui-data:/data/pots-ui`（命名持久化卷，保存已添加的远端主机记录、运行时设置与 `Models.dev` 定价缓存）；
  - 提供注释化可选挂载示例：`${POTS_HOME:-~/.pots}:/mnt/host-pots:ro`（配合 `POTS_UI_LOCAL_HOMES=/mnt/host-pots` 可选只读观测宿主机本地 `$POTS_HOME` 数据库快照）；
- 安全加固：`security_opt: ["no-new-privileges:true"]`，环境变量透传 `POTS_UI_AUTH_TOKEN`、`POTS_UI_READ_ONLY`。

### 5.3 服务端与容器环境变量总表

| 环境变量 | 默认值 | 适用范围 | 语义说明 |
| :--- | :--- | :---: | :--- |
| `POTS_UI_HOST` | 本地 `127.0.0.1` / 容器 `0.0.0.0` | Server | HTTP 服务端绑定监听地址 |
| `POTS_UI_PORT` / `PORT` | `18148` | Server | HTTP 服务端监听端口（`POTS_UI_PORT` 优先于 `PORT`） |
| `POTS_UI_AUTH_TOKEN` | 未设置（免鉴权） | Server | 设置非空字符串后强制开启 Web 登录门禁与全量 `/api/*` 令牌鉴权 |
| `POTS_UI_READ_ONLY` | `0` | Electron & Server | 设为 `1` 时拦截全部配置修改、SSH 主机增删与 Bot/Gateway 重启（返回 `403` `ERR_READ_ONLY`） |
| `POTS_UI_PROTECT_REAL_HOME` | `0` | Electron & Server | 设为 `1` 时硬拦截针对默认生产 `~/.pots` 的重启操作（返回 `403` `ERR_PROTECTED_PRODUCTION_HOME`） |
| `POTS_UI_USER_DATA_DIR` | Electron `app.getPath('userData')` / Server `~/.pots-ui-server` / 容器 `/data/pots-ui` | Electron & Server | 运行时配置、`ssh-hosts.json` 与 `models-dev-cache.json` 持久化目录 |
| `POTS_UI_SSH_DIR` | 未设置（回退 `~/.ssh`） | Electron & Server | 外部挂载的 `.ssh` 目录路径（容器默认 `/mnt/host-ssh`），自动启用 `SshRuntimeSandbox` |
| `POTS_UI_SSH_CONFIG_PATH` | `<sshDir>/config` | Electron & Server | 显式指定 SSH `config` 文件路径 |
| `POTS_UI_SSH_STRICT_HOST_KEY_CHECKING` | `accept-new` | Electron & Server | OpenSSH `StrictHostKeyChecking` 策略（`accept-new` / `yes` / `no`） |
| `POTS_UI_LOCAL_HOMES` | 未设置（回退 `$POTS_HOME` 或 `~/.pots`） | Electron & Server | 本地 `$POTS_HOME` 扫描路径列表（支持路径分隔符或 JSON 字符串数组） |
| `POTS_UI_DISABLE_REMOTE_PRICING` | `0` | Electron & Server | 设为 `1` 时禁用外网 `Models.dev` 同步，仅使用本地缓存与内置离线兜底单价表 |
| `POTS_UI_TEST_MODE` | `0` | 测试专用 | 设为 `1` 时启用测试保护锁与受控测试注入参数 |
| `POTS_UI_TEST_STARTUP_DELAY_MS` | `0` | 测试专用 | 仅在 `POTS_UI_TEST_MODE=1` 下对首次集群快照拉取注入受控毫秒延迟（`1..30000`） |
| `POTS_UI_TEST_FAIL_FIRST_SNAPSHOT` | `0` | 测试专用 | 仅在 `POTS_UI_TEST_MODE=1` 下使前 `N` 次集群快照请求抛出受控错误以验证重试闭环 |

---

## 6. 并行开发波次、文件隔离边界与自动化验收矩阵

### 6.1 阶段实施波次与 Worktree 物理文件归属表
遵循 `Foundational Thinking` 与 `Separate Before Serializing Shared State`，实施划分为三个串行波次，其中第二波次内的多条开发轨道拥有完全不相交的物理文件写集合（交集为空集 $\emptyset$）：

| 实施波次 | 任务轨道 | 独占可写文件集合 | 前置依赖与单轨验收门禁 |
| :---: | :--- | :--- | :--- |
| **Wave 1** | 共享契约与编译基线先行冻结 | `src/shared/ipcChannels.ts`<br/>`src/shared/types/pots.ts`<br/>`package.json`<br/>`tsconfig.json`<br/>`tsconfig.server.json`<br/>`vite.config.ts`<br/>`.gitignore` | 零新增运行时 npm 依赖；`tsc -p tsconfig.main.json --noEmit` 与 `tsc -p tsconfig.renderer.json --noEmit` 通过 |
| **Wave 2-A** | 后端核心解耦、HTTP 服务端、`.ssh:ro` 沙箱与 Docker 交付 | `src/main/backendService.ts`<br/>`src/main/ipcHandlers.ts`<br/>`src/main/collectors/sshRuntimeSandbox.ts`<br/>`src/main/collectors/sshConfigParser.ts`<br/>`src/main/collectors/sshCollector.ts`<br/>`src/server/auth.ts`<br/>`src/server/httpServer.ts`<br/>`src/server/index.ts`<br/>`Dockerfile`<br/>`.dockerignore`<br/>`docker-compose.yml` | 依赖 Wave 1；严禁修改 `src/renderer/**` 与 `README*.md`；`npm run build:main`、`npm run build:server`、既有 `npm run test:integration` 及 `docker build` 退出码为 `0` |
| **Wave 2-B** | 前端全局启动门禁、`HttpPotsHostAdapter`、令牌登录与只读 UI | `src/renderer/services/potsAdapter.ts`<br/>`src/renderer/components/common/StartupGateOverlay.tsx`<br/>`src/renderer/App.tsx`<br/>`src/renderer/index.css`<br/>`src/renderer/components/layout/TopBar.tsx`<br/>`src/renderer/components/topology/BotCardNode.tsx`<br/>`src/renderer/components/topology/HostGroupNode.tsx`<br/>`src/renderer/components/detail/BotDetailWorkspace.tsx`<br/>`src/renderer/components/modals/HostManagerModal.tsx` | 依赖 Wave 1；严禁修改 `src/main/**`、`src/server/**`、`Dockerfile`、`README*.md`；`tsc -p tsconfig.renderer.json --noEmit` 与 `npm run build:renderer` 退出码为 `0` |
| **Wave 2-C** | 公开中英文运维与容器部署指南同步 | `README.md`<br/>`README.zh-CN.md` | 依赖本 RFC 冻结契约；100% 遵循防泄漏脱敏规范，零真实主机名、零私有路径、零密钥 |
| **Wave 3** | 集成合入、全量集成测试与 Electron / Docker 双端 E2E 验证 | `tests/integration/http-server-and-ssh-sandbox.integration.test.ts`<br/>`tests/e2e/run06-startup-gate-and-web-server.e2e.spec.ts` | Wave 2-A/B/C 合入后执行：`npm run typecheck`、`npm run build`、`npm run test:integration`、`npm run test:e2e`、`npm run pack`、真实 `docker build` + 容器挂载 `.ssh:ro` 浏览器 E2E 全部退出码 `0` |

### 6.2 新增自动化集成测试与端到端测试覆盖要求
1. **HTTP 服务端与 `.ssh:ro` 沙箱集成测试（`tests/integration/http-server-and-ssh-sandbox.integration.test.ts`）**：
   - 在真实隔离 SQLite 夹具上启动 `createPotsHttpServer`（`port: 0`），逐一核对全部 23 条路由返回值与直接调用 `PotsBackendService` 的领域对象深度一致；
   - 验证免鉴权模式（未设 `POTS_UI_AUTH_TOKEN`）直通，以及开启 `POTS_UI_AUTH_TOKEN` 后未携带凭据请求全部受保护路由（含 `/api/events` SSE）均返回 `401` `ERR_UNAUTHORIZED`；验证错误令牌 `401`、正确令牌 `POST /api/auth/login` 下发 `HttpOnly; SameSite=Strict` Cookie、携带 Cookie 访问成功、`POST /api/auth/logout` 吊销后原 Cookie 立即失效返回 `401`，以及 `Authorization: Bearer` 直通；
   - 验证 `POTS_UI_READ_ONLY=1` 下只读查询与 `POST /api/hosts/scan-local` 正常返回 `200`，而 `PATCH /api/runtime/config`、`POST /api/ssh/test-connection`、`POST /api/ssh/hosts`、`DELETE /api/ssh/hosts/:id`、`POST /api/ops/bots/:id/restart`、`POST /api/ops/hosts/:id/restart-gateway` 全部返回 `403` `ERR_READ_ONLY`；验证 `POTS_UI_PROTECT_REAL_HOME=1` 返回 `403` `ERR_PROTECTED_PRODUCTION_HOME`；
   - 验证错误信封经 `formatRedactedErrorDetail` 脱敏，零暴露服务器物理用户主目录与高熵令牌；
   - 构造只读权限（`0500` 目录 / `0400` 或宽权限 `0644` 文件）且含 `UseKeychain yes`、`Include /Users/example/.ssh/conf.d/*.conf`、`IdentityFile /Users/example/.ssh/id_ed25519` 的夹具 `.ssh` 目录，验证 `SshRuntimeSandbox` 成功解析候选主机、折叠展示路径为 `~/.ssh/id_ed25519`、完成受控 SSH 采集，且源夹具 `.ssh` 目录内全部文件的 `mtime`、权限位与字节内容 100% 未被修改。
2. **启动锁定门禁、Electron 零回归与真实 Docker 容器浏览器 E2E 测试（`tests/e2e/run06-startup-gate-and-web-server.e2e.spec.ts`）**：
   - 注入 `POTS_UI_TEST_STARTUP_DELAY_MS=2500`，在 Electron 端与 Web 端同时断言：启动后 `200ms` 内 `<StartupGateOverlay>` 可见、`#pots-app-shell` 具备 `inert` 属性、不出现 `EmptyClusterGuide`、尝试点击与键盘聚焦顶栏按钮均不触发弹窗或视图切换；延迟结束后 `<StartupGateOverlay>` 从 DOM 彻底卸载（节点数为 `0`），真实拓扑画布正常可交互；
   - 注入 `POTS_UI_TEST_FAIL_FIRST_SNAPSHOT=1`，断言首轮失败后遮罩切换为错误卡片与「重试连接」按钮，点击重试后遮罩回到加载态并成功解锁进入正常拓扑视图；
   - 在本机 Docker 环境真实构建生产镜像并启动容器（只读挂载隔离测试 `.ssh:ro` 与夹具 `$POTS_HOME:ro`，分设开启 `POTS_UI_AUTH_TOKEN` 与 `POTS_UI_READ_ONLY=1` 场景），使用浏览器自动化完成令牌输入登录、多主机拓扑浏览、Bot 详情 5 个 Tab 切换、只读禁用态核验、亮/暗主题与 `1440×900` / `1280×800` 双分辨率 DOM 零重叠/零截断审计及退出登录闭环，全程零 `console.error` 与 `pageerror`。

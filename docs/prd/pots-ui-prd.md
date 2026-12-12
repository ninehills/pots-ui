# pots-ui 产品需求文档（第一阶段：多主机可观测性控制台与交互原型）

## 1. 文档目标与产品定位

### 1.1 背景与建设目标
`pi-durable-bot`（命令行标识为 `pots`）在单机或多台主机上以单 `Gateway` 守护进程托管多个持久化 AI Bot。每个 Bot 拥有独立的配置定义（`bot.json`）、人设与职责文件（`AGENTS.md`、`responsibilities.md`、`notes.md`、`memory/MEMORY.md`）、本地控制端点（`control.sock` 或 Windows 命名管道）以及集成网关日志、调度任务与 `pi-durable` 执行日志的单文件数据库（`bot.sqlite`）。

当研发或运维团队在本机与多台 SSH 远端主机部署十余个跨频道协作 Bot 时，单纯依赖终端命令（`pots status`、`pots trace`、`pots children`、只读 SQL 查询）难以直观掌握跨主机消息拓扑、实时上下文水位、Prompt Cache 命中效率与跨 Bot 任务链路。

`pots-ui` 定位为面向 `pi-durable-bot` 集群的跨主机桌面可观测性与受限宿主运维控制台（最终交付形态为 Electron 桌面应用）。第一阶段交付目标如下：
1. 基于本机已安装的 `pi-durable-bot` 真实源码与 `bot.sqlite` 数据库表结构，冻结领域数据模型、多主机信息架构与视觉交互规格。
2. 在 `<repo-root>/prototype/` 目录构建无后端、高保真、组件层可直接迁移至 Electron 渲染进程的交互原型（Vite + React + TypeScript），并通过双分辨率真实浏览器验收。

### 1.2 权限边界与受限宿主运维范围
`pi-durable-bot` 的设计原则赋予各 Bot 自主维护配置、记忆、技能与频道消息的能力。`pots-ui` 严格遵守只读观测主定位，仅提供 Bot 自身在停机、挂死或跨机接入阶段无法自举完成的宿主级进程与连接运维动作。

| 操作分类 | 具体功能项 | 准入状态 | 底层机制对应与边界依据 |
| :--- | :--- | :--- | :--- |
| 全局与单 Bot 观测 | 拓扑观测、实时 Session、会话历史、`gw_spans` 追踪、Tokens 统计、只读配置、消息流检索 | 允许 | 只读访问各 Bot `control.sock`（`GET /status`、`GET /context`、`GET /children`、`GET /wakes`、`GET /routines`）、只读打开 `bot.sqlite` 及只读读取 Markdown/JSON 配置文件 |
| 宿主进程运维 | 重启单个 Bot | 允许 | 宿主侧对目标 Bot 执行平滑停止与重新拉起（对应 `Bot.stop()` 与 Gateway 5 秒目录扫描周期 `Bot.start()` 恢复，未完成任务由 `pi-durable` 日志续跑） |
| 宿主进程运维 | 重启主机 Gateway | 允许 | 在本机或通过 SSH 在远端主机执行 `pots service restart`，重启该主机 `$POTS_HOME` 下的后台服务（`launchd`、`systemd` 或 `Task Scheduler`）并等待全部 Bot 恢复响应 |
| 主机接入管理 | 扫描本机 `pots` | 允许 | 扫描本机 `~/.pots`（或 `$POTS_HOME`）下的 `gateway.pid`、`bots/*/bot.json`、`bot.json.error` 与 `bot.sqlite` |
| 主机接入管理 | 添加、测试、重新扫描、移除 SSH 远端主机 | 允许 | 读取本机 `~/.ssh/config` Host 条目或手动配置 SSH 连接参数与远端 `POTS_HOME` 路径，通过 SSH 通道执行远端状态探测与只读数据同步 |
| Bot 生命周期变更 | 创建新 Bot、初始化或卸载 Bot | 排除 | 属于 `pots init` / `pots bot new` 范畴，控制台禁止生成或删除 Bot 目录 |
| 配置与记忆变更 | 在线编辑 `bot.json`、`AGENTS.md`、`responsibilities.md`、`notes.md`、`memory/` | 排除 | 配置与持久化记忆由各 Bot 运行时自维护或由管理员在本地编辑器修改，控制台不提供任何编辑框或保存按钮 |
| 业务消息交互 | 向 Bot 或外部频道发送聊天消息、表情回应、交互表单 | 排除 | 业务沟通统一在用户原有聊天软件（Slack、Discord、Feishu、Telegram、WeChat、Email）或终端 `pots chat` 中进行，控制台不设聊天输入框 |
| 内部调度干预 | 新建或取消 `pots wake` 定时器、增删 `pots routine` 例程、手动触发 `pots turn-page` | 排除 | 属于 Bot 自主日程与上下文生命周期管理范畴，控制台仅做只读展示 |
| 敏感凭据读取 | 查看或导出 `~/.pots/secrets/` 下的渠道令牌与 VNC 密码明文 | 排除 | 遵循 `KnownSecrets` 掩码规范，所有涉及密钥字段统一显示为 `[secret]` 或仅展示文件名引用 |

---

## 2. 外部成熟控制台 UI 调研与设计取舍

针对多主机节点拓扑、多渠道消息网关、多 Agent 协作追踪及 LLM Token 成本观测四类核心诉求，本阶段调研了 7 款业界成熟产品与开源引擎的界面架构，结合 `pi-durable-bot` 的运行时特征做出如下取舍。

| 参考产品 | 所属类别 | 复用设计模式 | 舍弃功能项 | 取舍依据 |
| :--- | :--- | :--- | :--- | :--- |
| Datadog Service Map | 分布式服务拓扑观测 | 节点健康状态色环、连线流量频次映射、点击单节点高亮一度上下游并淡化无关节点的聚焦隔离（Focus & Isolation）交互 | 基于海量微服务自动力导向聚类的无固定坐标漂移布局 | `pots` 集群规模通常为单机 1 至 15 个 Bot、跨 1 至 5 台主机；确定性分层容器布局比随机力导向图更稳定，可消除文字重叠与每次刷新位置跳变 |
| Kiali (Istio Mesh) | 多集群服务网格拓扑 | 命名空间/集群级外框容器（Host Group Box）、有向流量动画虚线、顶部维度过滤栏与「隐藏零流量闲置连线」开关 | 多版本灰度流量百分比分流配置、mTLS 证书徽章 | `pots` 以主机（`$POTS_HOME`）为物理隔离边界，复用外框容器可直观区分本机与 SSH 远端主机；网格流量切分与 Bot 场景无关 |
| Langfuse | LLM Trace 与成本分析 | 左树右时间轴的 Span 瀑布图（Waterfall）、Prompt Cache 命中率与成本节省指标卡、按模型与输入/缓存/输出分项的堆叠趋势图 | 在线 Prompt 版本库编辑、Playground 在线调试重放、人工打标评分流 | `pots` 在 `gw_spans` 与 `AssistantEntry.usage` 中原生记录 `cache_read`、`cache_write` 与 `cost.total`，直接契合 Langfuse 成本分析视图；在线改 Prompt 违反只读边界 |
| Arize Phoenix / LangSmith | OpenTelemetry Agent 追踪 | 基于 OpenTelemetry `trace_id` / `parent_id` / `links` 的跨异步任务链路串联（将 `wake`、主 Agent 执行、子 Agent 执行、渠道 `send` 归并至同一视图） | 向量检索（RAG Embedding）三维投影散点图、离线评测数据集管理 | `pi-durable-bot` 原生采用 Effect OTLP Tracer 写入 `gw_spans` 并通过 `links` 关联唤醒与子 Agent 运行；项目无向量库评测需求 |
| LangGraph Studio / AgentOps | 多 Agent 状态与委派检视 | 展开式工具调用卡片、思考摘要折叠块、子 Agent 树形活跃状态与最近一行终端输出展示 | 时间旅行状态篡改（手动改写检查点 JSON 并从中间步重跑） | `pi-durable` 的事务状态机由运行时严格保证幂等一致性，外部篡改 JSON 状态会破坏 `gw_outbox` 与 `pi_entries` 因果链 |
| OpenClaw / Dify | 多渠道 Bot 网关管理台 | 左侧外部渠道接入列（Slack/Discord/Telegram/Feishu/WeChat/Email 状态灯）到右侧执行体的路由流向表达、网关事件审计流表格 | 可视化拖拽节点编排工作流画布、渠道 Webhook 密钥在线表单填写 | `pots` 通过代码模式（`codemode`）与自主脚本工作，无需拖拽式业务流编排；渠道接入由 Bot 自身在终端/浏览器完成 |
| React Flow (`@xyflow/react`) | 前端节点拓扑渲染引擎 | 原生 `group` 父容器相对坐标体系、`React.memo` 自定义高密度卡片节点、`<EdgeLabelRenderer>` 线上指标胶囊、`fitView` 与 `<MiniMap>` | 自由拖拽连线端口新建边（Connect Handles） | 拓扑图反映真实消息日志与频道绑定关系，禁用手工连线可防止误操作并保持只读语义清晰 |

---

## 3. 视觉基调、设计规范与全局信息架构

### 3.1 架构布局方案对比与定案
在全局信息架构设计上，对比以下两种结构方案：
- **备选方案一（多一级页面平铺路由）**：左侧设独立一级菜单（拓扑大盘、Bot 列表、会话日志、Token 报表、频道消息、主机设置），点击菜单整页切换。该方案在排查某一个异常 Bot 时，需要用户在多个一级路由之间反复跳转并重复选择目标 Bot，割裂了「拓扑关系 -> 单 Bot 实时状态 -> 关联 Trace -> 配置核对」的连续排障路径。
- **选定方案二（以 Bot 为视角中心的「全局拓扑工作台 + 右侧可伸缩深度详情工作区」）**：首屏主画布恒定承载多主机 Bot 与 Channel 交互拓扑图；左侧提供可折叠的紧凑型「主机与 Bot 目录树」与画布双向联动；点击任一 Bot 节点即在右侧展开高密度详情工作区（支持「分栏对照模式」与「全宽沉浸模式」一键切换）；顶栏提供全局健康摘要、「全局拓扑 / 全局 Tokens 看板」模式切换、「主机管理」抽屉入口与亮/暗主题切换。该方案确保每个状态拥有唯一数据源，所有下钻路径围绕选定 Bot 收敛，且在 `1280x800` 与 `1440x900` 分辨率下均具备确定性的空间分配。

```mermaid
flowchart TD
    TopBar["顶栏 (52px): 应用标识 | 集群健康摘要胶囊 | 视图切换 (拓扑工作台 / 全局 Tokens 看板) | 主机管理按钮 | 亮/暗主题切换"]
    TopBar --> MainArea["主工作区 (calc(100vh - 52px))"]
    MainArea --> LeftNav["左侧 Bot 目录树 (240px, 支持折叠至 48px)<br/>按主机分组快速检索与状态筛选"]
    MainArea --> CenterCanvas["中央多主机拓扑画布 (React Flow)<br/>顶部筛选工具条 + 左列 Channel 节点 + 右区 Host 容器与 Bot 卡片 + 右下缩放/复位控件"]
    MainArea --> RightWorkspace["右侧 Bot 详情工作区 (分栏 560-640px / 全宽展开)<br/>头部: Bot 标识、状态、模型、重启 Bot 按钮、分栏/全宽切换"]
    RightWorkspace --> Tab1["Tab 1: 实时 Session"]
    RightWorkspace --> Tab2["Tab 2: 会话历史与追踪"]
    RightWorkspace --> Tab3["Tab 3: Tokens 统计"]
    RightWorkspace --> Tab4["Tab 4: 只读配置"]
    RightWorkspace --> Tab5["Tab 5: 消息与事件流"]
```

### 3.2 语言与排版规范
1. **界面语言**：主界面文案、表头、状态说明、筛选标签与交互提示统一采用简体中文；`pi-durable-bot` 原生技术概念与字段名保留通用英文术语，包括 `bot.json`、`judge`、`thinking`、`tokens`、`Prompt Cache`、`wakeFrom`、`SSH`、`Gateway`、`Session`、`Turn Page`、`Trace`、`Span`、`SQLite`、`Unix Socket`、`VNC`、`MCP`。
2. **字体栈**：
   - 界面主字体（`--font-sans`）：`-apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Inter", sans-serif`。
   - 等宽技术字体（`--font-mono`，用于 Bot ID、模型名、Tokens 数值、时间戳、Trace ID、SQL/JSON/路径与终端输出）：`"JetBrains Mono", "SF Mono", "Menlo", "Consolas", monospace`，数字统一开启 `font-variant-numeric: tabular-nums` 保证表格列对齐。

### 3.3 亮/暗双主题设计 Token 规范
默认启用**亮色主题**（`data-theme="light"`），支持顶栏一键切换至**暗色主题**（`data-theme="dark"`），当前主题偏好持久化于 `localStorage`（键名 `pots-ui-theme`）。所有组件严禁硬编码颜色值，必须引用以下语义化 CSS 变量，正文文字与背景对比度均不低于 `4.5:1`。

| Token 类别 | CSS 变量名 | 亮色主题值（默认） | 暗色主题值 | 适用元素说明 |
| :--- | :--- | :--- | :--- | :--- |
| 画布与底色 | `--bg-app` | `#F4F6F9` | `#0B0F14` | 应用最底层背景与拓扑画布底色 |
| 画布网格点 | `--bg-canvas-grid` | `#CBD5E1` | `#1E293B` | React Flow 背景点阵颜色 |
| 主表面色 | `--bg-surface` | `#FFFFFF` | `#131922` | 顶栏、侧栏、Bot 节点卡片、详情主面板背景 |
| 次级表面色 | `--bg-surface-subtle` | `#F8FAFC` | `#18202C` | 主机分组容器填充、表格表头、代码块底色 |
| 浮层表面色 | `--bg-surface-elevated` | `#FFFFFF` | `#1C2635` | 模态弹窗、下拉菜单、Tooltip 浮层背景 |
| 弱边框色 | `--border-subtle` | `#E2E8F0` | `#232E3F` | 表格行分割线、内嵌区块分隔 |
| 标准边框色 | `--border-default` | `#CBD5E1` | `#2E3C51` | 卡片描边、输入框边框、主机容器虚线/实线框 |
| 强调边框色 | `--border-strong` | `#94A3B8` | `#475569` | 悬停态边框、激活分栏边界 |
| 主文字色 | `--text-primary` | `#0F172A` | `#F1F5F9` | 标题、Bot 名称、关键指标数值 |
| 次级文字色 | `--text-secondary` | `#475569` | `#94A3B8` | 字段标签、模型名、说明文案 |
| 辅助弱文字 | `--text-muted` | `#64748B` | `#64748B` | 时间戳、占位提示、禁用态文字 |
| 品牌主交互色 | `--accent-primary` | `#2563EB` | `#3B82F6` | 选中节点描边、激活 Tab 指示条、主操作按钮 |
| 品牌浅底色 | `--accent-subtle` | `#EFF6FF` | `#172554` | 选中行底色、当前筛选胶囊填充 |
| 状态色：运行中 | `--status-working` / `--status-working-bg` | `#059669` / `#ECFDF5` | `#10B981` / `#064E3B` | `working` 状态圆点、徽章文字与胶囊背景 |
| 状态色：等待中 | `--status-waiting` / `--status-waiting-bg` | `#D97706` / `#FFFBEB` | `#F59E0B` / `#451A03` | `waiting`（定时器挂起/模型退避重试）状态表达 |
| 状态色：休眠 | `--status-idle` / `--status-idle-bg` | `#475569` / `#F1F5F9` | `#94A3B8` / `#1E293B` | `idle` 在线静默待命状态表达 |
| 状态色：异常 | `--status-error` / `--status-error-bg` | `#DC2626` / `#FEF2F2` | `#EF4444` / `#450A0A` | `error`（配置报错/模型阻断/例程失败）状态表达 |
| 状态色：离线 | `--status-offline` / `--status-offline-bg` | `#94A3B8` / `#F8FAFC` | `#64748B` / `#0F172A` | `offline`（`control.sock` 未响应/SSH 断连）状态表达 |
| 状态色：重启中 | `--status-restarting` / `--status-restarting-bg` | `#0284C7` / `#F0F9FF` | `#38BDF8` / `#0C4A6E` | `restarting` 宿主运维过渡态 |
| 连线色：外部频道 | `--edge-channel` | `#64748B` | `#64748B` | 外部 Channel 到 Bot 的常规消息连线（高亮时转为 `#2563EB` / `#60A5FA`） |
| 连线色：跨 Bot 协作 | `--edge-interbot` | `#7C3AED` | `#A78BFA` | Bot 与 Bot 之间的协作提及与唤醒有向虚线 |
| 连线色：异常告警 | `--edge-error` | `#DC2626` | `#F87171` | 存在投递失败、限流阻断或离线断连的告警连线 |

### 3.4 双分辨率响应式适配规则
为保证宽屏桌面（`1440×900`）与常规笔记本（`1280×800`）下均不出现拓扑重叠、面板挤压或文字意外截断，执行以下响应式布局约束：

| 视口档位 | 左侧目录树策略 | 中央拓扑画布区域 | 右侧详情工作区策略 | 卡片与文本防截断规则 |
| :--- | :--- | :--- | :--- | :--- |
| 宽屏档（`>= 1400px`，基准 `1440×900`） | 默认展开（宽 `240px`），支持手动折叠至 `48px` 图标轨 | 未选详情时宽 `1200px`；打开详情分栏时宽 `600px`（左侧目录树自动收窄至 `200px`） | 分栏模式默认宽 `640px`（内部网格按分栏容器宽度排版，禁止误用视口 `lg:` 断点强塞四列卡片）；支持一键切换全宽模式（宽 `1200px`） | 左侧 Channel 平台分组容器宽 `236px`，内部具名端点卡片 `220px × 40px`；右侧 Bot 卡片固定 `244px × 104px`，主机容器内 3 列网格排布（水平间距 `48px`，垂直间距 `24px`，主机行间距 `24px`，主机列间距 `72px`） |
| 常规笔记本档（`1200px - 1399px`，基准 `1280×800`） | 未打开右侧详情时默认展开（宽 `220px`）；**一旦打开右侧详情分栏，左侧目录树自动折叠为 `48px` 紧凑导航轨** | 未选详情时宽 `1060px`；打开详情分栏时保留 `672px` 可交互拓扑视区，并自动触发局部居中聚焦选中节点 | 分栏模式固定宽 `560px`；Tab 栏紧凑间距 `12px`，支持一键全宽展开（宽 `1232px`）查看长 Trace 瀑布图与宽表格 | 所有单行长标识（邮箱端点、模型路径、频道地址、Trace ID）必须设置 `overflow: hidden; text-overflow: ellipsis; white-space: nowrap` 并绑定原生 `title` 或悬浮 Tooltip 显示完整字符串 |

---

## 4. `pi-durable-bot` 真实数据模型映射与原型 Mock 规范

### 4.1 真实目录、控制端点与 SQLite 表结构核验清单
经核验 `/opt/homebrew/lib/node_modules/pi-durable-bot` 源码与本机 `bot.sqlite` Schema，单台主机 `$POTS_HOME`（默认 `~/.pots`）包含三层真实数据源：

1. **宿主与文件系统层**：
   - `~/.pots/settings.json`：主机级扩展与页面服务端口定义（如 `extensions`、`pagePort`）。
   - `~/.pots/gateway.pid`：当前运行中的单 Gateway 守护进程 PID。
   - `~/.pots/logs/gateway.log`：macOS / Windows 下 Gateway 标准输出 JSON 行日志（记录 `judge` 相关性打分 `related` / `respond`、`agent idle` 等结构化事件；Linux 读取 `journalctl`）。
   - `~/.pots/memory/MEMORY.md`：同机所有 Bot 共享的全局记忆索引。
   - `~/.pots/bots/<bot-id>/`：单 Bot 目录，含 `bot.json`（各 `channels` 条目通过 `secrets` 字段指向 `.env` 凭据文件名）、`bot.json.error`（配置校验或启动失败时由 Gateway 原子写入）、`AGENTS.md`、`responsibilities.md`、`notes.md`、`memory/MEMORY.md`、`control.sock`（Unix 域控制套接字，超过 100 字节路径时回退至 `/tmp/pots-<sha256前16位>.sock`）及 `bot.sqlite`。
2. **运行时 `ControlServer` 只读接口层（HTTP over Unix Socket）**：
   - `GET /status`：返回 `{ id, version, name, model, judge, busy, waiting?, holds?, children, lastError?, channels: [{ id, me }] }`。
   - `GET /context`：返回 `{ used, window, compactAt, cache: { requests, input, cacheRead, cost, missed, missedCost } }`。
   - `GET /children`、`GET /wakes`、`GET /routines`、`GET /page/server`：返回实时内存态子 Agent 活动（含正在运行工具的 `lastLine` 输出）、待触发定时器与例程状态。
3. **`bot.sqlite` 持久化数据库层（共 32 张业务表，按前缀分为 3 个子域）**：

| 子域 | 真实表名 | 主键与核心字段 | 关键状态枚举（源自源码校验） | `pots-ui` 消费视图 |
| :--- | :--- | :--- | :--- | :--- |
| 网关通信层 (`gw_*`) | `gw_events` | `id`, `channel`, `inbox_event`, `kind`, `at`, `place`, `thread`, `message`, `person`, `from_me`, `mentions_me`, `text`, `raw`, `wake` | `kind`: `message \| edit \| delete \| reaction_added \| reaction_removed \| join \| leave \| update \| system \| command \| interaction \| form \| form_opened`<br/>`wake`: `self \| log \| unlisted \| mention \| dm \| relevant \| judge_no \| heard \| interaction \| steer \| NULL` | 拓扑连线频次、外部频道原始事件流、跨 Bot 交互溯源 |
| 网关通信层 (`gw_*`) | `gw_messages` | `address`, `channel`, `place`, `thread`, `person`, `from_me`, `mentions_me`, `text`, `mentions`, `files`, `at`, `edited_at`, `deleted_at`, `send_id`, `reply_to`, `also_in_place` | `from_me`: `0 \| 1`；`mentions` 与 `files` 为 JSON 数组文本 | 频道消息明细、Bot 间协作消息时间线 |
| 网关通信层 (`gw_*`) | `gw_places` / `gw_threads` / `gw_people` | `gw_places(address, channel, name, kind, updated_at, description)`<br/>`gw_threads(address, channel, name, updated_at)`<br/>`gw_people(address, channel, name, real_name, updated_at, bot)` | `gw_places.kind`: `channel \| dm \| group`<br/>`gw_people.bot`: `1` (Bot/App) \| `0` (人类) \| `NULL` | 频道会话树、跨 Bot 身份识别（`bot = 1`） |
| 网关通信层 (`gw_*`) | `gw_outbox` / `gw_inbox` / `gw_pending_wakes` | `gw_outbox(send_id, to_address, text, state, message, created_at, sent_at)`<br/>`gw_pending_wakes(id, wake, decided_at)` | `gw_outbox.state`: `sending \| sent`（含 `stuck:*`、`ended:*`、`unchecked:*` 系统代发提示） | 实时待投递唤醒队列、消息投递状态审计 |
| 网关通信层 (`gw_*`) | `gw_spans` | `span_id`, `trace_id`, `parent_id`, `name`, `start_at`, `end_at`, `status`, `error`, `attributes`, `links` | 保留期 7 天；`status`: `ok \| error \| interrupted`；关键 `name`: `wake`, `wake.judge`, `wake.deliver`, `pi.durable.submit`, `pi.durable.phase`, `pi.ai.request`, `agy.tool`, `send`, `channel.send`, `inbox.receive`, `inbox.apply`, `react`, `call`, `files.save`, `channel.connect`, `channel.backfill`（跨异步链路通过 `links` 中的 `pots.link: "event" \| "run"` 关联） | 7 日执行追踪瀑布图、Tokens 消耗与缓存统计 |
| 网关通信层 (`gw_*`) | `gw_state` / `gw_forms` / `gw_form_opens` | `gw_state(key, value)`（如 `last_alive` 每 60 秒心跳时间戳） | `last_alive` Unix ms | 网关存活心跳校验 |
| Bot 调度层 (`bot_*`) | `bot_wakes` / `bot_working` / `bot_state` | `bot_wakes(id, at, reason, place, text, submission, at_address, waited)`<br/>`bot_working(submission, place, at, wanted, since, event_at)` | `reason`: `mention \| dm \| relevant \| heard \| interaction \| steer \| timer \| routine \| child \| model` | 实时 Session 正在输入位置（Typing）、近期唤醒列表 |
| Bot 调度层 (`bot_*`) | `bot_timers` | `id`, `due_at`, `note`, `state`, `set_by`, `created_at`, `fired_at`, `source`, `request_id`, `run_id`, `child` | `state`: `pending \| fired \| cancelled \| replaced`<br/>`set_by`: `agent \| routine \| fallback` | 实时 Session 待触发定时器列表 |
| Bot 调度层 (`bot_*`) | `bot_routines` / `bot_routine_runs` | `bot_routines(name, every_ms, cron, note, run, child, timeout_ms, created_at, next_at, failing)`<br/>`bot_routine_runs(id, routine, started_at, ended_at, result, exit_code, output)` | `failing`: `0 \| 1`；近 7 日 `result`: `running \| exit \| timeout \| error \| stopped \| woke \| child` | 实时 Session 定时例程及最近执行结果、异常判定 |
| Bot 页面层 (`bot_*`) | `bot_pages` / `bot_page_links` / `bot_desktop_links` / `bot_secret_links` / `bot_login_links` / `bot_logins` | 记录一次性远程桌面页、密码输入页、模型登录页及展示网页状态 | `state`: `open \| active \| done \| expired \| revoked` | 实时 Session 等待人工介入状态提示 |
| 持久化运行时 (`pi_*`) | `pi_conversations` / `pi_entries` | `pi_conversations(id, owner_conversation_id, owner_task_id, record)`（`1` 为主会话）<br/>`pi_entries(id, conversation_id, head, commit_seq, record)` | `EntryRecord.kind`: `bot.wake \| pi.user \| pi.assistant \| pi.tool-result \| pi.tool_result \| pi.system \| pi.reset \| pi.compaction`；`pi.reset`（`head = self`）对应 `Turn Page` | 会话历史、Turn Page 分页归档、思考摘要与工具调用展开 |
| 持久化运行时 (`pi_*`) | `pi_submissions` / `pi_tasks` / `pi_documents` | `pi_submissions(id, conversation_id, request_id, status, record)`<br/>`pi_tasks(id, conversation_id, kind, status, abort_requested, background, record)`<br/>`pi_documents(kind='bot.children' \| 'pi.live' \| 'pi.inbox')` | `pi_submissions.status`: `queued \| placed \| done \| unanswered`<br/>`pi_tasks.kind`: `pi.generation \| pi.tool \| bot.child-anchor \| bot.child-reporter`<br/>`pi_tasks.status`: `pending \| running \| waiting \| sleeping \| completing \| terminal` | 实时活跃子 Agent 树、执行阶段与未应答故障诊断 |

### 4.2 Bot 五态运行状态推导规则
为消除零散布尔值分支，控制台将 `pi-durable-bot` 底层状态收敛为唯一的判别联合状态机（`BotRuntimeStatus`）：
1. **离线（`offline`）**：所属主机 SSH 连接断开、主机 `Gateway` 未运行，或该 Bot `control.sock` 无响应且不存在 `bot.json.error`。
2. **异常（`error`）**：存在 `bot.json.error` 配置/启动错误；或 `GET /status` 返回未消除的 `lastError`；或主模型在 `holds` 中因额度耗尽/登录失效（`cause: 'quota' | 'login'`）停止请求；或 `bot_routines` 中存在 `failing = 1` 的失败例程。
3. **运行中（`working`）**：`control.sock` 正常响应，主 Agent 正在执行（`busy === true` 且未处于模型失败退避等待），或 `children > 0`（存在正在运行的后台子 Agent）。
4. **等待中（`waiting`）**：主 Agent 处于模型退避重试等待（`status.waiting` 非空），或存在排队中的唤醒输入（`gw_pending_wakes` / `pi_submissions.status === 'queued'`），或存在 30 分钟内即将到期的挂起定时器（`bot_timers.state === 'pending'`）与待人工完成的远程桌面/登录链接。
5. **休眠（`idle`）**：`control.sock` 正常响应，`busy === false` 且 `children === 0`，无异常与近期挂起等待项，静默监听各频道事件与例程调度。
6. **重启中（`restarting`，仅运维过渡态）**：用户在界面触发「重启 Bot」或「重启主机 Gateway」后的异步执行期间展示，完成后收敛回上述 5 种稳态之一。

### 4.3 核心 TypeScript 领域类型建议
`ui-mba` 在 `prototype/src/types/pots.ts` 中直接采用以下强类型定义（开启 TypeScript `strict: true`，禁止使用 `any`）：

```typescript
export type HostConnectionMode = 'local' | 'ssh';
export type HostReachability = 'online' | 'degraded' | 'offline';
export type ServiceManagerKind = 'launchd' | 'systemd' | 'systemd --user' | 'Task Scheduler';

export type BotRuntimeStatus = 'working' | 'waiting' | 'idle' | 'error' | 'offline' | 'restarting';

export type ThinkingLevel = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export type ChannelPlatform =
	| 'slack'
	| 'discord'
	| 'telegram'
	| 'feishu'
	| 'wechat'
	| 'email'
	| 'teams'
	| 'whatsapp'
	| 'terminal';

export type WakeDecision =
	| 'self'
	| 'log'
	| 'unlisted'
	| 'mention'
	| 'dm'
	| 'relevant'
	| 'judge_no'
	| 'heard'
	| 'interaction'
	| 'steer'
	| null;

export interface Host {
	readonly id: string;
	readonly alias: string;
	readonly hostname: string;
	readonly osDescription: string;
	readonly connectionMode: HostConnectionMode;
	readonly sshConfig?: {
		readonly host: string;
		readonly port: number;
		readonly user: string;
		readonly authMethod: 'ssh-agent' | 'identity-file';
		readonly identityFile?: string;
		readonly fromSshConfig: boolean;
		readonly latencyMs?: number;
	};
	readonly potsHome: string;
	readonly reachability: HostReachability;
	readonly gateway: {
		readonly running: boolean;
		readonly pid?: number;
		readonly version: string;
		readonly serviceInstalled: boolean;
		readonly serviceKind: ServiceManagerKind;
		readonly pageServerPort?: number;
		readonly lastScanAt: number;
		readonly lastAliveAt?: number;
	};
}

export interface BotChannelBinding {
	readonly id: string;
	readonly type: ChannelPlatform;
	readonly selfAddress?: string;
	readonly connected: boolean;
	readonly secretsMasked?: string;
	readonly endpointIds?: readonly string[];
	readonly wakeFrom?: readonly string[];
	readonly statusNote?: string;
}

export interface Bot {
	readonly id: string;
	readonly hostId: string;
	readonly name: string;
	readonly status: BotRuntimeStatus;
	readonly statusReason?: string;
	readonly model: string;
	readonly thinking: ThinkingLevel;
	readonly judge: 'off' | 'main' | string;
	readonly context: {
		readonly usedTokens: number;
		readonly windowTokens: number;
		readonly compactAtTokens: number;
		readonly pageIndex: number;
		readonly lastTurnPageAt?: number;
	};
	readonly activeChildrenCount: number;
	readonly pendingTimersCount: number;
	readonly tokenSummary24h: {
		readonly totalInputTokens: number;
		readonly cacheReadTokens: number;
		readonly cacheWriteTokens: number;
		readonly outputTokens: number;
		readonly costUsd: number;
		readonly requestsCount: number;
	};
	readonly channels: readonly BotChannelBinding[];
	readonly hasDefinitionError: boolean;
}

export type ChannelEndpointKind = 'channel' | 'group' | 'dm' | 'mailbox';

export interface Channel {
	readonly id: string;
	readonly platform: ChannelPlatform;
	readonly displayName: string;
	readonly workspaceOrServerName: string;
	readonly endpointKind: ChannelEndpointKind;
	readonly placeAddress: string;
	readonly connectedBotIds: readonly string[];
	readonly healthy: boolean;
	readonly messagesPerHour: number;
	readonly wakesPerHour: number;
	readonly statusDetail?: string;
}

export interface ChannelPlatformGroup {
	readonly id: string;
	readonly platform: ChannelPlatform;
	readonly label: string;
	readonly subtitle: string;
	readonly endpointIds: readonly string[];
	readonly connectedBotCount: number;
	readonly totalMessagesPerHour: number;
	readonly healthy: boolean;
}

export type TopologyEdgeKind = 'channel-to-bot' | 'bot-to-bot';

export interface TopologyEdge {
	readonly id: string;
	readonly kind: TopologyEdgeKind;
	readonly sourceId: string;
	readonly targetId: string;
	readonly channelPlatform?: ChannelPlatform;
	readonly placeName?: string;
	readonly interactionMode: 'external-message' | 'shared-channel-mention' | 'pots-wake' | 'pots-chat-relay';
	readonly messages24h: number;
	readonly wakes24h: number;
	readonly lastActiveAt: number;
	readonly activeNow: boolean;
	readonly hasError?: boolean;
}

export interface ActiveChildTask {
	readonly id: string;
	readonly conversationId: string;
	readonly parentChildId?: string;
	readonly title: string;
	readonly model: string;
	readonly thinking: ThinkingLevel;
	readonly status: 'running' | 'waiting' | 'sleeping' | 'ended' | 'failed' | 'stopped';
	readonly startedAt: number;
	readonly place?: string;
	readonly routine?: string;
	readonly currentTool?: {
		readonly toolName: string;
		readonly commandPreview: string;
		readonly runningSince: number;
		readonly lastOutputLine?: string;
		readonly lastOutputAt?: number;
	};
	readonly waitingMessagesCount: number;
	readonly failureReason?: string;
}

export interface BotTimerRecord {
	readonly id: number;
	readonly dueAt: number;
	readonly note: string;
	readonly state: 'pending' | 'fired' | 'cancelled' | 'replaced';
	readonly setBy: 'agent' | 'routine';
	readonly source?: string;
	readonly requestId?: string;
	readonly childId?: string;
	readonly createdAt: number;
	readonly firedAt?: number;
}

export interface BotRoutineRunRecord {
	readonly id: number;
	readonly routine: string;
	readonly startedAt: number;
	readonly endedAt?: number;
	readonly result: 'running' | 'exit' | 'timeout' | 'error' | 'stopped' | 'woke' | 'child';
	readonly exitCode?: number;
	readonly outputTail: string;
}

export interface BotRoutineRecord {
	readonly name: string;
	readonly scheduleExpr: string;
	readonly mode: 'note' | 'run' | 'child';
	readonly targetSummary: string;
	readonly timeoutMs: number;
	readonly nextAt: number;
	readonly failing: boolean;
	readonly recentRuns: readonly BotRoutineRunRecord[];
}

export interface BotWakeRecord {
	readonly id: string;
	readonly at: number;
	readonly reason: 'mention' | 'dm' | 'relevant' | 'heard' | 'interaction' | 'steer' | 'timer' | 'routine' | 'child' | 'model';
	readonly place?: string;
	readonly submissionId?: string;
	readonly pendingDelivery: boolean;
	readonly summaryText: string;
	readonly traceId?: string;
}

export interface LiveSession {
	readonly botId: string;
	readonly workingTyping?: {
		readonly submissionId: string;
		readonly place: string;
		readonly since: number;
	};
	readonly modelHold?: {
		readonly model: string;
		readonly cause: 'quota' | 'rate_limit' | 'login' | 'provider_down';
		readonly since: number;
		readonly until?: number;
		readonly nextCheckAt?: number;
		readonly lastError: string;
	};
	readonly promptCachePageStats: {
		readonly requests: number;
		readonly totalInputTokens: number;
		readonly cacheReadTokens: number;
		readonly costUsd: number;
		readonly missedHalfCacheCount: number;
		readonly missedHalfCacheCostUsd: number;
	};
	readonly activeChildren: readonly ActiveChildTask[];
	readonly pendingTimers: readonly BotTimerRecord[];
	readonly routines: readonly BotRoutineRecord[];
	readonly recentWakes: readonly BotWakeRecord[];
}

export interface ConversationEntryItem {
	readonly id: number;
	readonly kind:
		| 'bot.wake'
		| 'pi.assistant'
		| 'pi.tool_result'
		| 'pi.tool-result'
		| 'pi.system'
		| 'pi.reset'
		| 'pi.compaction';
	readonly timestamp: number;
	readonly submissionId?: number;
	readonly submissionStatus?: 'queued' | 'placed' | 'done' | 'unanswered';
	readonly summary: string;
	readonly thinkingSummary?: string;
	readonly toolCalls?: readonly {
		readonly callId: string;
		readonly toolName: string;
		readonly argsPreview: string;
		readonly resultPreview: string;
		readonly durationMs: number;
		readonly isError?: boolean;
	}[];
	readonly usage?: {
		readonly uncachedInput: number;
		readonly cacheRead: number;
		readonly cacheWrite: number;
		readonly output: number;
		readonly costUsd: number;
	};
}

export interface ConversationPageSegment {
	readonly pageIndex: number;
	readonly startedAt: number;
	readonly endedAt?: number;
	readonly isCurrent: boolean;
	readonly handoffNote?: string;
	readonly notesChars?: number;
	readonly entries: readonly ConversationEntryItem[];
}

export interface ConversationHistory {
	readonly botId: string;
	readonly rootConversationId: number;
	readonly pages: readonly ConversationPageSegment[];
}

export interface SpanNode {
	readonly spanId: string;
	readonly traceId: string;
	readonly parentId: string | null;
	readonly name: string;
	readonly category:
		| 'gateway-wake'
		| 'gateway-judge'
		| 'agent-submit'
		| 'agent-phase'
		| 'ai-request'
		| 'tool-exec'
		| 'child-run'
		| 'channel-send';
	readonly startAt: number;
	readonly endAt: number;
	readonly status: 'ok' | 'error' | 'interrupted';
	readonly error?: string;
	readonly attributes: Readonly<Record<string, string | number | boolean>>;
	readonly linkedTraceIds?: readonly string[];
}

export interface SpanTrace {
	readonly traceId: string;
	readonly botId: string;
	readonly wakeReason: string;
	readonly place?: string;
	readonly startAt: number;
	readonly endAt: number;
	readonly totalTokens: number;
	readonly cacheHitRatio: number;
	readonly totalCostUsd: number;
	readonly hasError: boolean;
	readonly spans: readonly SpanNode[];
}

export interface TokenUsageBucket {
	readonly bucketLabel: string;
	readonly timestamp: number;
	readonly botId?: string;
	readonly model: string;
	readonly requests: number;
	readonly uncachedInputTokens: number;
	readonly cacheReadTokens: number;
	readonly cacheWriteTokens: number;
	readonly outputTokens: number;
	readonly costUsd: number;
	readonly lowCacheRequests: number;
	readonly lowCacheCostUsd: number;
}

export interface TokenUsageMetric {
	readonly hourly24h: readonly TokenUsageBucket[];
	readonly daily7d: readonly TokenUsageBucket[];
	readonly byModel: readonly {
		readonly model: string;
		readonly billingKind: 'subscription' | 'api-key' | 'local';
		readonly requests: number;
		readonly uncachedInputTokens: number;
		readonly cacheReadTokens: number;
		readonly cacheWriteTokens: number;
		readonly outputTokens: number;
		readonly equivalentCostUsd: number;
	}[];
}

export interface MemoryIndexItem {
	readonly title: string;
	readonly fileName: string;
	readonly summary: string;
	readonly scope: 'bot' | 'shared';
	readonly expires?: string;
}

export interface BotConfigBundle {
	readonly botId: string;
	readonly folderPath: string;
	readonly definitionError?: string;
	readonly rawBotJson: string;
	readonly parsedBotJson: {
		readonly name: string;
		readonly model: string;
		readonly thinking: ThinkingLevel;
		readonly judge: string;
		readonly channels: readonly BotChannelBinding[];
		readonly screen?: Readonly<Record<string, string>>;
		readonly vnc?: { readonly port: number; readonly passwordFileMasked?: string };
		readonly outage?: Readonly<Record<string, string>>;
		readonly settings: {
			readonly debounceMs: number;
			readonly debounceMaxMs: number;
			readonly judgeThreshold: number;
			readonly judgeContextMessages: number;
			readonly maxChildren: number;
			readonly autoMemory: boolean;
			readonly memoryExtraction: boolean;
			readonly memoryTidy: boolean;
			readonly compaction: {
				readonly reserveTokens?: number;
				readonly keepRecentTokens?: number;
				readonly backgroundTokens?: number;
			};
		};
	};
	readonly agentsMd: string;
	readonly responsibilitiesMd: string;
	readonly notesMd: string;
	readonly memoryIndex: readonly MemoryIndexItem[];
	readonly rawMemoryMd: string;
}

export interface InterBotMessage {
	readonly id: string;
	readonly workflowId: string;
	readonly workflowTitle: string;
	readonly timestamp: number;
	readonly fromBotId: string;
	readonly toBotId: string;
	readonly viaChannel: ChannelPlatform | 'pots-cli';
	readonly placeAddress: string;
	readonly placeDisplayName: string;
	readonly dispatchTag?: 'DISPATCH' | 'DONE' | 'PASS' | 'FAIL' | 'BLOCKED' | 'WAKE';
	readonly wakeDecision: WakeDecision;
	readonly contentPreview: string;
	readonly traceId?: string;
}

export interface ChannelPlaceItem {
	readonly address: string;
	readonly channelId: string;
	readonly platform: ChannelPlatform;
	readonly name: string;
	readonly kind: 'channel' | 'group' | 'dm';
	readonly description?: string;
	readonly inWakeFromList: boolean;
	readonly updatedAt: number;
	readonly threads: readonly {
		readonly address: string;
		readonly name: string;
		readonly updatedAt: number;
	}[];
}

export interface ChannelMessage {
	readonly id: string;
	readonly messageAddress?: string;
	readonly botId: string;
	readonly channelId: string;
	readonly platform: ChannelPlatform;
	readonly placeAddress: string;
	readonly threadAddress?: string;
	readonly eventKind:
		| 'message'
		| 'edit'
		| 'delete'
		| 'reaction_added'
		| 'interaction'
		| 'form'
		| 'system'
		| 'outbox_notice';
	readonly timestamp: number;
	readonly senderName: string;
	readonly senderAddress: string;
	readonly senderIsBot: boolean;
	readonly fromMe: boolean;
	readonly mentionsMe: boolean;
	readonly wakeDecision: WakeDecision;
	readonly text: string;
	readonly sendState?: 'sending' | 'sent';
	readonly rawJsonPreview: string;
}

export interface ChannelOverviewBundle {
	readonly channel: Channel;
	readonly siblingEndpoints: readonly Channel[];
	readonly bindings: readonly {
		readonly bot: Bot;
		readonly hostAlias: string;
		readonly binding: BotChannelBinding;
	}[];
	readonly places: readonly ChannelPlaceItem[];
	readonly recentMessages: readonly ChannelMessage[];
}

export interface TraceFocusIntent {
	readonly intentSeq: number;
	readonly traceId: string;
}

export interface TraceReturnContext {
	readonly sourceBotId: string;
	readonly sourceBotName: string;
	readonly sourceTab: 'live' | 'messages';
	readonly sourceSubTab?: 'interbot' | 'channel';
}

export interface MessageFilterIntent {
	readonly intentSeq: number;
	readonly subTab: 'interbot' | 'channel';
	readonly peerBotId?: string;
	readonly channelPlatform?: ChannelPlatform;
	readonly channelEndpointId?: string;
	readonly placeAddress?: string;
}
```

### 4.4 多主机脱敏 Mock 数据场景规范
原型内置一套基于本机 `~/.pots/` 真实结构采样并经严格脱敏处理的模拟数据集（严禁读取或拷贝 `~/.pots/secrets/` 下的任何真实凭据，所有主机名、本地用户名、个人账号 ID、真实邮箱与 IP 地址全部替换为标准测试标识，密钥字段统一显示为 `[secret]`）。默认初始化 **3 台已接入主机、14 个 Bot、6 大外部平台分组下展开的 12 个具名 Channel 实例端点**，并在「添加 SSH 主机」弹窗中预置 **2 台待接入候选 SSH 主机**。

| 主机 ID | 接入方式与系统（已脱敏） | Gateway 状态 | 下属 Bot 清单（名称 / 模型 / `thinking` / `judge` / 状态 / 绑定端点） | 覆盖测试场景 |
| :--- | :--- | :--- | :--- | :--- |
| `mba` | 本机 `local`<br/>`mba-dev.local`<br/>macOS 26.6 arm64<br/>`~/.pots` (`launchd`) | 在线运行中<br/>PID `4115`<br/>Pots `0.9.3`<br/>`pagePort: 65391` | 1. `verifier-mba`（`agy/gemini-4-carbon` / `medium` / `google-decisions/gemini-decision-1` / **休眠 `idle`** / Terminal, Discord `#develop-mba`）<br/>2. `architect-mba`（`agy/gemini-4-carbon` / `high` / `google-decisions/gemini-decision-1` / **运行中 `working`** / Terminal, Discord `#develop-mba`）<br/>3. `tester-mba`（`agy/gemini-4-neon` / `high` / `google-decisions/gemini-decision-1` / **等待中 `waiting`**，含 `screen` 与 `vnc:5901` / Terminal, Discord `#develop-mba`）<br/>4. `ui-mba`（`agy/gemini-4-neon` / `high` / `google-decisions/gemini-decision-1` / **休眠 `idle`** / Terminal, Discord `#develop-mba`）<br/>5. `orchestrator-mba`（`agy/gemini-4-neon` / `high` / `google-decisions/gemini-decision-1` / **运行中 `working`** / Terminal, Discord `#develop-mba`）<br/>6. `developer-mba`（`agy/gemini-4-neon` / `medium` / `google-decisions/gemini-decision-1` / **休眠 `idle`** / Terminal, Discord `#develop-mba`）<br/>7. `mba`（`agy/gemini-4-neon` / `medium` / `google-decisions/gemini-decision-1` / **休眠 `idle`** / Terminal, Discord `#general`, Slack `#develop-mba`）<br/>8. `leader-mba`（`agy/gemini-4-neon` / `high` / `google-decisions/gemini-decision-1` / **等待中 `waiting`** / Terminal, Discord `#develop-mba`, Slack `#develop-mba`, WeChat `Lead-Dev 私聊`）<br/>9. `ops-mba`（`agy/gemini-4-hydrogen` / `high` / `google-decisions/gemini-decision-1` / **运行中 `working`** / Terminal, Discord `#develop-mba`） | 还原真实 9-Bot 本机集群：`orchestrator-mba` 居 3×3 九宫格中心辐射协作；全员配置 `google-decisions/gemini-decision-1` 前置分类器与真实 `agy.tool`/`wake.judge` Span 层级；`mba` 还原 `look`（`0 8-22/3 * * *`）例程与跨会话子任务 |
| `mbp` | 远端 `ssh`<br/>`dev@mbp-studio.lan:22`<br/>macOS 26.6 (`launchd`) | 在线运行中<br/>PID `19304`<br/>Pots `0.9.3`<br/>延迟 `4 ms` | 10. `feishu-oncall`（`magpie/google/gemini-4-hydrogen` / `medium` / `typesafe/jev-latest` / **异常 `error`** / Feishu `SRE 值班告警群`, Telegram `SRE Alert Watch`）<br/>11. `mail-triage`（`agy/claude-sonnet-5-5` / `medium` / `typesafe/jev-latest` / **休眠 `idle`** / Email `triage@ninehills.example`, Slack `#ops-triage`）<br/>12. `exec-assistant`（`agy/claude-opus-5-5` / `high` / `google-decisions/gemini-decision-1` / **运行中 `working`** / Feishu `产研周会协同群`, Email `exec@ninehills.example`, Slack `#ops-triage`） | 多邮箱与跨平台办公助理；`feishu-oncall` 展示模型配额耗尽 `holds: quota` 与 `alert-probe` 例程 `failing=1`；`mail-triage` 展示独立邮箱 `wakeFrom` 白名单与 `unlisted` 过滤 |
| `los02` | 远端 `ssh`<br/>`ops@los02.edge.example:2222`<br/>Ubuntu 24.04 (`systemd --user`) | 部分降级<br/>PID `88412`<br/>Pots `0.9.3`<br/>延迟 `148 ms` | 13. `community-tg`（`openai/gpt-6.2-sol` / `medium` / `main` / **异常 `error`** / Telegram `Pots OSS Community`）<br/>14. `nightly-digest`（`ollama/qwen3:32b` / `low` / `off` / **离线 `offline`** / Email `digest@ninehills.example`, Telegram `Pots OSS Community`） | `community-tg` 模拟 `bot.json.error` 校验报错并保留旧定义运行及 `92.4%` 高上下文水位；`nightly-digest` 模拟 `control.sock` 未响应的离线态及「重启 Bot / 重启 Gateway」恢复验证 |
| `hk-prod` / `nas-mini` | 候选 `~/.ssh/config` 主机（未接入，使用 RFC 5737 测试网段 `198.51.100.x`） | 待探测接入 | 接入后动态生成 2 个模拟 Bot（如 `hk-monitor`、`hk-webhook-relay`）连入对应具名端点并追加新主机容器 | 验证「添加 SSH 远端主机 -> 从 `~/.ssh/config` 选取 -> 测试连接 -> 确认接入后拓扑实时新增容器与端点绑定计数」完整闭环 |

**展开后的 6 大平台分组与 12 个具名 Channel 端点清单**：
1. **`Discord`（`Ninehills Lab`）**：`#develop-mba`（绑定 8 个 `-mba` 研发 Bot）、`#general`（绑定 `mba`）。
2. **`WeChat`（`WeChat ClawBot`）**：`Lead-Dev 私聊`（绑定 `leader-mba`）。
3. **`Slack`（`Ninehills Workspace`）**：`#develop-mba`（绑定 `mba`、`leader-mba`）、`#ops-triage`（绑定 `exec-assistant`、`mail-triage`）。
4. **`Feishu`（`产研协作租户`）**：`产研周会协同群`（绑定 `exec-assistant`）、`SRE 值班告警群`（绑定 `feishu-oncall`，告警态）。
5. **`Email`（`AgentMail / IMAP`）**：`exec@ninehills.example`（绑定 `exec-assistant`）、`triage@ninehills.example`（绑定 `mail-triage`）、`digest@ninehills.example`（绑定 `nightly-digest`，离线告警态）。
6. **`Telegram`（`Telegram Bot API`）**：`SRE Alert Watch`（绑定 `feishu-oncall`，告警态）、`Pots OSS Community`（绑定 `community-tg`、`nightly-digest`，告警态）。

---

## 5. 首屏：多主机 Bot 与 Channel 交互拓扑图规格

### 5.1 拓扑空间排布算法（展开式 Channel 分组与直面主机栈零重叠布局）
为直观呈现各具体邮箱、频道与群组的真实接入关系并消除跨主机长斜线交叉，画布采用自左向右的**双侧同构容器分层布局**，由纯函数确定性计算全部坐标：
1. **左列（`x = 24px`，宽 `236px`）：平台分组容器 + 内部展开具名 Channel 端点列**
   - 将外部频道（排除本地 `terminal`）按 `platform` 归入 **6 个平台分组容器（`ChannelGroupNode`，React Flow 父容器节点，`zIndex: -10`）**：每个分组容器头部高 `26px`（展示平台图标、平台名称、端点数/吞吐简报与聚合连接健康点），容器内边距 `top: 6px, right/left: 8px, bottom: 8px`，分组间垂直间距 `12px`。
   - 分组容器内部直接展开 **12 个具名 Channel 实例端点卡片（`ChannelNode`，`parentId` 指向所属平台分组，`zIndex: 10`）**：每张端点卡片尺寸 `220px × 40px`，组内垂直间距 `6px`；顶行展示具名实例标题（如 `exec@ninehills.example`、`#develop-mba`、`产研周会协同群`）与该端点独立健康圆点，底行展示所属工作区/端点类型短标签与已绑定 Bot 数及近 1h 消息吞吐（如 `1 Bot · 36/h`）。
   - **两级亲和度重心排序（Two-level Barycenter Affinity Ordering）**：先确定右侧各主机与 Bot 的绝对纵坐标，再计算每个具名 Channel 端点所连接目标 Bot 的平均中心纵坐标（`endpointBarycenterY`）；同一平台分组内的端点按 `endpointBarycenterY` 升序排列，6 个平台分组容器按组内端点 `endpointBarycenterY` 算术均值升序排列（默认态自然收敛为 `Discord -> WeChat -> Slack -> Feishu -> Email -> Telegram`），使左列每个具名端点均与其右侧目标主机及 Bot 水平就近正对。
2. **右区（`x = 388px` 起）：直面式多主机分组容器栈（`HostGroupNode`）**
   - 左列平台分组容器右边界（`x = 260px`）与主机容器左边界（`x = 388px`）之间保留 `128px` 连线走廊。
   - 主机容器内部采用 **3 列网格**排布 Bot 卡片（`BOT_CARD_WIDTH = 244px`，`BOT_CARD_HEIGHT = 104px`，水平间距 `48px`，垂直间距 `24px`，内边距 `18px / 16px`，容器标准宽 `864px`）。
   - 前 3 台主机（`mba` 3×3 九宫格、`mbp` 3×1 单行、`los02` 2×1 单行，垂直行间距 `24px`）自上而下排布于第 0 主机栈列（`x = 388px`），使每台主机均直接面向左侧对应平台分组，零跨主机容器横穿遮挡；其中 `mba` 将核心调度中枢 `orchestrator-mba` 置于九宫格中心 `(row=1, col=1)` 向四周角色就近辐射。当通过「主机管理」动态新增第 4 台及以上 SSH 主机（超出单列高度阈值 `920px`）时，自动开辟右侧第 1 主机栈列（`x = 1324px`，主机列间距 `72px`）并按非对称安全边距调用 `fitView`（顶部预留 `64px~88px` 避让悬浮筛选栏，底部常规态预留 `56px`、开启 `<MiniMap>` 时预留 `168px`）。
   - **主机容器头部栏（高度 `48px`）**：展示主机别名（如 `mba · 本机`、`mbp · SSH`）、脱敏连接标签（`~/.pots` 或 `dev@mbp-studio.lan:22 · 4ms`）、Gateway 状态徽章（`Gateway 运行中 · PID 4115 · v0.9.3`）以及两个图标文字按钮：**「扫描」**与**「重启 Gateway」**。

### 5.2 Bot 节点卡片规格
每个 Bot 节点尺寸固定为 `244px × 104px`，圆角 `8px`，`1px` 实线边框（选中态为 `2px solid var(--accent-primary)` 并带柔和外发光；`error` 态左侧带 `3px` 红色警示竖条；`offline` 态整体不透明度 `0.74`（亮色）/ `0.84`（暗色）且边框为虚线），四边设置双向连接锚点（`left`、`right`、`top`、`bottom` 的 `source` 与 `target` Handle）供连线就近接入：
1. **顶行（高 `24px`）**：8px 状态圆点（`working` 态带柔和呼吸动画）+ Bot 名称（`13px` 半粗体，`--text-primary`）+ 右侧状态中文胶囊（`运行中` / `等待中` / `休眠` / `异常` / `离线` / `重启中`）+ 悬停时浮现的快捷「重启」图标按钮（调用 `e.stopPropagation()`）。
2. **模型行（高 `20px`）**：等宽字体显示 `provider/modelId`（超长自动省略，悬停提示全称）+ 右侧 `thinking` 等级微标签（如 `high`）与紧凑 `judge` 短标签（如 `google-decisions/gemini-decision-1` 简写为 `gd-1`，`typesafe/jev-latest` 简写为 `jev`，悬停 `title` 展示完整标识）。
3. **上下文水位行（高 `24px`）**：上方左右两端显示 `Ctx: 142k / 1.05M` 与 `13.5%`；下方为 `5px` 高进度槽，填充条按四舍五入后占用比例着色（`<75%` 品牌蓝、`75%-89.9%` 琥珀黄、`>=90%` 珊瑚红），并在 `compactAt / window`（约 `93.7%`）位置绘制一条 `1.5px` 垂直刻度线标识自动压缩阈值。
4. **底栏微指标（高 `20px`）**：左起显示 `24h: 1.84M · 91% cache`；右侧按实际状态派生显示活跃子 Agent 标签（如 `2 子任务`）、挂起定时器数（如 `1 定时`）或精确错误简述（`配置错误` / `额度受限` / `例程失败` / `运行异常`）。

### 5.3 连线视觉层级、四向就近走线与单边悬停指标规则
1. **默认全览态、节点悬停预览态与点击聚焦态对比度分层**：
   - **默认全览态（无选中节点、无筛选激活）**：普通外部频道边静默退居背景，不透明度设为 `0.24`（亮色）/ `0.28`（暗色）并关闭流动动画；普通跨 Bot 协作虚线不透明度设为 `0.34`（亮色）/ `0.38`（暗色）；**异常告警边（`hasError === true`）**保持 `0.88` 高不透明度、`2.0px` 线宽与 `--edge-error` 红色虚线，突出首屏故障链路。
   - **节点悬停临时预览态（未点击锁定时）**：鼠标悬停于任一展开的具名 Channel 端点卡片或 Bot 卡片时，该节点直接关联的连线不透明度临时提亮至 `0.92`（外部边着色为 `--edge-channel-highlight`），对端关联卡片描边同步高亮，移出节点即恢复默认态。
   - **点击聚焦与单边悬停态**：点击锁定节点或筛选激活时，命中关联边不透明度升至 `0.95`（活跃边开启低速流动动画），未命中边压低至 `0.08`；鼠标当前悬停单边不透明度为 `1.0` 且线宽加粗 `+0.6px`。
2. **外部频道连线（具名 `Channel` 端点 → `Bot`）**：
   - 统一自具体展开的 Channel 端点右侧端口连入目标 Bot 左侧端口，采用平滑贝塞尔曲线（`getBezierPath`），颜色 `--edge-channel`（高亮时 `--edge-channel-highlight`），线宽按 24h 消息数分三档（`1.1px` / `1.6px` / `2.2px`）。
3. **跨 Bot 协作连线（`Bot → Bot`）四向就近走廊路由**：
   - 采用带箭头（`MarkerType.ArrowClosed`）的平滑阶梯线（`getSmoothStepPath`），颜色 `--edge-interbot` 紫色系虚线。
   - 按 3 列主机网格相对方位自动选取最短容器内空白走廊，禁止横穿中间卡片：
     - 同主机同行相邻列（`|Δcol| === 1`）：`source-right → target-left`（反向 `source-left → target-right`），水平穿过 `48px` 列间隙；
     - 同主机同行跨列（`|Δcol| > 1`）：`source-bottom → target-bottom`（顶行可走 `source-top → target-top`，`stepOffset: 12`），经 `24px` 水平行间走廊绕过中间列卡片；
     - 同主机同列上下相邻行（`|Δrow| === 1`）：`source-bottom → target-top`（反向 `source-top → target-bottom`），经 `24px` 垂直间隙直连；
     - 同主机同列跨越多行（`|Δrow| >= 2`）：左列走 `source-left → target-left`，中列与右列走 `source-right → target-right`（经列间 `48px` 垂直走廊分道）；
     - 同主机跨行跨列对角相邻：经相邻 `48px` 垂直走廊与 `24px` 水平走廊单次折转；
     - 跨主机 Bot 协作：按主机栈上下或左右相对方位选取无遮挡外侧端口连接。
4. **零压字连线指标展示机制**：
   - **禁止多胶囊同屏平铺压盖卡片**：默认全览态与节点选中聚焦态均不在卡片上方渲染多个 `<EdgeLabelRenderer>` 胶囊标签，顶栏不设批量铺开全部线上标签的复选框。
   - **单边悬停唯一指标浮层**：仅当鼠标悬停于某条连线（`hoveredEdgeId === edge.id`）时，渲染全场唯一的单边指标胶囊（外部边显示 `<Platform> <displayName> · <messages24h> msg / <wakes24h> 唤醒`，跨 Bot 边显示 `<source> → <target> · <mode> · <messages24h> 次`）。
   - **聚焦态底部关联链路摘要条**：当选中单个 Bot 或具名 Channel 端点时，在画布底部（左下角图例与右下角缩放控件之间的空白带，高 `28px`）展示当前节点的一行关联流量汇总（如 `关联链路：2 外部频道端点 (160 msg / 35 唤醒) · 1 跨 Bot 协作 (18 次)`）。

### 5.4 拓扑筛选、画布控制与点击下钻规则
1. **顶部悬浮筛选工具条与全局状态筛选联动**：
   - **主机筛选**：`全部主机 (3)`、`mba (9)`、`mbp (3)`、`los02 (2)`（接入新主机后动态更新计数）。
   - **频道筛选**：下拉切换 `全部频道`、`Discord`、`Slack`、`Feishu`、`Telegram`、`WeChat`、`Email`（选中某平台时高亮该平台分组容器、组内全部具名端点及所绑定的全部跨主机 Bot）。
   - **状态筛选（全站单一数据源联动）**：画布工具条状态下拉框、左侧目录树 2×3 状态筛选网格与顶栏健康摘要状态计数胶囊共享同一 `filters.status` 状态源；用户在任一入口切换筛选条件时，若当前存在单节点聚焦（`selectedBotId` / `selectedChannelId`），自动解除单节点聚焦锁定并使画布立即响应最新筛选结果。
   - **连线图层开关**：提供「外部频道连线」「跨 Bot 协作连线」「隐藏零流量边」三项紧凑开关；画布 `fitView` 仅响应显式视口/选择/筛选变更，后台数据扫描刷新不得打断用户当前手动缩放视口。
   - **高亮衰减行为**：命中筛选条件或与当前选中节点直接相连的节点保持 `100%` 对比度、关联边保持 `95%` 对比度；未命中节点（含无命中端点的平台分组容器）不透明度降至 `0.20`，未命中边降至 `0.08`，点击画布空白处、「清除筛选」或「取消聚焦」一键恢复。
2. **画布视口控件与小地图避让（右下角）**：提供放大、缩小、百分比读数、**适应画布复位（Fit View）**、缩略小地图（MiniMap，紧凑尺寸 `152px × 96px`）显隐开关；开启或关闭 MiniMap 时自动按非对称安全边距执行平滑 `fitView`，确保小地图在 `1440×900`、`1280×800` 下零遮挡右下角 `los02` 容器与 Bot 卡片。
3. **三类元素点击下钻联动**：
   - **点击 Bot 节点**：高亮该 Bot 及其一度关联的具名 Channel 端点与协作对端 Bot，并在右侧滑出该 Bot 的详情工作区（默认停留在上次访问的 Tab，首次打开为 `实时 Session`）。
   - **点击具体展开的 Channel 端点节点**：右侧滑出「频道端点接入概览面板」，聚焦展示该具名端点（如 `Email · exec@ninehills.example` 或 `Discord · #develop-mba`）的绑定 Bot 状态、关联 `gw_places` 会话位置与该端点最新消息流；头部提供同平台兄弟端点快捷切换胶囊（如在 3 个具体邮箱之间一键切换），点击绑定 Bot 可切入该 Bot 详情或直接定位至对应会话消息流。
   - **点击任意连线（Edge）**：自动打开目标 Bot 的详情工作区，切换至 `消息与事件流` Tab，并通过一次性导航意图（`MessageFilterIntent`）将该连线对应的具体会话位置（`placeAddress`）或对端协作 Bot（`peerBotId`）填入初始筛选器。

---

## 6. Bot 详情下钻与受限运维交互规格

右侧详情工作区顶部设有固定头部（高度 `68px`）：左侧展示所属主机徽章（如 `mba`）、Bot 名称、状态胶囊、当前模型与 `thinking` 等级；右侧排列 **「重启 Bot」按钮**、**「展开全宽 / 恢复分栏」切换按钮**与**「关闭面板（×）」按钮**。头部下方为 5 个主视图 Tab 导航栏，连同宿主运维流程共覆盖 6 大功能规格。

### 6.1 视图一：实时 Session（`LiveSession`）
聚焦排查「这个 Bot 此刻正在做什么、为什么没有回复、接下来什么时候会被唤醒」：
1. **即时运行横幅**：
   - 若处于 `working` 且 `workingTyping` 存在：展示「正在向 `discord:#develop-mba` 发送输入状态（Typing），已持续 `42s`（关联提交 `#1084`）」。
   - 若处于 `error` 或 `modelHold` 存在：以醒目红色/琥珀色告警框展示模型停用原因（如「模型 `magpie/google/gemini-4-hydrogen` 因配额耗尽暂停请求，下次探测时间 `18:00:00`，最后错误：`429 Resource has been exhausted`」）。
2. **上下文水位与当前页缓存卡片（双卡并列）**：
   - 左卡（上下文窗口）：可视化进度条展示 `已用 142,400 / 窗口 1,048,576 tokens (13.6%)`，明确标出 `自动压缩阈值 (compactAt): 983,040 tokens` 与推荐 `Turn Page` 参考线（`400,000 tokens`），并显示当前处于第 `Page #4` 页。
   - 右卡（当前页 Prompt Cache 效率）：展示本页累计模型请求数、输入缓存命中率（`91.8%`）、本页累计等效成本（`$1.42`）以及「缓存命中不足 50% 的慢冷请求数及成本占比」（严格对应 `pots context` / `pots trace` 的 `cacheUse` 指标）。
3. **活跃与近期子 Agent 列表（映射 `pi_tasks` / `bot.children`）**：
   - 支持父子缩进层级展示（子 Agent 启动的孙代 Agent 缩进对齐）。
   - 每行显示：子任务 ID 与标题（如 `c-14 "抽取 leader-mba SQLite Schema"`）、选用模型与 `thinking` 等级（默认 `xhigh`）、运行状态与持续时长、当前正在执行的工具与命令摘要（如 `bash (18s): node -e "const {DatabaseSync}..."`）、**终端最后一行实时输出（`lastOutputLine`）及输出距今秒数**、主 Agent 待读取队列消息数。
4. **待触发定时器与定时例程（上下两表）**：
   - **待触发定时器（`bot_timers` `state='pending'`）**：展示定时器 ID、预计触发时间与倒计时（如 `in 8m 12s`）、设置来源（`agent` / `routine` / `--from` 来源标识）、唤醒备注（`note`）。
   - **定时例程（`bot_routines` & `bot_routine_runs`）**：展示例程名称（如默认 `look` 或自定义巡检）、调度周期（`cron: 0 8-22/3 * * *` 或 `every 30m`）、执行动作类型（`--child` / `--run` / `--note`）、下次运行时间、健康状态（`正常` 或 `failing=1 连续失败告警`）；点击行可展开最近 3 次 `bot_routine_runs` 的开始时间、耗时、`result`、`exit_code` 与尾部输出日志。
5. **近期唤醒队列（`gw_pending_wakes` + `bot_wakes`）**：
   - 列出最近 10 次唤醒事件（若有尚未投递完成的 `gw_pending_wakes` 置顶高亮显示「待投递」），展示时间、唤醒原因徽章（`mention`、`dm`、`relevant`、`timer`、`steer` 等）、触发位置与一键跳转至对应 Trace 的链接按钮。

### 6.2 视图二：会话历史与执行追踪（`ConversationHistory` & `SpanTrace`）
采用顶部分段切换或上下联动布局，包含两个深度排障面板：
1. **历史会话与 Turn Page 翻页归档（映射 `pi_conversations` / `pi_entries` / `pi_submissions`）**：
   - 左侧或顶部提供 **Page 翻页选择器**：按 `pi.reset`（`Turn Page`）边界列出 `Page #4（当前活跃页）`、`Page #3（12-12 14:20 翻页 · 交接笔记 642 字）`、`Page #2` 等历史页段。
   - 选中任一页段后，时间线按序呈现：
     - `pi.reset` 翻页交接卡（展示 `turn-page --note` 自留口信与当时携带的 `notes.md` 摘要）；
     - `bot.wake` 唤醒输入卡（附 `pi_submissions` 状态胶囊 `done` / `placed` / `queued` / `unanswered`）；
     - `pi.assistant` 助手响应卡：默认展示正文摘要、单轮耗时与 Token 分项徽章；内含两个可独立点击展开或折叠的面板，分别为**「思考摘要（Thinking Summary）」**与**「工具调用明细（Tool Calls，`pi.tool_result`）」**（展示工具名如 `read`、`bash`、`codemode`、`send`、`task`，入参预览、返回摘要与耗时）；
     - `pi.compaction` 自动上下文压缩卡（标注压缩原因与保留起点 `head`）。
2. **7 日 `gw_spans` 执行追踪瀑布图（Trace Waterfall）**：
   - 顶部卡片列表展示该 Bot 近 7 日内至少 **3 条结构、耗时与唤醒原因各异的真实形态追踪记录**（显示 Trace ID、唤醒原因徽章、起始时间、总耗时、总 Tokens、缓存命中率、等效成本及 `ERROR` 徽章），支持用户随时自由点击任意 Trace 卡片实时切换下方瀑布图、时间轴标尺、默认高亮 Span 与 JSON 明细。
   - **一次性外部焦点消费（One-shot Navigation Intent）**：当从 `实时 Session` 或 `消息与事件流` 点击某条 `Trace` 徽章跳入本视图时，外部意图（`TraceFocusIntent`）仅按单调递增 `intentSeq` 消费一次并立即释放为 `null`；消费后用户点击同一 Bot 的其他 Trace 卡片、切换 Span、切回 `会话历史与 Turn Page` 子模式或切换主 Tab，均由组件本地状态自由响应，禁止出现 `useEffect` 回滚覆写锁死；顶部「返回原视图」面包屑（`TraceReturnContext`）同时支持同 Bot 跨 Tab 返回与跨 Bot 返回。
   - 主体采用**左树右时间轴瀑布图**：
     - 左列（宽 `42%`）：按父子层级缩进展示 `wake` → `wake.judge` → `wake.deliver` → `pi.durable.submit` → `pi.durable.phase`（`prepare` / `request` / `call` / `tools`）→ `pi.ai.request` → `agy.tool`（本地工具调用）→ `child run` → `send` → `channel.send` / `inbox.receive` / `inbox.apply`。
     - 右列（宽 `58%`）：按相对起点（`+0ms` 至当前激活 Trace 总耗时）绘制水平时间条，按 Span 类别区分语义色块；`status = 'error'` 的 Span 呈醒目红色并标注 `ERR`。
     - 点击任意一行 Span，底部内嵌展开该 Span 的原始 JSON `attributes`（如 `provider`、`model`、`api`、`reasoning`、`usage.input`、`usage.cache_read`、`usage.output`、`cost.total`、`stop`、`tool.name`、`related`、`respond`）、`links` 与错误详情。

### 6.3 视图三：Tokens 消耗统计（`TokenUsageMetric`）
支持在 Bot 详情面板内一键切换**「当前 Bot」**与**「全局集群（3 主机 · 14 Bots）」**统计口径（顶栏「全局 Tokens 看板」亦复用同一组件并以全宽展示）：
1. **筛选控制栏**：口径切换（当前 Bot / 全局集群）、时间范围切换（`近 24 小时` / `近 7 天` / `近 30 天`）、主机与模型过滤下拉框。
2. **4 张顶部核心指标卡**：
   - 总消耗 Tokens（拆解显示输入总量与输出总量）；
   - Prompt Cache 综合命中率（`cacheRead / totalInput` 百分比，附与上一周期对比变化）；
   - 等效 API 成本总额（`$ USD`，对 `agy/*` 等订阅制模型明确标注「订阅额度（等效目录参考价）」）；
   - 低缓存命中请求警示（命中率 `< 50%` 的冷启动/过期请求次数及其占总成本比例）。
3. **双图表可视化区**：
   - **时间趋势堆叠柱状图**：横轴为小时（24h）或日期（7d/30d），纵轴为 Tokens 数量，柱体按 4 层语义色堆叠：`Cache Read（缓存命中输入）`、`Uncached Input（未命中新输入）`、`Cache Write（缓存写入）`、`Output（生成输出）`，鼠标悬停弹出精确分项数值与单桶成本 Tooltip。
   - **模型分布横向对比条形图**：按 `provider/modelId`（如 `agy/gemini-4-neon`、`agy/gemini-4-carbon`、`agy/claude-opus-5-5`、`openai/gpt-6.2-sol`、`ollama/qwen3:32b`）展示各模型 Tokens 占比、请求次数与缓存命中率。
4. **分项明细数据表**：支持按总 Tokens、缓存命中率、请求数、等效成本点击表头排序；全局口径下支持点击某一行 Bot 直接跳转至该 Bot 详情。

### 6.4 视图四：Bot 配置只读视图（`BotConfigBundle`）
1. **只读边界横幅**：固定显示只读锁图标、主机与脱敏目录路径（如 `mba:~/.pots/bots/architect-mba`）及提示文案：「只读视图：配置文件与记忆索引由 Bot 自维护，控制台不提供修改功能」。若 `definitionError` 非空（如 `community-tg`），置顶展示红色 `bot.json.error` 错误详情框（「最新 `bot.json` 校验未通过，Gateway 当前保持上一份有效定义运行」）。
2. **五份核心文件子标签切换**：
   - **`bot.json`**：支持「结构化卡片」与「原始 JSON 代码块（带行号与复制按钮）」一键切换。结构化视图分区展示：① 模型与决策器（`name`、`model`、`thinking`、`judge`）；② 频道绑定与 `wakeFrom` 白名单地址胶囊列表；③ 屏幕与远程桌面（`screen` 环境变量键值、`vnc.port`，密码文件固定脱敏显示如 `vnc.env [secret]`）；④ 故障代发提示语（`outage`）；⑤ 运行时参数表（`settings.debounceMs`、`debounceMaxMs`、`judgeThreshold`、`judgeContextMessages`、`maxChildren`、`autoMemory`、`memoryExtraction`、`memoryTidy`、`compaction`）。
   - **`AGENTS.md`**：清晰排版展示人设、角色边界、研发协作路由与编码规范全文，右上角提供「复制全文」按钮，无任何编辑态。
   - **`responsibilities.md`**：展示该 Bot 的职责边界说明，并标注当前 `bot.json` 中 `judge` 是否正在读取该文件（例如 `judge: off` 时提示「当前 `judge` 为 `off`，全部白名单事件直接唤醒主模型」；配置分类器时提示「由 `typesafe/jev-latest` 每次判定前读取」）。
   - **`notes.md`**：展示当前翻页交接笔记内容与字符数统计。
   - **`memory/MEMORY.md`**：上方以结构化表格分别列出该 Bot 私有记忆条目（`scope: 'bot'`）与主机级共享记忆条目（`~/.pots/memory/MEMORY.md`, `scope: 'shared'`），包含标题、文件名、事实描述与过期日期（`expires`）；下方附 `MEMORY.md` 原始文本只读预览。

### 6.5 视图五：消息与事件流（`InterBotMessage` & `ChannelMessage`）
顶部设二级分段切换器：**「Bot 间协作消息」**与**「外部频道与原始事件」**。

1. **子视图 A：Bot 间协作消息**：
   - **跨 Bot 协作任务时间线**：按协作任务流（如 `Run 20261212-run01 · pots-ui PRD 与原型构建` 或 `日常运维巡检协同`）聚合展示有向接力序列卡片（例如 `leader-mba` --`[DISPATCH]`--> `orchestrator-mba` --`[DISPATCH]`--> `ops-mba` & `architect-mba`），直观呈现每一步的发送时间、传输通道（共享频道 `discord:#develop-mba` `@mention`、终端转发 `pots chat` 或内部定时唤醒 `pots wake --bot`）与唤醒处理结果。
   - **跨 Bot 消息筛选明细表**：支持按「发送方 Bot」「接收方 Bot」「承载频道」「状态标签（`DISPATCH` / `DONE` / `PASS` / `FAIL` / `BLOCKED`）」及正文关键词筛选；点击记录中的 Trace 徽章可直接切入 `会话历史与追踪` Tab 查看该次唤醒的执行瀑布图。
2. **子视图 B：外部频道接入与原始事件流**：
   - **频道连接状态条**：列出该 Bot 配置的全部频道账号卡片（连接状态绿点/红点、平台类型、Bot 在该频道的自身地址 `me`、单条消息长度上限提示）。
   - **左栏：会话位置树（`gw_places` & `gw_threads`）**：按频道分组展示群聊频道（`channel` / `group`）、下属话题线程（`threads`）与私聊（`dm`），并以盾牌微图标标注该位置是否位于 `wakeFrom` 白名单内。
   - **右栏：消息与网关事件审计流（`gw_messages` / `gw_events` / `gw_outbox`）**：
     - 支持过滤切换：「消息视图（`gw_messages`）」、「全量网关事件流（`gw_events`，含表情回应、编辑、按钮交互、`unlisted` 仅记录元数据事件）」与「发件箱记录（`gw_outbox`）」。
     - 每条事件清晰标注：精确到秒的时间戳、发送者名称与地址（带 `Bot` 或 `Human` 标签，源自 `gw_people.bot`）、事件种类标签、**网关唤醒决策徽章**（如绿色 `mention 立即唤醒`、蓝色 `relevant Judge 判定唤醒`、灰色 `judge_no 静默记录`、琥珀色 `steer 运行中追单`、斜体灰 `unlisted 非白名单已略去正文`、靛色 `self 自身发送`），并支持点击展开查看已脱敏的平台 `raw` JSON 结构；面板底部不设任何消息回复输入框。

### 6.6 受限宿主运维交互流规格
所有允许的宿主级运维动作均须具备明确的前置确认、过程过渡态与完成后的数据状态闭环联动：

1. **重启单个 Bot 交互流**：
   - **触发入口**：Bot 拓扑节点卡片悬停「重启」图标按钮，或右侧 Bot 详情头部「重启 Bot」按钮。
   - **二次确认模态框**：标题为「确认重启 Bot：`<hostAlias> / <botId>`」，正文列出当前运行快照（例如当前活跃子 Agent 数、进行中提交数及宿主恢复说明：「重启将关闭当前 Bot 的渠道连接与运行中工具进程，随后由主机 Gateway 重新拉起并按 `bot.sqlite` 中的 `pi-durable` 日志恢复未竟状态」），底部设「取消」与警示色「确认重启」按钮。
   - **过渡与完成反馈**：点击「确认重启」后弹窗关闭，目标 Bot 状态立即切换为 `restarting`（拓扑卡片与详情头部同步显示旋转动画与「重启中...」，按钮禁用防重入）；经 `1.8s` 模拟重启周期后：
     - 若原为 `offline`（如 `nightly-digest`）或临时可恢复错误，状态更新为 `idle`（休眠在线），连接状态点恢复绿色；
     - 若原为 `working` / `waiting` / `idle`，状态恢复并刷新最近心跳时间；
     - **布局感知底部安全区弹出通知 Toast**：「`<botId>` 已完成重启，`control.sock` 响应正常」。全宽拓扑态下 Toast 锚定于中央画布底部居中空白带（`bottom: 14px`，位于左下角图例与右下角视口控件之间）；打开右侧分栏详情、全宽详情或处于全局 Tokens 看板时，Toast 锚定于视口右下角（`bottom: 16px, right: 20px`，滚动容器底部预留 `64px` 内边距），确保全场景零遮挡顶栏、筛选栏、详情头部标题按钮与画布视口控件。

2. **主机管理抽屉/模态框（扫描本机、管理 SSH 远端主机、重启主机 Gateway）**：
   - **触发入口**：顶栏右侧「主机管理」按钮，或拓扑画布中各主机容器头部的「扫描」「重启 Gateway」按钮。
   - **已接入主机列表区**：展示 `mba`（本机）、`mbp`（SSH）、`los02`（SSH）三台主机的连接参数、Gateway PID、Pots 版本、发现的 Bot 数量与上次扫描时间：
     - 本机 `mba` 行提供：**「重新扫描本机 `pots`」**按钮（点击进入 `1.0s` 扫描态，完成后更新 `lastScanAt` 时间戳并提示「本机 `~/.pots/bots` 扫描完成，共同步 9 个 Bot」）与**「重启 Gateway」**按钮。
     - 远端 SSH 主机行提供：**「测试连接」**、**「重新扫描」**、**「重启 Gateway」**与**「移除主机」**（带二次确认，确认移除后该主机容器及其下属 Bot 与连线立即从拓扑图卸载，全局统计数字同步扣减）。
   - **添加 SSH 远端主机表单区**：
     - 提供两种录入方式切换：
       - **方式一（从 `~/.ssh/config` 选取）**：下拉或卡片列表展示解析到的本机模拟 SSH 配置项（预置 `hk-prod`：`ops@198.51.100.12:22`, `~/.ssh/id_ed25519`；`nas-mini`：`admin@198.51.100.50:22`, `SSH Agent`），点击任一候选自动填充下方字段。
       - **方式二（手动配置）**：包含字段 `主机别名`（必填，如 `hk-prod`）、`主机地址 / IP`（必填）、`SSH 端口`（默认 `22`）、`登录用户名`（必填）、`认证方式`（`SSH Agent` 或 `私钥文件路径`，不收集明文密码）、`远端 POTS_HOME 路径`（默认 `~/.pots`）。
     - **连接测试与接入闭环**：提供「测试连接」按钮，点击后分步展示实时检测反馈（`1. SSH 握手与密钥认证通过 (32ms)` → `2. 远端 Gateway 运行正常 (PID 50211, Pots v0.9.4)` → `3. 发现 2 个有效 Bot 实例`）；测试通过后激活「确认添加并同步拓扑」按钮，点击后新主机容器及其 Bot 节点立即动态渲染至首屏拓扑画布并自动居中可见。
   - **重启主机 Gateway 交互流**：
     - 点击某台主机的「重启 Gateway」弹出二次确认框（提示将执行 `pots service restart`，该主机下全部 N 个 Bot 将短暂重连）；确认后该主机容器头部显示「Gateway 重启中...」，下属全部 Bot 同步进入 `restarting` 过渡态，持续 `2.2s` 后生成新 Gateway PID，下属 Bot 全部恢复在线状态并弹出全局 Toast 反馈。

---

## 7. 前端原型技术栈与可证伪验收清单

### 7.1 Electron 渲染层对齐技术栈与目录约定
为保证第一阶段 `prototype/` 的核心视图、类型定义与样式体系在第二阶段可直接迁入 Electron 渲染进程（Renderer Process）复用，规定技术选型与模块边界如下：

1. **核心技术栈**：
   - 构建工具与运行时：**Vite 6 + React 19（或 React 18）+ TypeScript 5（严格模式 `strict: true`）**。
   - 拓扑图引擎：**`@xyflow/react`（React Flow v12）**，使用原生 `group` 父子节点容器、自定义 React 卡片节点与 `<EdgeLabelRenderer>` 线上指标标签，坐标由纯函数分层网格布局器计算。
   - 样式与图标：**Tailwind CSS + CSS Custom Properties（双主题语义变量）+ `lucide-react` 图标库**。
   - 统计图表：**基于响应式 SVG 的自研轻量分项图表组件**（或固定容器尺寸的 `recharts`），确保亮/暗主题 CSS 变量即时生效且在分栏伸缩时无零宽高渲染异常。
2. **前后端解耦适配边界**：
   - `prototype/src/types/pots.ts`：存放本 PRD 第 4.3 节定义的领域类型，严禁夹杂 Mock 生成逻辑。
   - `prototype/src/services/potsAdapter.ts`：定义只读查询与受限宿主动作的异步接口 `PotsHostAdapter`（含 `listHosts`、`scanLocalPots`、`testSshConnection`、`addSshHost`、`removeSshHost`、`restartBot`、`restartHostGateway`、`getBotDetail` 等方法）。原型阶段注入内存状态驱动的 `MockPotsHostAdapter`；后续 Electron 阶段仅需替换为 IPC 实现即可完成真实接入。
   - 本地预览服务端口：严格绑定 `18140`（对应 `~/workspace/memory/INDEX.md` 登记端口段 `18140-18149`）。

### 7.2 可证伪验收标准清单
`ui-mba`、`verifier-mba` 与 `tester-mba` 须逐项对照以下可证伪标准执行静态审查与 `ego-browser` 真实浏览器双分辨率验收：

| 验收编号 | 验收维度 | 可证伪判定准则 | 证据要求 |
| :--- | :--- | :--- | :--- |
| AC-01 | 静态类型、构建与脱敏安全 | 在 `<repo-root>/prototype` 执行 `tsc --noEmit` 与生产构建（`npm run build`）返回退出码 `0`，零类型错误与构建警告阻塞；代码中无业务写操作越界接口，且 Mock 数据与源码中零真实密钥、零未脱敏个人账号 ID / 真实主机用户名 / 真实邮箱残留 | 构建终端日志与 `verifier-mba` 静态及脱敏审查 `[PASS]` |
| AC-02 | 首屏亮色默认与暗色切换 | 首次访问 `http://127.0.0.1:18140` 默认以亮色主题渲染多主机拓扑图；点击顶栏主题按钮可无闪烁切换至暗色主题，所有卡片、连线标签、图表与代码块配色对比度清晰且无刺眼纯白残留 | 首屏亮色截图、首屏暗色截图 |
| AC-03 | 展开式 Channel 拓扑与双分辨率防重叠 | 首屏左侧完整呈现 6 大平台分组容器及内部展开的 12 个具名 Channel 实例端点（含 `Email` 下 3 个独立脱敏邮箱节点及各平台具名频道/群组），右侧呈现 `mba`（9 Bots）、`mbp`（3 Bots）、`los02`（2 Bots）三个直面主机容器，覆盖全部 5 种稳态；在 `1440×900` 与 `1280×800` 下零节点重叠、零文字截断、零连线压字、`<MiniMap>` 零遮挡；悬停/点击具体展开 Channel 端点高亮关联 Bot 并展示该具名端点接入概览与兄弟端点切换 | `1440×900` 与 `1280×800` 展开式拓扑及具体 Email/频道节点高亮截图 |
| AC-04 | 实时 Session 下钻完整性 | 点击任意运行中或异常 Bot，右侧详情 `实时 Session` Tab 准确展示执行状态/Typing 或模型 `holds` 告警、上下文水位与 `compactAt` 阈值、当前页缓存统计、活跃子 Agent 及最后一行输出、待触发定时器、定时例程（含 `look` 真实周期，可展开运行记录）与近期唤醒记录 | Bot 实时 Session 视图截图 |
| AC-05 | 会话历史、Turn Page 与多 Trace 自由切换 | `会话历史与追踪` Tab 支持切换 `Turn Page` 历史分页段，支持点击展开/折叠助手回复的思考摘要与工具调用明细；在直接进入及从消息流/实时 Session 点击 `Trace` 跨跳进入两种路径下，7 日 `gw_spans` 追踪列表均支持逐一点击切换同一 Bot 的全部差异化 Trace 卡片，激活卡片、时间轴总耗时标尺、Span 列表与底部 `attributes` JSON 实时同步更新，切回 `会话历史` 与「返回原视图」无锁死 | 点击切换第 1 条与第 2/3 条 Trace 前后对比截图、会话历史展开态截图 |
| AC-06 | Tokens 消耗双口径统计 | `Tokens 统计` Tab 支持「当前 Bot」与「全局集群」切换、时间维度切换，准确渲染输入缓存分项（Cache Read / Uncached Input / Cache Write / Output）趋势图、按模型分布图与可排序明细表 | 单 Bot 与全局集群 Tokens 统计截图 |
| AC-07 | 只读配置与五类文件核验 | `只读配置` Tab 醒目标注只读状态，支持切换查看结构化与原始 `bot.json`（含 `wakeFrom`、脱敏 `[secret]` 与 `bot.json.error` 告警）、`AGENTS.md`、`responsibilities.md`、`notes.md` 及 `memory/MEMORY.md`（私有+共享索引），界面零编辑保存控件 | Bot 配置只读视图截图 |
| AC-08 | 跨 Bot 协作与外部频道事件流 | `消息与事件流` Tab 在「Bot 间协作消息」中展示按任务串联的跨 Bot 时间线与多维筛选明细；在「外部频道与原始事件」中展示 `gw_places` / `gw_threads` 列表及带 `wake` 决策徽章（含 `mention`、`relevant`、`judge_no`、`unlisted`）的原始事件流，界面零聊天发送输入框 | Bot 间交互消息与外部频道消息视图截图 |
| AC-09 | 受限宿主运维交互闭环 | ① 点击「重启 Bot」弹出二次确认框，确认后经历 `restarting` 过渡态并恢复状态与 Toast 反馈（对离线 Bot 执行后可恢复为在线休眠态）；② 打开「主机管理」执行「扫描本机 `pots`」、通过模拟 `~/.ssh/config` 选取候选主机并完成「测试连接 -> 确认接入 -> 首屏拓扑实时出现新主机容器」、执行「重启主机 Gateway」状态更新闭环 | SSH 添加主机测试连接截图、重启 Bot 确认与过渡/恢复态截图 |
| AC-10 | 浏览器零报错与多轮打磨 | `ego-browser` 全流程遍历所有 Tab、筛选器、弹窗与分辨率切换期间，`console.error` 计数为 `0`、`pageerror` 计数为 `0`，且至少完成一轮真实浏览器视觉走查后的定向打磨复测 | `tester-mba` 评审报告与最终截图集 |

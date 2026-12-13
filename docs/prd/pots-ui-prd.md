# pots-ui 产品需求文档（多主机可观测性与受限宿主运维控制台：Electron 桌面端与 Web / Docker 服务端）

## 1. 文档目标与产品定位

### 1.1 背景与建设目标
`pi-durable-bot`（命令行标识为 `pots`）在单机或多台主机上以单 `Gateway` 守护进程托管多个持久化 AI Bot。每个 Bot 拥有独立的配置定义（`bot.json`）、角色与职责文件（`AGENTS.md`、`responsibilities.md`、`notes.md`、`memory/MEMORY.md`）、本地控制端点（`control.sock` 或 Windows 命名管道）以及集成网关日志、调度任务与 `pi-durable` 执行日志的单文件数据库（`bot.sqlite`）。

当研发或运维团队在本机与多台 SSH 远端主机部署十余个跨频道协作 Bot 时，单纯依赖终端命令（`pots status`、`pots trace`、`pots children`、只读 SQL 查询）难以直观掌握跨主机消息拓扑与活跃热度、实时上下文水位、Prompt Cache 命中效率、模型等效费用、多级子 Agent 真实状态以及海量 `gw_spans` 执行链路。

`pots-ui` 定位为面向 `pi-durable-bot` 集群的跨主机可观测性与受限宿主运维控制台，同时提供 **Electron 桌面端**与**独立 Node / Docker Web 服务端**两种同源交付形态。产品核心目标如下：
1. 开箱直连真实集群与首屏全局进度锁定：启动后直接以只读方式扫描本机 `$POTS_HOME`（默认 `~/.pots`，支持配置多个本地路径）与已持久化的 SSH 远端主机，应用内零硬编码演示模式与模拟数据源；在首轮多主机集群状态拉取期间全局展示加载阶段进度并灰化锁定底层界面，防止未就绪误操作与空引导页闪烁。
2. 同源双形态与容器化 `.ssh:ro` 挂载接入：前端在桌面端与浏览器端自动切换 IPC 与 HTTP/SSE 适配器，共享 100% 一致的视图与功能；支持通过 Docker 容器化部署并以只读方式挂载宿主机 `~/.ssh`（`:ro`）远程管理多台 SSH 集群主机，支持可选访问令牌鉴权（`POTS_UI_AUTH_TOKEN`）与全局只读锁定（`POTS_UI_READ_ONLY=1`）。
3. 高信噪比拓扑观测：在首屏画布同时呈现具名外部频道端点、多机 Bot 节点以及跨 Bot 协作网络，并将连线「时间活跃度（4 档）」与「消息途径类型」正交解耦，在走廊安全位展示零遮挡的相对时间胶囊。
4. 深度会话与执行链路排障：支持主会话 `Turn Page` 分页检视、双源工具调用（`pi-tool` 与 `agy-native`）完整 JSON 入参与输出审阅、多级子 Agent 精确状态判定与独立会话下钻，以及 7 日 `gw_spans` 追踪的服务端分页检索与跨视图定位。
5. 精确模型计费与受限安全运维：集成 `Models.dev` 在线定价同步、本地缓存、离线兜底单价表与多级路由前缀归一化；在不修改任何 Bot 配置文件、不读取任何密钥明文的前提下提供单 Bot 与主机 Gateway 受限重启能力。

### 1.2 权限边界与受限宿主运维范围
`pi-durable-bot` 赋予各 Bot 自主维护配置、记忆、技能与频道消息的能力。`pots-ui` 严格遵守只读观测主定位，仅提供 Bot 在停机、挂死或跨机接入阶段无法自举完成的宿主级进程与连接运维动作。

| 功能分类 | 功能项 | 准入结果 | 底层机制与边界依据 |
| :--- | :--- | :--- | :--- |
| 全局与单 Bot 观测 | 拓扑观测、实时 Session、会话历史、`gw_spans` 分页追踪、Tokens 费用统计、只读配置、消息流检索 | 允许 | 只读访问各 Bot `control.sock`（`GET /status`、`GET /context`、`GET /children`）、只读打开 `bot.sqlite` 及只读读取 Markdown/JSON 配置文件 |
| 宿主进程运维 | 重启单个 Bot | 允许 | 在宿主侧对目标 Bot 目录执行零配置改动的平滑停止与重新拉起（对应 `Bot.stop()` 与 Gateway 5 秒目录扫描周期 `Bot.start()` 恢复，未完成任务由 `pi-durable` 日志续跑） |
| 宿主进程运维 | 重启主机 Gateway | 允许 | 在本机或通过 SSH 在远端主机重启对应 `$POTS_HOME` 的 Gateway 服务或独立守护进程，等待下属 Bot 恢复响应 |
| 主机接入管理 | 扫描本机 `$POTS_HOME` 与配置本地路径列表 | 允许 | 扫描本机 `~/.pots` 或自定义 `$POTS_HOME` 下的 `gateway.pid`、`bots/*/bot.json`、`bot.json.error` 与 `bot.sqlite` |
| 主机接入管理 | 添加、测试、重新扫描、移除 SSH 远端主机 | 允许（只读锁开启时禁止变更） | 递归读取本机或容器只读挂载的 `.ssh/config` Host 条目，或手动配置 SSH 公钥连接参数与远端 `POTS_HOME` 路径，通过 `/usr/bin/ssh` 执行零插件远端只读采集 |
| 访问与变更安全控制 | Web 可选令牌鉴权（`POTS_UI_AUTH_TOKEN`）与全局只读锁定（`POTS_UI_READ_ONLY=1`） | 允许 | 设置 `POTS_UI_AUTH_TOKEN` 时强制登录验证全部 `/api/*` 路由；设置 `POTS_UI_READ_ONLY=1` 时后端拦截全部配置修改、主机增删与进程重启请求（`403`）且前端禁用变更控件 |
| Bot 生命周期变更 | 创建新 Bot、初始化或删除 Bot | 排除 | 归属终端 `pots init` / `pots bot new` 范畴，控制台禁止生成或删除 Bot 目录 |
| 配置与记忆变更 | 在线编辑 `bot.json`、`AGENTS.md`、`responsibilities.md`、`notes.md`、`memory/` | 排除 | 配置与持久化记忆由各 Bot 运行时自维护或由管理员在本地编辑器修改，控制台不设编辑框或保存按钮 |
| 业务消息交互 | 向 Bot 或外部频道发送聊天消息、表情回应、交互表单 | 排除 | 业务沟通在用户原有聊天软件（Slack、Discord、Feishu、Telegram、WeChat、Email）或终端 `pots chat` 中完成，控制台不设聊天输入框 |
| 内部调度干预 | 新建或取消 `pots wake` 定时器、增删 `pots routine` 例程、手动触发 `pots turn-page` | 排除 | 归属 Bot 自主日程与上下文生命周期管理范畴，控制台仅做只读展示 |
| 敏感凭据读取 | 查看或导出 `$POTS_HOME/secrets/` 下的渠道令牌、VNC 密码及 `.ssh` 私钥明文 | 排除 | 遵循 `[secret]` 掩码规范，仅探测凭据文件是否存在，禁止在业务层读取或暴露私钥与密钥字节内容，禁止修改宿主机 `.ssh` 目录权限或文件 |

---

## 2. 外部控制台与行业方案设计取舍

针对多主机节点拓扑、多渠道消息网关、多 Agent 追踪及模型用量计费四类诉求，归纳参考方案的取舍结论如下：

| 参考对象 | 所属领域 | 采用机制 | 排除机制 | 取舍依据 |
| :--- | :--- | :--- | :--- | :--- |
| Datadog Service Map | 服务拓扑观测 | 节点健康状态徽章、连线活跃度分层、点击单节点高亮一度上下游并淡化其余节点的聚焦隔离交互 | 力导向随机漂移布局 | `pots` 集群规模通常为单机 1 至 15 个 Bot、跨 1 至 5 台主机；确定性网格与重心排序布局可消除文字重叠与刷新跳变 |
| Kiali (Istio Mesh) | 多集群网格拓扑 | 主机级分组容器框（Host Group Box）、方向箭头与流光脉冲、顶部维度过滤栏与「隐藏零流量边」开关 | 灰度流量比例切分控件 | `pots` 以主机 `$POTS_HOME` 为物理隔离边界，外框容器直观区分本机与 SSH 远端节点 |
| Langfuse | LLM 追踪与成本分析 | 左树右时间轴 Span 瀑布图、Prompt Cache 命中率指标卡、按模型与输入/缓存/输出分项的堆叠趋势图 | 在线 Prompt 编辑与调试重放 | `gw_spans` 与 `pi_entries` 原生记录 `input`、`cacheRead`、`cacheWrite`、`output`；在线修改 Prompt 超出只读边界 |
| Magpie + Models.dev | 多渠道模型目录与计费 | 异步同步 `Models.dev` 原厂目录单价并落盘本地缓存、离线内置兜底表、多级路由前缀剥离与上下文阶梯单价（Tiers）计算 | 阻塞启动的同步网络请求 | `agy/*` 等订阅制通道在 `pi_entries` 中原生 `cost.total` 为 `0`；结合 `Models.dev` 与离线兜底表可在零启动延迟下统一还原真实等效 API 成本 |
| Arize Phoenix | OpenTelemetry Agent 追踪 | 基于 `trace_id`、`parent_id`、`links` 串联唤醒、主会话执行、子 Agent 执行与渠道发信，配合服务端分页筛选 | 向量检索三维散点投影 | 高频运行 Bot 近 7 日可积累数百条 Trace 与数千个 Span，服务端分页可消除前端卡片全量堆积 |
| React Flow (`@xyflow/react`) | 节点拓扑渲染引擎 | 原生父子分组相对坐标体系、自定义高密度节点卡片、走廊安全区时间胶囊渲染、`fitView` 与 `<MiniMap>` | 自由拖拽连线端口新建边 | 拓扑图严格映射真实数据库消息日志与配置绑定关系，禁用手工连线保持只读语义 |

---

## 3. 视觉基调、设计规范与全局信息架构

### 3.1 全局信息架构
控制台采用以 Bot 为视角中心的「全局拓扑工作台 + 右侧可伸缩深度详情工作区」布局：
- **顶栏（固定高度 `52px`）**：左侧为应用标识（当启用 `POTS_UI_READ_ONLY=1` 时附带醒目 `只读锁定` 徽标）与集群规模统计（主机数、Bot 总数及按运行状态筛选的计数胶囊）；中部为「拓扑工作台 / 全局 Tokens」一级视图切换；右侧为「主机管理」按钮、亮/暗主题切换按钮，以及 Web 令牌鉴权启用时的「退出」按钮。顶栏不含任何演示模式或模拟数据源切换控件。
- **左侧目录树（宽 `200px ~ 240px`，支持折叠至 `48px`）**：提供按主机分组的 Bot 检索列表与 2×3 运行状态快捷筛选网格，与中央拓扑画布双向联动。
- **中央工作区**：在「拓扑工作台」模式下承载多主机展开式频道拓扑画布（或首次未接入集群时的结构化空态接入向导）；在「全局 Tokens」模式下展示跨主机分项 Token 与等效成本分析看板。
- **右侧详情工作区（分栏宽 `560px ~ 640px` / 支持一键展开全宽）**：点击任一 Bot 后滑出 5 个深度检视 Tab（`实时 Session`、`会话历史与追踪`、`Tokens 统计`、`只读配置`、`消息与事件流`）；点击任一具名频道端点后滑出「频道端点接入概览面板」。

```mermaid
flowchart TD
    TopBar["顶栏 (52px): 应用标识 | 集群状态筛选胶囊 | 视图切换 (拓扑工作台 / 全局 Tokens) | 主机管理按钮 | 亮/暗主题切换"]
    TopBar --> MainArea["主工作区 (calc(100vh - 52px))"]
    MainArea --> LeftNav["左侧主机与 Bot 目录树 (200-240px, 可折叠至 48px)<br/>关键词检索 + 状态筛选联动"]
    MainArea --> CenterCanvas["中央拓扑画布 / 空态接入向导<br/>顶部筛选栏 + 左列具名频道端点 + 走廊时间胶囊 + 右区主机容器栈 + 底部双分区图例与缩放栏"]
    MainArea --> RightWorkspace["右侧详情工作区 (分栏 560-640px / 全宽展开)<br/>头部: 主机徽章、Bot 名称、状态、模型、重启 Bot、分栏/全宽切换"]
    RightWorkspace --> Tab1["Tab 1: 实时 Session (含多级子 Agent 树)"]
    RightWorkspace --> Tab2["Tab 2: 会话历史与追踪 (Turn Page / 子 Agent 下钻 / gw_spans 分页)"]
    RightWorkspace --> Tab3["Tab 3: Tokens 统计 (Models.dev 等效费用)"]
    RightWorkspace --> Tab4["Tab 4: 只读配置 ([secret] 掩码)"]
    RightWorkspace --> Tab5["Tab 5: 消息与事件流"]
```

### 3.2 语言与排版规范
1. **界面语言**：界面导航、表头、状态标签、筛选说明与操作提示统一采用简体中文；`pi-durable-bot` 原生技术标识与通用协议名保留英文术语，包括 `bot.json`、`judge`、`thinking`、`tokens`、`Prompt Cache`、`wakeFrom`、`SSH`、`Gateway`、`Session`、`Turn Page`、`Trace`、`Span`、`SQLite`、`Unix Socket`、`VNC`、`MCP`。
2. **字体栈**：
   - 界面主字体（`--font-sans`）：`-apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Inter", sans-serif`。
   - 等宽技术字体（`--font-mono`，用于 Bot ID、模型名、Tokens 与美元金额、相对时间胶囊、时间戳、Trace ID、JSON/路径与终端输出）：`"JetBrains Mono", "SF Mono", "Menlo", "Consolas", monospace`，全部数字启用 `font-variant-numeric: tabular-nums`。

### 3.3 亮/暗双主题语义设计 Token 规范
默认启用亮色主题（`data-theme="light"`），支持顶栏一键切换暗色主题（`data-theme="dark"`），偏好持久化于 `localStorage`（键名 `pots-ui-theme`）。组件统一引用语义化 CSS 变量，正文与背景对比度不低于 `4.5:1`。

| Token 类别 | CSS 变量名 | 亮色主题值 | 暗色主题值 | 适用范围 |
| :--- | :--- | :--- | :--- | :--- |
| 画布底色 | `--bg-app` | `#F4F6F9` | `#0B0F14` | 应用底层背景与拓扑画布底色 |
| 画布点阵 | `--bg-canvas-grid` | `#CBD5E1` | `#1E293B` | React Flow 背景点阵 |
| 主表面色 | `--bg-surface` | `#FFFFFF` | `#131922` | 顶栏、侧栏、Bot 卡片、详情主面板、近期时间胶囊底色 |
| 次级表面色 | `--bg-surface-subtle` | `#F8FAFC` | `#18202C` | 主机分组容器填充、表头、代码块底色 |
| 浮层表面色 | `--bg-surface-elevated` | `#FFFFFF` | `#1C2635` | 模态弹窗、下拉菜单、连线悬停详情浮层 |
| 弱边框色 | `--border-subtle` | `#E2E8F0` | `#232E3F` | 表格分割线、内嵌区块边界 |
| 标准边框色 | `--border-default` | `#CBD5E1` | `#2E3C51` | 卡片描边、输入框边框、主机容器边框 |
| 强调边框色 | `--border-strong` | `#94A3B8` | `#475569` | 悬停态边框、激活分栏边界 |
| 主文字色 | `--text-primary` | `#0F172A` | `#F1F5F9` | 标题、Bot 名称、核心指标数值 |
| 次级文字色 | `--text-secondary` | `#475569` | `#94A3B8` | 字段标签、模型名、近期时间胶囊文字 |
| 辅助弱文字 | `--text-muted` | `#64748B` | `#64748B` | 沉寂时间胶囊文字、次要时间戳、空态辅助说明 |
| 品牌主交互色 | `--accent-primary` | `#2563EB` | `#3B82F6` | 选中节点描边、激活 Tab 指示条、主操作按钮 |
| 品牌浅底色 | `--accent-subtle` | `#EFF6FF` | `#172554` | 选中项底色、激活筛选胶囊背景 |
| 状态色：运行中 | `--status-working` / `--status-working-bg` | `#059669` / `#ECFDF5` | `#10B981` / `#064E3B` | `working` / `running` / `completed` 状态表达 |
| 状态色：等待中 | `--status-waiting` / `--status-waiting-bg` | `#D97706` / `#FFFBEB` | `#F59E0B` / `#451A03` | `waiting` / `sleeping` / `aborted` 状态表达 |
| 状态色：休眠 | `--status-idle` / `--status-idle-bg` | `#475569` / `#F1F5F9` | `#94A3B8` / `#1E293B` | `idle` / `stopped` 状态表达 |
| 状态色：异常 | `--status-error` / `--status-error-bg` | `#DC2626` / `#FEF2F2` | `#EF4444` / `#450A0A` | `error` / `failed` 状态表达 |
| 状态色：离线 | `--status-offline` / `--status-offline-bg` | `#94A3B8` / `#F8FAFC` | `#64748B` / `#0F172A` | `offline` 状态表达 |
| 状态色：重启中 | `--status-restarting` / `--status-restarting-bg` | `#0284C7` / `#F0F9FF` | `#38BDF8` / `#0C4A6E` | `restarting` 宿主运维过渡态 |
| 连线途径：频道活跃 | `--edge-channel-active` / `--edge-channel-active-bg` | `#0284C7` / `#E0F2FE` | `#38BDF8` / `#0C4A6E` | `<= 1h` 活跃外部频道实线、流光脉冲与时间胶囊 |
| 连线途径：频道近期 | `--edge-channel-recent` | `#2563EB` | `#60A5FA` | `1h ~ 24h` 近期外部频道静态实线 |
| 连线途径：频道沉寂 | `--edge-channel-dormant` | `#64748B` | `#64748B` | `> 24h` 沉寂外部频道虚线与 `idle` 空置绑定线 |
| 连线途径：跨 Bot @提及 | `--edge-mention-active` / `--edge-mention-bg` | `#7C3AED` / `#F3E8FF` | `#A78BFA` / `#2E1065` | 跨 Bot 共享频道 `@mention` 有向实线/沉寂虚线与 `@` 胶囊 |
| 连线途径：跨 Bot 唤醒 | `--edge-wake-active` / `--edge-wake-bg` | `#0D9488` / `#CCFBF1` | `#2DD4BF` / `#115E59` | `pots wake` / `pots chat` 跨 Bot 唤醒委派连线与胶囊 |
| 连线途径：异常告警 | `--edge-error` / `--edge-error-bg` | `#DC2626` / `#FEF2F2` | `#F87171` / `#450A0A` | 存在断连或投递失败的异常告警边 |

### 3.4 双分辨率响应式布局约束
系统以宽屏桌面（`1440×900`）与常规笔记本（`1280×800`，最小窗口 `1200×760`）为双基准视口，布局规则如下：

| 视口档位 | 左侧目录树 | 中央拓扑画布区 | 右侧详情工作区 | 防截断与防遮挡约束 |
| :--- | :--- | :--- | :--- | :--- |
| 宽屏档（`>= 1400px`，基准 `1440×900`） | 默认展开（宽 `240px`），打开右侧分栏时收窄至 `200px`，支持手动折叠至 `48px` | 未开详情时宽 `1200px`；打开分栏时宽 `600px` | 分栏宽 `640px`（内部采用容器查询 `@container` 排版）；支持一键展开全宽（`1200px`） | 左列频道分组宽 `236px`（`x = 24`），右区主机容器起于 `x = 388`，中间保留 `128px` 纵向主干走廊承载连线与时间胶囊 |
| 笔记本档（`1200px ~ 1399px`，基准 `1280×800`） | 未开详情时宽 `220px`；打开右侧详情分栏时自动折叠为 `48px` 图标轨 | 未开详情时宽 `1060px`；打开分栏时保留 `672px` 可交互画布并自动将选中节点居中 | 分栏固定宽 `560px`；Tab 栏启用紧凑内边距，支持一键全宽展开（`1232px`） | 顶栏按钮单行无溢出；长模型名、地址、Trace ID 统一单行省略并绑定 `title` 悬浮全称；底部图例、聚焦摘要条与右下缩放栏互不重叠 |

---

## 4. 数据模型、状态机与模型计费口径

### 4.1 真实数据源分层与只读采集边界
单台主机 `$POTS_HOME`（默认 `~/.pots`）包含三层只读数据源：
1. **宿主文件层**：`settings.json`、`gateway.pid`、`memory/MEMORY.md`、`bots/<bot-id>/bot.json`、`bot.json.error`、`AGENTS.md`、`responsibilities.md`、`notes.md`、`memory/MEMORY.md` 及仅探测文件存在性的 `secrets/*.env`。
2. **运行时控制套接字层（HTTP over Unix Domain Socket）**：`control.sock`（路径字节长度 `>= 100` 时按 SHA-256 前 16 位哈希回退至系统临时目录 `pots-<hash>.sock`），仅调用只读端点 `GET /status`、`GET /context`、`GET /children`。
3. **持久化数据库层（`bot.sqlite`）**：通过 Node.js 标准库 `node:sqlite` 以 `{ readOnly: true, timeout: 3000 }` 打开短生命周期事务快照，联合读取 `gw_events`、`gw_messages`、`gw_places`、`gw_threads`、`gw_people`、`gw_outbox`、`gw_pending_wakes`、`gw_spans`、`gw_state`、`bot_wakes`、`bot_working`、`bot_timers`、`bot_routines`、`bot_routine_runs`、`pi_conversations`、`pi_entries`、`pi_submissions`、`pi_tasks`、`pi_documents`、`pi_document_revisions`。

### 4.2 Bot 运行状态推导规则（`BotRuntimeStatus`）
1. **离线（`offline`）**：所属主机 SSH 不可达、主机 `Gateway` 未运行，或该 Bot `control.sock` 未响应且不存在 `bot.json.error`。
2. **异常（`error`）**：存在 `bot.json.error`；或 `GET /status` 返回未清除的 `lastError`；或模型在 `holds` 中因配额/登录故障暂停请求；或 `bot_routines` 存在 `failing = 1` 的例程。
3. **运行中（`working`）**：`control.sock` 正常响应，主会话正在执行（`busy === true` 且未处于退避等待），或存在经真实状态机判定为活跃态的子 Agent（`activeChildrenCount > 0`）。
4. **等待中（`waiting`）**：主会话处于模型退避重试（`status.waiting` 非空），或存在排队中的唤醒提交（`gw_pending_wakes` / `pi_submissions.status === 'queued'`），或存在 30 分钟内即将触发的 `pending` 定时器。
5. **休眠（`idle`）**：`control.sock` 正常响应，`busy === false` 且 `activeChildrenCount === 0`，无异常与近期等待项。
6. **重启中（`restarting`）**：用户触发「重启 Bot」或「重启主机 Gateway」执行期间的过渡状态。

### 4.3 子 Agent 真实状态机规范（`SubagentStatus`）
`pi-durable-bot` 的 `control.sock GET /children` 接口返回 `bot.children` 文档中的全部子 Agent 记录（包含历史已结束记录），且多轮追单（`task send`）向已有子 Agent 投递消息时会在保留上一轮 `endedAt` 的情况下重新写入 `since`。为消除历史已完结子 Agent 被误报为「运行中」以及多轮追单活跃子 Agent 被漏判的问题，系统对每个子 Agent 节点按以下严格优先级推导 `SubagentStatus`：

1. **实时网关进程权威判活（当主机 `Gateway` 在线且 `GET /children` 成功返回时）**：
   - 仅当 `liveChild` 存在、`typeof liveChild.since === 'number'` 且 `liveChild.stoppedAt === undefined` 时，判定为**活跃态**：
     - `liveChild.activity?.waiting` 非空（正在执行 `task wait` 等待下级子任务） -> `waiting`；
     - `liveChild.activity?.model?.retry` 非空或关联 `pi_tasks` 处于 `sleeping` -> `sleeping`；
     - 其余活跃情况 -> `running`。
   - 若 `GET /children` 成功返回且目标记录 `since === undefined` 或 `stoppedAt !== undefined`，直接进入第 3 步**终态细分**，禁止因离线字段或记录存在性将其归入活跃态。
2. **离线快照或控制套接字未响应时的持久化交叉判活（防陈旧记录误报）**：
   - 当 `GET /children` 不可用时，仅当同时满足以下两项条件才可归入活跃态（`running | waiting | sleeping`）：
     1. `bot.children` 记录中 `stoppedAt === undefined` 且 `typeof since === 'number'`（孤立子会话回退节点须满足主机 `Gateway` 在线运行）；
     2. 持久化层存在未终结执行证据：关联 `bot.child-reporter` 或子会话 `pi_tasks` 存在 `status !== 'terminal'`，或子会话 `pi_submissions` 存在 `status IN ('queued', 'placed')`，或 `bot.children.live` 文档包含该 `childId` 的实时活动项，或关联 `bot_routine_runs` 处于 `result === 'running' AND ended_at IS NULL`。
   - 凡不满足上述持久化活跃证据的离线记录（例如全部关联 `pi_tasks.status === 'terminal'` 且 `pi_submissions` 均已结项），一律进入第 3 步终态细分。
3. **终态内部细分（按优先级顺序匹配）**：
   - `stopped`：`stoppedAt !== undefined`（由父级调用 `task stop` 显式终止），或关联例程运行 `result === 'stopped'`；
   - `aborted`：最新 `bot.child-reporter` 任务结果 `outcome === 'aborted'`，或子会话最新 `pi_submissions` 为 `unanswered`（`reason === 'aborted'`），或最后一条 `pi.assistant` 的 `stopReason === 'aborted'`；
   - `failed`：`failed` 错误字段非空，或最新 `bot.child-reporter` 任务 `outcome === 'failed'` / `error` 非空，或关联例程运行 `result IN ('error', 'timeout')` 及非零退出码，或最后一条未恢复 `pi.assistant` 的 `stopReason === 'error'`；
   - `completed`：其余所有已结束子 Agent。
4. **最后活动与结束时间呈现**：每个子 Agent 节点暴露 `lastActivityAt`（取 `stoppedAt ?? endedAt ?? 最新会话条目/任务时间戳 ?? startedAt`），界面同时展示运行时长与结束/最后活动相对时间。

### 4.4 模型定价解析与等效成本口径（`Models.dev` + 离线兜底 + 多级前缀归一化）
在订阅制通道（如 `agy/*`）或自定义代理网关（如 `magpie/*`）下，`pi_entries` 与 `gw_spans` 记录了完整的分项 Token（`input`、`cacheRead`、`cacheWrite`、`output`），而原生 `usage.cost.total` 常为 `0`。控制台在全链路统一实施以下费用计算规范：

1. **数据源与优先级**：
   - **原生账单优先（`costSource: 'native'`）**：当记录自带 `usage.cost.total > 0` 时，直接保留原生美元账单值。
   - **本地免费推理引擎（`costSource: 'local_free'`）**：模型前缀属于本地推理引擎（`ollama/`、`lmstudio/`、`vllm/`、`llamacpp/`、`llama.cpp/`、`local/`）且原生费用为 `0` 时，保持 `$0.00`。
   - **`Models.dev` 动态目录价（`costSource: 'models_dev'`）**：主进程后台异步拉取 `https://models.dev/api.json`（及决策分类器目录补充端点）的原厂 Provider 基准单价，原子写入本地 `userData/models-dev-cache.json`（刷新周期 24 小时，网络超时 8 秒，启动零阻塞，失败静默降级）。
   - **内置离线兜底表（`costSource: 'fallback'`）**：当首次离线运行或某前沿模型尚未同步至本地缓存时，匹配内置离线兜底单价表（涵盖 Anthropic Claude、OpenAI GPT、Google Gemini 主流型号以及 `gemini-4-carbon`、`gemini-4-neon`、`gemini-4-hydrogen`、`claude-opus-5-5`、`claude-sonnet-5-5`、`claude-fable-5-2`、`gpt-6.3-astra`、`gpt-6.2-sol`、`gpt-6.1-terra`、`gemini-decision-1`、`jev-latest` 等常见模型）。
   - **未知模型（`costSource: 'unknown'`）**：既无原生账单又未命中动态目录与兜底表时计为 `$0.00` 并标注来源未知。
2. **多级前缀与变体确定性归一化**：
   - 自动剥离单级与多级路由前缀（包括 `agy/`、`magpie/google/models/`、`magpie/google/`、`magpie/ai-studio/`、`magpie/gemini-web/`、`magpie/codex/`、`google-decisions/`、`typesafe/`、`openrouter/*/`、`vercel/*/`、`google-vertex/`、`vertex/`、`openai/`、`anthropic/`、`google/` 等），剥离上下文/思考修饰后缀（如 `[1m]`、`:thinking`、`:fast`、`@default`）与发布日期快照尾缀（如 `-20250514`、`@20250514`、`-latest`、`-preview`），并双向兼容版本号点号与短横线变体（如 `claude-opus-4.5` 与 `claude-opus-4-5`、`claude-opus-5.5` 与 `claude-opus-5-5`）。
3. **分项与上下文阶梯计费公式**：
   - 单次请求总输入 `promptTokens = uncachedInput + cacheRead + cacheWrite`；若模型存在长上下文阶梯定价（`tiers`，如 `> 200k` 或 `> 272k`），命中后整单适用对应档位单价；
   - `costUsd = (uncachedInput * rate.input + output * rate.output + cacheRead * rate.cacheRead + cacheWrite * rate.cacheWrite) / 1_000_000`（推理思考 Token 已包含在 `output` 中，不重复计费）；
   - 内部聚合保留全精度浮点值，避免单次微额请求被提前四舍五入归零；界面展示层对 `>= $0.01` 显示两位小数（如 `$1.42`），对 `$0.0001 ~ $0.0099` 显示四位小数（如 `$0.0038`），对 `0 < cost < $0.0001` 显示 `<$0.0001`。
   - 本机与 SSH 远端主机共用同一套定价解析逻辑与主进程最新目录快照，确保跨机费用口径完全一致。

---

## 5. 首屏：多主机拓扑、连线活跃度分级与空态接入规格

### 5.1 拓扑空间排布算法
画布采用自左向右的双侧容器分层确定性布局：
1. **左列（`x = 24px`，宽 `236px`）：平台分组容器 + 展开式具名频道端点**
   - 外部频道（排除本地 `terminal` 与 `test`）按平台归入 `ChannelGroupNode` 父容器，容器内直接展开具名端点卡片 `ChannelNode`（`220px × 40px`，显示具名标题如 `#agent-ops`、`triage@example.org`、健康状态点、绑定 Bot 数与近 1 小时消息速率）。
   - 采用两级重心亲和度排序（Two-level Barycenter Affinity Ordering）：依据右侧目标 Bot 的平均纵坐标对同平台内端点及跨平台容器排序，缩短跨区连线跨度。
2. **中部主干走廊（`x ∈ [260px, 388px]`，宽 `128px`）**：
   - 作为外部频道连线折转与时间胶囊锚定的专属无卡片空白走廊。
3. **右区（`x = 388px` 起）：多主机分组容器栈（`HostGroupNode`）**
   - 主机容器头部高 `48px`（展示主机别名、脱敏路径或 SSH 连接延迟、Gateway PID 与版本、「扫描」与「重启 Gateway」按钮）；内部以 3 列网格排布 `BotCardNode`（`244px × 104px`，列间距 `48px`，行间距 `24px`，主机行间距 `24px`，多列主机栈列间距 `72px`）；同主机内协作中心度最高的调度 Bot 自动居中置于九宫格中心位。

### 5.2 连线时间活跃度分级与消息途径正交视觉系统
拓扑连线彻底解耦**「时间活跃度（线型、线宽、不透明度、流光动效）」**与**「消息途径类型（色系、方向箭头、胶囊前缀徽标）」**两个正交视觉维度，废除使用虚线表示跨 Bot `@mention` 的编码方式。

#### 1. 维度一：时间活跃度 4 档视觉编码（基于真实 `lastMessageAt`）

| 活跃度分档 | 判定区间（`Δt = now - lastMessageAt`） | 线型 (`strokeDasharray`) | 基础线宽（默认 / 聚焦悬停） | 默认不透明度（亮 / 暗） | 动效规格 | 常驻时间胶囊表现 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `active`（活跃） | `lastMessageAt !== null` 且 `Δt <= 1h` | 连续实线（`none`） | `2.1px` / `2.8px` | `0.90` / `0.92` | 底层保持连续实线，顶层叠加同路径短高光流光脉冲（周期 `2.6s` 沿消息方向单向移动，遵循系统 `prefers-reduced-motion`） | 高辨识度浅色填充胶囊，带途径色描边与紧凑相对时间（如 `5m ago`、`@ 12m ago`） |
| `recent`（近期） | `1h < Δt <= 24h` | 连续实线（`none`） | `1.5px` / `2.3px` | `0.62` / `0.66` | 静态无动画 | 中性表面微边框胶囊（`--bg-surface` 底 + `--border-default` 边），次级文字色（如 `3h ago`、`@ 14h ago`） |
| `dormant`（沉寂） | `Δt > 24h` | 柔和虚线（`'5 4'`） | `1.15px` / `1.9px` | `0.30` / `0.34` | 静态无动画，图层置于 `active` 与 `recent` 之下 | 低对比弱化胶囊（`--text-muted` 字色，如 `2d ago`、`5d ago`）；走廊高密度拥挤时优先折叠，聚焦或悬停时显现 |
| `idle`（无消息） | `lastMessageAt === null`（仅存在配置绑定、尚无历史消息） | 极淡长点虚线（`'2 6'`） | `0.95px` / `1.6px` | `0.15` / `0.18` | 静态无动画，置于画布最底层 | 默认不挂载常驻时间胶囊；悬停单边或聚焦关联节点时显示 `无消息` 胶囊 |

#### 2. 维度二：消息途径类型视觉编码（色系 + 终点箭头 + 胶囊徽标）

| 途径类型 | 业务含义 | 亮/暗主题色彩 Token | 终点方向箭头 | 时间胶囊前缀标识 | 走线几何形态 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 外部频道消息流 | 具名 `Channel` 端点进入 `Bot` 的消息监听与回复链路 | 活跃 `--edge-channel-active`（青蓝）<br/>近期 `--edge-channel-recent`（品牌蓝）<br/>沉寂/无消息 `--edge-channel-dormant`（石板灰） | 紧凑开放折线入向箭头（`6×6px`） | 无前缀（纯时间文本，如 `6m ago`、`15h ago`） | 自频道右端口经 `128px` 主干走廊连入目标 Bot 左端口的平滑曲线 |
| 跨 Bot `@mention` 协作 | 共享频道内某 Bot 发送 `@` 提及或 `[DISPATCH]`/`[DONE]` 等指令唤醒目标 Bot | `--edge-mention-active`（靛紫 `#7C3AED` / `#A78BFA`，沉寂档降低饱和度） | 实心闭合三角有向箭头（`7×7px`） | `@` 徽标前缀（如 `@ 4m ago`、`@ 2d ago`） | 主机容器内 `48px` 列走廊与 `24px` 行走廊四向正交圆角阶梯线（`getSmoothStepPath`） |
| 跨 Bot `pots wake` / 转发 | 通过 `pots wake --bot` 定时器或 `pots chat` 触发的内部跨 Bot 唤醒委派 | `--edge-wake-active`（青绿 `#0D9488` / `#2DD4BF`） | 实心闭合有向箭头（`7×7px`） | `wake` 微前缀（如 `wake 18m ago`） | 四向正交圆角阶梯线，与同对节点的 `@mention` 边平行错开 `6px` 通道偏移 |
| 异常告警链路 | 渠道未连接、目标 Bot `offline`/`error` 或投递失败的异常边 | `--edge-error`（珊瑚红 `#DC2626` / `#F87171`） | 红色实心闭合箭头 | `!` 告警前缀（如 `! 25m ago`） | 保持原途径几何路径，优先置顶渲染 |

#### 3. 时间胶囊确定性防遮挡与碰撞规避规则
1. **禁区隔离（Hard Exclusion Zones）**：所有 `HostGroupNode` 头部栏（`48px` 高）、`BotCardNode` 卡片本体（`244×104px` 外扩 `4px` 安全边距）与 `ChannelGroupNode` 左列容器均设为胶囊禁放矩形；任何时间胶囊严禁压盖节点卡片标题、正文或主机操作按钮。
2. **走廊安全锚点与高密度归并**：
   - 外部频道边胶囊锚定在 `x ∈ [268px, 380px]` 的 `128px` 纵向主干走廊内（多列主机栈下第 2 列主机关联边锚定在该主机左边界外侧走廊）。在全局未聚焦默认态下，当同一具名频道端点扇出连接 `> 3` 个 Bot 且共享同一广播最新消息时间戳（时间差 `<= 60s`）时，在扇出主干入口归并展示 1 枚主干时间胶囊（如 `5m ago · 8`），具有独立时间戳的端点分支各自独立展示胶囊；点击或悬停任一节点进入聚焦态时，关联边逐条展开独立胶囊。
   - 跨 Bot 协作边胶囊锚定在 `48px` 列走廊或 `24px` 行走廊的最长直线段中点。在全局未聚焦默认态下，成对双向往返边（`A -> B` 与 `B -> A`）共享 1 枚合并胶囊（取两者最新 `lastMessageAt`，标注 `@ ⇄ 5m ago`）；聚焦或悬停时展开各自有向时间与消息计数。
3. **扫线排斥与优先级裁剪**：同一走廊内的候选胶囊按 `聚焦/悬停 > error > active > recent > dormant` 优先级与纵坐标执行一维最小间距排布（`minGapY = 22px`，超偏移阈值时在 `128px` 主干走廊启用左右双微轨交错）；空间仍不足时自动折叠低优先级 `dormant` 常驻胶囊，确保 `1440×900` 与 `1280×800` 亮/暗主题下全程零胶囊重叠。
4. **悬停单边完整详情浮层**：鼠标悬停任意连线或其时间胶囊时，置顶展示完整单边指标浮层，包含：`源节点 → 目标节点`、途径名称（如 `#agent-ops` 或 `@mention`）、相对与绝对最后消息时间（如 `5m ago · 23:33:51`）、近 24 小时消息/唤醒计数及历史累计消息总数。

#### 4. 拓扑底部双分区紧凑图例
左下角图例采用单行双分区紧凑卡片（`1280×800` 下与右下角缩放控件、聚焦摘要条零碰撞）：
- **途径分区**：青蓝实线+折线箭头 `频道消息`、靛紫实线+实心三角箭头+`@` `跨 Bot @提及`、青绿实线+实心箭头 `pots wake`、红色实线 `异常告警`；
- **活跃度分区**：粗实线+流光点 `<=1h 活跃`、标准实线 `1~24h 近期`、细虚线 `>24h 沉寂`、极淡点虚线 `无消息`。

### 5.3 正式版首次接入空态向导（`EmptyClusterGuide`）
当应用**完成首轮集群状态拉取解锁后**，若扫描本机配置的 `$POTS_HOME` 目录均未发现有效 `bots/*/bot.json` 且尚未添加任何 SSH 远端主机时，中央画布渲染正式版首次接入向导卡片（不含任何演示模式入口）：
1. 展示当前已探测的本机 `$POTS_HOME` 路径清单及探测状态（目录是否存在、`gateway.pid` 是否运行）。
2. 提供两项直接操作入口：主按钮 **「配置 `$POTS_HOME` / 添加 SSH 主机」**（直接打开主机管理弹窗）与次按钮 **「重新扫描本机」**。
3. 底部提供精炼的本地初始化提示：展示标准目录约定 `~/.pots/bots/<bot-id>/bot.json` 与终端初始化命令 `pots init`。

### 5.4 启动全局进度显示与界面锁定规格（Electron 与 Web 共用）
应用冷启动或 Web 鉴权登录通过后，首轮多主机集群拓扑与远端 SSH 探测通常耗时数秒。为消除首屏空白、未就绪按钮误触及空态引导页闪烁，桌面端与 Web 端统一执行以下启动门禁体验：
1. **全局进度卡片与阶段反馈**：
   - 首轮拉取期间挂载全屏半透明毛玻璃遮罩与居中进度卡片（宽 `420px`，兼容亮/暗双主题语义 Token 及 `1280×800`、`1440×900` 视口，右上角提供快捷主题切换按钮）；
   - 实时展示原生不确定性进度条、当前执行阶段文案（`校验访问会话` -> `读取运行时配置与本地目录` -> `扫描本地与 SSH 远端主机拓扑（已完成 M/N）` -> `构建拓扑布局`），当首轮拉取超过 `3 秒` 时自动呈现远端 SSH 探测预计耗时说明。
2. **底层界面灰化锁定与原生窗口能力保留**：
   - 首轮未就绪期间对底层主应用容器施加原生 `inert` 属性与灰化降噪样式（降低不透明度并去饱和度），彻底阻断鼠标点击、滚轮滚动与键盘 `Tab` / `Enter` 焦点穿透到底层顶栏、侧栏或画布控件，同时禁止在首轮完成前抢先渲染 `EmptyClusterGuide`；
   - 锁定仅作用于应用内容区，Electron 桌面端原生操作系统标题栏的关闭、最小化、全屏按钮、顶部窗口拖拽安全区及系统级窗口快捷键（`Cmd+W`、`Cmd+M`、`Cmd+Q`、`Alt+F4`）全程保持正常响应。
3. **超时保护、异常重试与零空闲 CPU 回退**：
   - 首轮拉取完成后平滑解除 `inert` 锁定，并将等待遮罩与进度动画组件从 DOM 中彻底卸载，确保稳态运行期零额外动画帧开销，维持前台空闲 CPU `< 5%`、后台 `< 1%` 性能基线；
   - 设定 `20 秒` 首轮启动硬超时：当网络中断、后端服务异常或首轮请求超时时，遮罩切换为明确错误卡片（展示错误码、脱敏错误详情与自动聚焦的 **「重试连接」** 按钮），点击重试立即重新发起首轮同步；若后端接口正常返回快照而单台或全部主机本身存在配置/SSH 采集错误（`collectionStatus === 'error'`），则正常解锁界面并在拓扑画布展示红色主机错误卡片，允许用户直接进入「主机管理」修正配置，杜绝永久死锁。

---

## 6. Bot 详情下钻与受限运维交互规格

### 6.1 视图一：实时 Session（`LiveSession`）
1. **即时运行与阻塞横幅**：展示当前正在发送输入状态的位置与持续时长（`bot_working`），或醒目提示模型限流/配额暂停详情（`holds`）与 `bot.json.error` 配置报错。
2. **上下文水位与当前页缓存效率双卡**：
   - 左卡展示 `used / window` 占用比例、`compactAt` 自动压缩阈值线、推荐 `Turn Page` 参考线（`400k`）与当前页码 `Page #N`；
   - 右卡展示当前页模型请求数、Prompt Cache 综合命中率、基于 `Models.dev`/原生账单计算的本页等效成本（附计费来源说明）及缓存命中率 `< 50%` 的冷请求警示。
3. **多级子 Agent 任务树（活跃 + 历史）**：
   - 提供 `全部 (N)`、`活跃中 (A)`、`历史已结束 (H)` 范围切换（基于 4.3 节修正后的真实状态机统计，已终结历史子 Agent 归入 `历史已结束`）；
   - 按父子层级缩进展示 `childId`、标题、7 态徽章（`running` / `waiting` / `sleeping` / `completed` / `failed` / `aborted` / `stopped`）、模型与 `thinking`、持续耗时、**最后活动/结束相对时间**、累计 Tokens 与等效费用、`brief` 可展开预览、实时工具 `lastOutputLine` 或最终结果/错误摘要，以及 **「查看独立会话 →」** 下钻按钮。
4. **待触发定时器、定时例程与近期唤醒队列**：分别展示 `bot_timers`（`pending` 倒计时）、`bot_routines`（可展开最近 `bot_routine_runs` 执行结果与退出码）及最近 10 条唤醒记录（附一键跳转对应 `Trace` 按钮）。

### 6.2 视图二：会话历史与执行追踪（主会话分页 / 子 Agent 下钻 / `gw_spans` 服务端分页）
顶部分段切换器包含三个子视图：
1. **主会话与分页（`ConversationPageDetail`）**：
   - 顶部按降排列出 `Page #N（当前活跃页）` 至 `Page #1`，支持展开 `Turn Page` 交接口信（`handoffNote`）、`notes.md` 全文及 `pi_submissions` 五态队列；
   - 提供 6 类角色筛选胶囊（`全部`、`用户输入`、`思考`、`工具调用`、`系统/唤醒`、`报错`）与全文搜索框；
   - 每张条目卡展示单步分项 Token 与等效美元费用、可展开零截断思考全文（附一键复制）、完整回复正文，以及统一格式的 `pi-tool` 与 `agy-native` 工具调用卡片（格式化 JSON 入参、退出码、耗时、超 12 行折叠输出与一键复制）。
2. **子 Agent 独立会话下钻（`SubagentSessionDetail`）**：
   - 顶部提供 `← 返回实时 Session`（从实时面板跳入时）与完整祖先路径面包屑（`主会话 #1 / c1 / c3`，点击任意层级自由回退无锁死），支持同树切换其他子 Agent；
   - 头部档案卡展示子 Agent 元数据、起止与最后活动时间、分项 Tokens 与费用、可折叠完整 `brief` 卡与最终 `result` / 红色错误栈卡；下方可切换查看该子 Agent 独立的 `pi_entries` 会话流与关联 `gw_spans` 瀑布图。
3. **7 日 `gw_spans` 追踪（服务端分页 + 多维筛选 + 跨页焦点定位）**：
   - **服务端按页加载**：针对高频运行 Bot 近 7 日数百条 Trace 的真实规模，采用服务端分页（默认每页 `20` 条），不再将全量 Trace 卡片一次性平铺于前端；分段标题显示近 7 日真实总 Trace 数 `7 日 gw_spans 追踪 (total)`。
   - **筛选与分页工具栏**：顶部提供唤醒/链路原因筛选器（附各原因真实计数，支持按 `mention`、`dm`、`relevant`、`timer`、`routine`、`steer`、`judge_no`、`submit`、`inbox` 等过滤）、`仅看错误 (errorTotal)` 快捷开关、关键词搜索框（匹配 `trace_id`、Span 名称、错误文本与属性）以及底部分页导航栏（显示 `共 N 条 · 第 P / M 页`、上一页、页码按钮、下一页）。
   - **跨视图 `traceId` 一次性跨页精准定位**：当从 `实时 Session` 或 `消息与事件流` 点击某条历史记录的 `Trace` 徽章跳入时，服务端自动计算目标 `traceId` 在 7 日记录中的精确所在页码并返回该页列表，前端自动切至对应页并高亮展开目标 Trace 的 Span 瀑布图；一次性 `intentSeq` 消费后立即释放，用户可继续自由点击同页其他 Trace、翻页或修改筛选条件，零状态回跳锁死。
   - **左树右时间轴瀑布图**：点击当前页任一 Trace 摘要项，下方渲染父子缩进 Span 层级树、相对耗时比例条与选中 Span 的格式化 `attributes` JSON、`links` 及 `error` 详情。

### 6.3 视图三：Tokens 消耗统计（`TokenUsageMetric`）
支持在「当前 Bot」与「全局集群」双口径间切换，全部指标均源自各主机真实 SQLite 历史聚合与统一模型定价引擎：
1. **筛选栏**：口径切换、时间窗口切换（`近 24 小时` / `近 7 天` / `近 30 天`）、全局模式下的主机与模型过滤下拉框。
2. **4 张核心指标卡**：总消耗 Tokens（拆解输入与输出）、Prompt Cache 综合命中率（附缓存命中总 Token 量）、等效 API 成本总额（对含 `agy/*` 等订阅通道的模型明确提示「含订阅通道模型（按 Models.dev 目录参考价折算）」）、低缓存命中请求数（`< 50%`）及成本占比。
3. **趋势图、模型分布与明细表**：展示 4 层分项堆叠柱状图（`Cache Read`、`Uncached Input`、`Cache Write`、`Output`）、按模型横向对比条（标注 `API 按量` / `订阅额度` / `本地免费` 与费用来源）及可按列排序、点击跳转 Bot 详情的消耗明细表。

### 6.4 视图四：只读配置（`BotConfigBundle`）
置顶展示只读权限提示横幅、脱敏目录路径（`~/.pots/bots/<id>`）及 `bot.json.error` 红色告警框（存在时）；提供 `bot.json`（结构化卡片与原始 JSON 切换，密钥文件名固定渲染为 `secrets/<file> [secret]`）、`AGENTS.md`、`responsibilities.md`、`notes.md`、`memory/MEMORY.md`（私有记忆与主机共享记忆索引表 + 原文预览）五个只读子标签，仅提供复制按钮，零编辑控件。

### 6.5 视图五：消息与事件流（`InterBotMessage` & `ChannelMessage`）
包含「Bot 间协作消息」（按协作工作流串联有向接力时间线，支持按发送/接收 Bot、频道、`DISPATCH`/`DONE`/`PASS`/`FAIL`/`BLOCKED` 标签与关键词筛选，点击 `Trace` 徽章自动跨 Bot / 跨页定位至对应接收方执行追踪）与「外部频道与原始事件」（展示频道账号状态、`gw_places` 会话位置树与 `wakeFrom` 白名单标识，以及 `gw_messages` / `gw_events` / `gw_outbox` 三态审计流与脱敏 `raw` JSON 展开）。

### 6.6 受限宿主运维交互流
1. **重启单个 Bot**：点击卡片或详情头「重启 Bot」-> 弹出二次确认模态框（列出当前状态、活跃子 Agent 数、挂起定时器数与恢复机制说明）-> 确认后进入 `restarting` 旋转过渡态 -> 宿主完成零改配置平滑重启并验证 `control.sock` 恢复 -> 底部安全区弹出完成 Toast。
2. **主机管理弹窗（本地 `$POTS_HOME` 路径管理、SSH 远端主机接入、重启 Gateway）**：
   - 本地 `$POTS_HOME` 路径区：支持查看、新增、移除多个本地 `$POTS_HOME` 目录并立即重新扫描（无演示模式开关）。
   - 已接入主机列表：展示各主机连接状态、Gateway PID、Pots 版本、Bot 数量，支持「重新扫描」「重启 Gateway」（二次确认）及 SSH 主机「移除主机」（二次确认）。
   - 添加 SSH 远端主机：支持从递归解析的 `~/.ssh/config` 候选列表一键填充或手动输入（仅支持 `SSH Agent` 与私钥文件认证），点击「测试连接」执行 3 步实时探测（SSH 握手认证 -> 远端 Node `>= 24` 与 Gateway 探测 -> 远端 Bot 实例只读扫描），探测通过后一键添加并同步至拓扑画布。

### 6.7 独立 Web / Docker 服务端部署、可选令牌鉴权与 `.ssh:ro` 挂载规格
除本地 Electron 桌面应用外，系统支持以独立 Node HTTP 服务端或 Docker 容器运行，通过浏览器提供同源控制台：
1. **默认端口与同源交付**：服务端内置静态托管前端构建产物、全量业务 HTTP API、`/api/events` SSE 变更推送与 `/api/health` 健康检查端点；默认端口为 `18148`（支持 `POTS_UI_PORT` / `PORT` 与 `POTS_UI_HOST` 覆盖）。浏览器打开时自动启用 HTTP 适配器并按标签页可见性与窗口焦点维持三级节能轮询（活跃 `5s` / 失焦 `30s` / 隐藏暂停）。
2. **可选访问令牌鉴权（`POTS_UI_AUTH_TOKEN`）**：
   - 未设置 `POTS_UI_AUTH_TOKEN` 时：免鉴权直接进入启动加载与工作台（适配受信任本机回环或已配置企业 SSO 的反向代理后方场景）；
   - 设置非空 `POTS_UI_AUTH_TOKEN` 时：全部业务 `/api/*` 与 SSE 路由强制校验会话凭据（未授权统一返回 `401`）；未登录访问 Web 页时在门禁层呈现简洁令牌输入表单，校验通过后建立 `HttpOnly; SameSite=Strict` 会话并自动进入首轮拉取，顶栏右侧提供「退出」按钮销毁服务端会话并清空前端内存数据。
3. **全局只读锁定模式（`POTS_UI_READ_ONLY=1`）**：开启后服务端硬拦截全部配置写入、SSH 主机增删及单 Bot / Gateway 重启请求（返回 `403` `ERR_READ_ONLY`），前端顶栏显示 `只读锁定` 标识并统一禁用对应变更与重启按钮（保留只读刷新与重扫能力）。
4. **Docker 容器化与宿主机 `.ssh:ro` 只读挂载**：
   - 容器镜像内置 Node `>= 24`（原生 `node:sqlite`）与 `openssh-client`；
   - 支持将宿主机 `~/.ssh` 以只读卷（如 `-v ~/.ssh:/mnt/host-ssh:ro`）挂载入容器：系统自动兼容跨平台 UID/权限差异、macOS `UseKeychain` 配置项、`Include` 子配置、`IdentityFile` 路径解析及新连接主机 `known_hosts` 指纹校验，全程零修改宿主机 `.ssh` 目录内任何文件或权限，且展示路径统一折叠为 `~/.ssh/<file>`；
   - 支持挂载持久化配置卷 `POTS_UI_USER_DATA_DIR`（默认 `/data/pots-ui`）及按需只读挂载宿主机 `$POTS_HOME`。

---

## 7. 隔离测试夹具与可证伪验收清单

### 7.1 隔离真实 SQLite 测试与开源截图夹具规范
应用彻底移除内置演示数据集后，所有自动化集成测试、Electron E2E 回归验证及公开文档展示截图（`docs/images/*.png`）均统一通过 `tests/fixtures/` 生成的临时隔离 `$POTS_HOME` 真实文件系统与真实 `bot.sqlite` 数据库驱动，经由正式 Electron 主进程采集链路完整渲染：
1. **零敏感虚构标识**：夹具中的所有主机名、域名、IP、账号与邮箱严格采用 RFC 2606 保留域名（`*.example`、`*.example.org`）、RFC 5737 文档测试网段（`198.51.100.0/24`）及通用工程角色名（如 `coordinator`、`architect`、`backend-worker`、`qa-runner`、`ops-agent`、`oncall-watcher`）。
2. **全场景边界覆盖**：多目录/多主机节点、6 类外部平台具名端点、覆盖 `<= 1h`（活跃实线流光）/ `1h~24h`（近期静态实线）/ `> 24h`（沉寂虚线）/ `idle`（零消息长点虚线）全部 4 档活跃度的外部频道与跨 Bot `@mention` / `pots wake` 连线、单 Bot 超过 `35` 条跨多页的 `gw_spans` 记录、原生 `cost = 0` 的多级前缀前沿模型样本，以及同时包含活跃态（`running`/`waiting`）与历史终态（`completed`/`failed`/`aborted`/`stopped`）的多级嵌套子 Agent 树。

### 7.2 可证伪验收标准清单

| 验收编号 | 验收维度 | 可证伪判定准则 | 证据要求 |
| :--- | :--- | :--- | :--- |
| AC-01 | 类型检查、生产构建与打包产物同步 | `npm run typecheck`、`npm run build`、`npm run pack` 全部退出码为 `0`；打包后的桌面应用包加载最新编译产物，启动与全流程交互零 `console.error` 与 `pageerror` | 构建打包日志与静态审查 `[PASS]` |
| AC-02 | 演示模式彻底清零与正式空态向导 | `src/renderer/data/` 模拟数据目录、`MockPotsHostAdapter`、`CompositePotsHostAdapter`、`DataSourceMode`、`POTS_UI_MODE` 及顶栏/主机管理/空态页中的所有演示模式开关彻底移除；指向空 `$POTS_HOME` 启动时准确渲染正式版首次接入向导卡片 | 代码静态检索 0 残留 + 空态页真实截图 |
| AC-03 | 模型定价同步、缓存、兜底与非零计费 | 主进程支持异步同步 `Models.dev` 并原子持久化 `userData/models-dev-cache.json`（启动零阻塞，离线自动回退内置兜底表）；对 `agy/gemini-4-neon`、`agy/gemini-4-carbon`、`agy/gemini-4-hydrogen`、`agy/claude-opus-5-5`、`magpie/google/models/*`、`google-decisions/gemini-decision-1` 等原生 `cost=0` 且有 Token 消耗的记录，在 Bot 概览、实时页、会话单步、子 Agent、Trace 与全局 Tokens 看板中均准确计算非 `$0.00` 等效费用，且本机与 SSH 口径一致 | 集成测试断言 + 真实集群与夹具 Tokens 看板截图 |
| AC-04 | 7 日 `gw_spans` 服务端分页与跨视图定位 | 单 Bot 拥有数百条 Trace 时，`7 日 gw_spans 追踪` 默认按每页 `20` 条服务端分页加载，显示真实总数、错误数与原因分布；支持翻页、仅看错误、按原因筛选与关键词检索；从实时面板或消息流点击历史 `Trace` 徽章可自动跨页定位并高亮对应瀑布图，定位后翻页与切换其他 Trace 零锁死 | 分页交互 E2E 测试 + 第 1 页/第 2 页/筛选态真实截图 |
| AC-05 | 子 Agent 真实状态机零误判 | 网关已终结的全部历史子 Agent 100% 准确归类为 `completed` / `failed` / `aborted` / `stopped` 并展示结束/最后活动相对时间，零误判为 `running`；正在执行或等待下级的真实活跃子 Agent 准确归类为 `running` / `waiting` / `sleeping` | 本机真实集群核验（历史子 Agent 活跃数为 0）+ 多态夹具截图 |
| AC-06 | 拓扑连线活跃度 4 档与 `@mention` 视觉解耦 | 连线按真实 `lastMessageAt` 准确呈现 `<= 1h`（实线+流光动效+活跃时间胶囊）、`1h~24h`（静态实线+中性时间胶囊）、`> 24h`（柔和虚线+弱化时间胶囊）、`无消息`（极淡点虚线无常驻胶囊）；跨 Bot `@mention` 在 24h 内采用靛紫实线+方向箭头+`@` 徽标胶囊，不再与沉寂虚线混淆；底部双分区图例语义清晰 | 亮/暗双主题拓扑全局与局部放大截图 |
| AC-07 | 时间胶囊零遮挡与双分辨率适配 | 在 `1440×900` 与 `1280×800` 亮/暗双主题下，走廊时间胶囊之间零重叠，零压盖 `HostHeader` 与 `BotCard` 文字；悬停或聚焦任意节点/单边时无损展示关联边时间胶囊与精确消息统计浮层 | `1440×900` 与 `1280×800` 双主题拓扑与悬停聚焦截图 |
| AC-08 | 受限运维闭环与生产保护锁 | 在 `POTS_UI_PROTECT_REAL_HOME=1` 下对本机真实 `~/.pots` 发起重启被主进程 `ERR_PROTECTED_PRODUCTION_HOME` 100% 拦截；在隔离临时夹具 `$POTS_HOME` 中真实执行「重启 Bot」与「重启 Gateway」全链路成功且 `bot.json` 零修改 | 集成测试 + 隔离夹具重启前后截图 |
| AC-09 | 双层 `[secret]` 脱敏与公开仓库零泄漏 | `$POTS_HOME/secrets/` 与 `.ssh` 私钥零业务字节读取；所有公开文档（`README*.md`、`docs/prd/`、`docs/rfc/`、`docs/images/*.png`）与受追踪源码中零个人主目录路径、零私人主机名、零真实账号/频道 ID、零密钥残留；打包产物 `app.asar` 不含本地隐藏工作目录、`tests/`、`docs/`、`secrets/`、`dist-server/` | 防泄漏正则全量扫描 0 命中 + `app.asar` 清单核验 + 截图逐张核验 |
| AC-10 | 启动全局进度锁定、防穿透与失败重试 | 在注入受控启动延迟（2~3 秒）场景下，Electron 端与 Web 服务端启动后均立即展示全局加载进度遮罩并使底层工作台呈 `inert` 灰化禁用态，期间鼠标点击与键盘 `Tab`/`Enter` 零穿透、不闪烁 `EmptyClusterGuide`，Electron 原生窗口关闭与最小化正常可用；数据返回后遮罩从 DOM 彻底卸载且空闲 CPU 不回退；首轮拉取异常或超时后遮罩转为错误卡片与「重试连接」按钮，点击重试可恢复进入正常拓扑视图 | 受控延迟/故障注入 Electron E2E 与 Web E2E 测试 + 亮/暗双主题锁定态与错误重试截图 |
| AC-11 | 独立 Node HTTP 服务端、可选鉴权与只读锁 | `npm run build:server` 与独立 Node HTTP 服务端启动成功，`/api/health`、`/api/events` SSE 与全量 `PotsHostAdapter` 对应 HTTP 路由返回与 Electron IPC 一致的领域结构；完整覆盖 `POTS_UI_AUTH_TOKEN` 免鉴权与强制鉴权（未授权 `401`、登录 Cookie、`Bearer` 头、退出吊销）、`POTS_UI_READ_ONLY=1`（变更与重启路由 `403` `ERR_READ_ONLY` + 前端控件禁用）、`POTS_UI_PROTECT_REAL_HOME=1` 及错误出口脱敏 | 自动化集成测试 100% 通过 + Web 令牌登录门禁与只读锁定态截图 |
| AC-12 | 真实 Docker 镜像构建、`.ssh:ro` 挂载与容器 E2E | `docker build` 真实构建多阶段镜像成功；容器以只读卷挂载隔离 `.ssh:ro`（含 `Include`、`IdentityFile` 与跨平台配置项）及夹具数据正常启动，正确解析 SSH 候选主机与连接采集，且宿主机/夹具 `.ssh` 目录内全部文件的权限、`mtime` 与内容 100% 零修改；浏览器访问容器 Web UI 完成 `1440×900` 与 `1280×800` 亮/暗双主题 UserTest 与 FuzzTest，零控制台错误、零布局重叠截断 | `docker build` / 容器运行日志 + 夹具 `.ssh` 不变性断言 + 容器浏览器 E2E 全套过程截图 |

# pots-ui

[English](README.md) | **简体中文**

[![Electron](https://img.shields.io/badge/Electron-45-47848F?logo=electron)](package.json)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D24-339933?logo=nodedotjs)](package.json)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.x-3178C6?logo=typescript)](tsconfig.json)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)

`pots-ui` 是面向 [Pots（`pi-durable-bot`）](https://github.com/Crokily/pi-durable-bot) 的多主机多 Bot 可观测性与受限宿主运维控制台，同时支持 Electron 桌面端与独立 Node.js / Docker Web 服务端两种形态。应用以只读方式直连扫描本机 `$POTS_HOME` 与 SSH 远端主机，提供活跃度分级的多主机展开式频道拓扑、主会话深度检视、7 态多级子 Agent 树下钻、7 日 `gw_spans` 服务端分页追踪及 `Models.dev` 等效模型费用分析，并在不修改 Bot 配置文件、不读取密钥明文的前提下提供受限重启能力。

---

## 界面展示

### 多主机展开式频道拓扑（亮色主题）
左侧按平台分组展开具名外部频道端点（Discord、Slack、Feishu、Telegram、WeChat、Email），右侧按主机栈排布 Bot 节点。连线将「时间活跃度（`<=1h` 实线流光、`1~24h` 静态实线、`>24h` 沉寂虚线、`无消息` 极淡点虚线）」与「途径类型（频道消息青蓝、跨 Bot `@mention` 靛紫实心箭头、`pots wake` 青绿、异常告警红）」正交解耦，并在走廊空白区展示零遮挡相对时间胶囊。

![多主机拓扑亮色主题](docs/images/topology-light.png)

### 多主机拓扑（暗色主题）
基于统一语义色板实现的暗色主题，配备双分区紧凑图例、亮暗即时切换与后台无打断增量刷新。

![多主机拓扑暗色主题](docs/images/topology-dark.png)

### 实时 Session 与多级子 Agent 树
集中展示上下文窗口水位、当前页 Prompt Cache 命中率与等效费用、活跃与历史 7 态多级子 Agent 任务树（`running`、`waiting`、`sleeping`、`completed`、`failed`、`aborted`、`stopped` 及最后活动相对时间）、待触发定时器（`bot_timers`）、定时例程（`bot_routines`）及近期唤醒队列。

![实时 Session 与子 Agent 树](docs/images/live-session-subagents.png)

### 子 Agent 独立会话下钻与 7 日分页执行追踪
支持点击任意活跃或历史子 Agent 查看祖先路径面包屑、完整任务指令（`brief`）、返回结果或红色错误栈、独立 `pi_entries` 会话流以及关联 `gw_spans` 瀑布图；主追踪视图支持 7 日 `gw_spans` 服务端两阶段分页（默认每页 20 条）、按原因/仅看错误/关键词检索以及跨 Bot 跨页精准定位。

![子 Agent 下钻与追踪](docs/images/subagent-drilldown-trace.png)

### 主会话历史与双源工具调用明细
按 `Turn Page`（`pi.reset`）切分历史分页并展示 `notes.md` 交接说明与 `pi_submissions` 五态队列；支持 6 项角色筛选与关键词检索，统一呈现 `pi-tool` 与 `[agy]` 原生工具的格式化 JSON 入参、可展开长输出、退出码、耗时及单步 Token 分项与等效费用。

![主会话历史与工具调用](docs/images/conversation-history-tools.png)

### Tokens 消耗、Prompt Cache 与 Models.dev 费用分析
支持单 Bot 与全局集群双视角切换，基于各主机真实 SQLite 聚合与 `Models.dev` 动态目录缓存/离线兜底单价表，按 `24h`、`7d`、`30d` 统计未缓存输入、缓存读取、缓存写入、输出 Tokens、等效成本与计费口径及低缓存命中异常请求。

![Tokens 消耗与缓存分析](docs/images/tokens-analytics.png)

### 主机管理与 SSH 零插件探测
管理多个本机 `$POTS_HOME` 扫描路径、递归解析 `~/.ssh/config`（含 `Include` 指令）并执行 3 步 SSH 连通与环境探测。

![SSH 主机管理弹窗](docs/images/ssh-host-manager.png)

---

## 核心特性与权限边界

### 核心能力
- **开箱直连真实集群**：启动后直接以只读方式扫描本机配置的 `$POTS_HOME`（默认 `~/.pots`）与已持久化 SSH 远端主机；本机尚未部署 Bot 且未配置 SSH 主机时，展示结构化首次接入向导，提供路径探测状态、`pots init` / `pots start` 指引以及重新扫描与主机配置入口。
- **活跃度分级与正交途径拓扑**：彻底解耦连线时间活跃度（`<=1h` 活跃实线流光 / `1~24h` 近期静态实线 / `>24h` 沉寂虚线 / `无消息` 极淡点虚线）与途径类型（外部频道 / 跨 Bot `@mention` / `pots wake` / 异常告警），并通过确定性走廊防遮挡算法排布相对时间胶囊，悬停或聚焦时无损展开单边完整统计。
- **`Models.dev` 模型定价同步与离线兜底**：主进程后台异步拉取 `Models.dev` 原厂单价并原子缓存至 `<userData>/models-dev-cache.json`（24 小时 TTL、启动零阻塞、失败静默降级至内置离线兜底单价表），自动剥离多级路由前缀与日期/版本变体并计算长上下文阶梯单价，本机与 SSH 远端主机共用统一计费口径。
- **7 日 `gw_spans` 服务端分页与跨页定位**：在 SQLite 只读事务内按 `trace_id` 两阶段聚合与分页（每页 20 条），提供精确总条数、错误计数、原因分布、仅看错误与关键词过滤，支持从实时面板或跨 Bot 消息流一键跨 Bot / 跨页定位目标 Trace 且零回跳锁死。
- **主会话深度检视与 7 态子 Agent 状态机**：按 `pi.reset` 自动切分 `Turn Page` 分页，统一解析 `pi-tool` 与 `[agy]` 原生工具调用；重放 `bot.children` 的 7 类 Chord Delta 增量帧并结合 `control.sock /children` 与 `pi_tasks` / `pi_submissions` 持久化证据精确判定 7 态状态与最后活动时间。
- **只读配置与消息事件流**：只读检视 `bot.json`、`bot.json.error`、`AGENTS.md`、`responsibilities.md`、`notes.md`、`MEMORY.md`，以及跨 Bot 协同消息与各频道原始事件唤醒判定（`mention`、`dm`、`relevant`、`judge_no`、`unlisted`、`steer`）。

### 严格权限边界
| 维度 | 允许范围 | 明确排除 |
| :--- | :--- | :--- |
| 只读观测 | 只读访问 `control.sock`（`GET /status`、`GET /context`、`GET /children`）、`bot.sqlite` 与 Bot 的 JSON/Markdown 配置文件 | 创建或删除 Bot；编辑 `bot.json`、`AGENTS.md`、`responsibilities.md`、`notes.md` 或 `memory/` 文件 |
| 受限运维 | 重启单个 Bot（不改动 `bot.json`）、重启主机 Gateway、扫描本机 `$POTS_HOME`、添加/测试/移除 SSH 远端主机 | 发送业务聊天消息；增删 `pots wake` 定时器或 `pots routine` 例程 |
| 密钥安全 | 仅通过 `fs.statSync` 探测凭据文件是否存在，界面统一渲染为 `secrets/<文件名> [secret]` | 读取 `$POTS_HOME/secrets/` 目录内任何字节，或采集、保存明文 SSH 密码 |

---

## 架构原理

- **本机零原生编译依赖只读 SQLite**：依托 Electron 45 内置 Node.js `>= 24` 标准库 `node:sqlite`（`DatabaseSync`），单次查询均以 `{ readOnly: true, timeout: 3000 }` 打开短生命周期事务快照并在 `finally` 中立即关闭，避免持有 WAL 读帧阻塞 Gateway checkpoint。
- **零远端插件 SSH 采集协议**：通过 `child_process.spawn` 调用本机 `/usr/bin/ssh` 参数数组（开启 `BatchMode=yes` 并对主机名、用户名、端口与路径执行严格白名单校验，阻断参数注入与路径穿越），通过标准输入向远端 `node >= 24` 传入一次性只读采集脚本（内联共享定价核并注入最新目录快照），不在远端磁盘写入任何插件或临时文件。
- **双层 `[secret]` 脱敏机制**：严禁打开 `$POTS_HOME/secrets/` 文件；所有跨进程与远端返回载荷均经过键名正则与高熵凭据模式（`sk-*`、`xox*-*`、`ghp_*`、`AIza*`、`Bearer`、PEM 私钥块）掩码，并将本机主目录前缀规范化为 `~`。
- **Electron 桌面端与独立 Web 服务端双运行时**：共享同一纯 Node 核心后端服务（`PotsBackendService`）。桌面端强制 `contextIsolation: true`、`nodeIntegration: false`、`sandbox: true` 与 `connect-src 'none'`；Web 服务端基于 Node `>= 24` 原生 `node:http` + SSE（`GET /api/events`）实现，零额外运行时 npm 依赖，支持可选 `POTS_UI_AUTH_TOKEN` 令牌鉴权（`SHA-256` + `timingSafeEqual`、`HttpOnly; SameSite=Strict` Cookie 或 `Bearer` 请求头）与 `POTS_UI_READ_ONLY=1` 只读锁定；在 `POTS_UI_PROTECT_REAL_HOME=1` 或 `POTS_UI_TEST_MODE=1` 下，硬拦截针对默认 `~/.pots` 的重启操作（`ERR_PROTECTED_PRODUCTION_HOME`）。
- **非破坏只读 `.ssh` 运行时沙箱**：在 Docker 等以只读方式挂载 `POTS_UI_SSH_DIR` 的场景下，`pots-ui` 将配置与密钥文件以内核态拷贝投影至 `os.tmpdir()` 下进程专属 `0700`/`0600` 临时沙箱，自动注入 `IgnoreUnknown UseKeychain,AddKeysToAgent`、重写宿主机 `.ssh` 路径、维护可写临时 `known_hosts`（默认 `StrictHostKeyChecking=accept-new`），对外展示路径统一折叠为 `~/.ssh/<文件>`，进程退出自动销毁且绝不修改宿主机源目录。

详细设计文档：
- 产品需求文档：[`docs/prd/pots-ui-prd.md`](docs/prd/pots-ui-prd.md)
- Electron 技术架构与 IPC 契约文档：[`docs/rfc/pots-ui-electron-rfc.md`](docs/rfc/pots-ui-electron-rfc.md)
- 启动锁定与独立 Node / Docker 服务端架构文档：[`docs/rfc/pots-ui-server-and-startup-gate-rfc.md`](docs/rfc/pots-ui-server-and-startup-gate-rfc.md)

---

## 环境要求与快速上手

### 环境要求
- **本机**：
  - Node.js `>= 24.0.0`（集成测试与 Electron 45 均使用标准库 `node:sqlite`）
  - macOS arm64 / x64 或 Linux，具备系统 `/usr/bin/ssh`
  - 可选：已在 `~/.pots` 初始化并运行的 [Pots（`pi-durable-bot`）](https://github.com/Crokily/pi-durable-bot)
- **SSH 远端主机**（可选）：
  - 具备 POSIX `sh` 与 Node.js `>= 24`（可通过 `<potsHome>/bin/pots` 或常见路径定位）
  - 已配置公钥免密认证（`ssh-agent` 或私钥文件，不支持明文密码登录）

### 安装与开发运行

```bash
# 安装依赖
npm install

# 启动开发环境（Vite 渲染服务固定监听 127.0.0.1:18140 并拉起 Electron 窗口）
npm run dev
```

### 构建、测试与打包

```bash
# 主进程、服务端与渲染进程静态类型检查
npm run typecheck

# 生产构建（编译主进程 ESM、独立服务端 ESM、沙箱安全 CJS Preload、Vite 渲染产物）
npm run build

# 启动独立 Node HTTP Web 服务端（默认监听 http://127.0.0.1:18148）
npm run start:server

# 运行自动化集成测试（Vitest + 隔离临时 $POTS_HOME 真实 SQLite 夹具）
npm run test:integration

# 运行真实 Electron 窗口用户点击 E2E 测试（Playwright _electron）
npm run test:e2e

# 打包桌面应用产物至 release/（macOS 默认使用 ad-hoc 签名）
npm run pack
```

### 独立 Node 服务端与 Docker 容器部署

无需桌面环境即可在任意 Linux / macOS 服务器或容器中部署 `pots-ui` Web 控制台：

```bash
# 使用 Docker Compose 构建并启动（默认只读挂载宿主机 ~/.ssh）
POTS_UI_AUTH_TOKEN="replace-with-strong-token" docker compose up -d --build

# 可选：启用全局只读锁定模式（禁止配置修改与 Bot / Gateway 重启）
POTS_UI_AUTH_TOKEN="replace-with-strong-token" POTS_UI_READ_ONLY=1 docker compose up -d
```

或直接构建并运行多阶段 Docker 镜像：

```bash
docker build -t pots-ui:latest .
docker run -d --name pots-ui \
  --security-opt no-new-privileges:true \
  -p 18148:18148 \
  -e POTS_UI_AUTH_TOKEN="replace-with-strong-token" \
  -e POTS_UI_READ_ONLY=0 \
  -v "${HOME}/.ssh:/mnt/host-ssh:ro" \
  -v pots-ui-data:/data/pots-ui \
  pots-ui:latest
```

- **宿主机 `.ssh:ro` 只读挂载安全边界**：宿主机 `.ssh` 目录以只读卷挂载至 `/mnt/host-ssh:ro`。`pots-ui` 不会修改源目录权限或文件，也不会将私钥写入 `/data/pots-ui` 持久化卷；仅在 `/tmp` 创建进程专属 `0700`/`0600` 运行时沙箱并在退出时自动清理。
- **健康检查**：`GET /api/health` 返回 `{ "ok": true, "status": "healthy", "authRequired": ..., "readOnly": ... }`，不包含主机名或本地路径信息。

### 常用环境变量

| 环境变量 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `POTS_UI_HOST` | `127.0.0.1`（容器 `0.0.0.0`） | HTTP 服务端绑定监听地址 |
| `POTS_UI_PORT` / `PORT` | `18148` | HTTP 服务端监听端口（`POTS_UI_PORT` 优先于 `PORT`） |
| `POTS_UI_AUTH_TOKEN` | 未设置 | 设置非空字符串后开启 Web 登录门禁与全量 `/api/*` 鉴权（Cookie 或 `Bearer`） |
| `POTS_UI_READ_ONLY` | `0` | 设为 `1` 时禁止配置修改、SSH 主机增删/测试及 Bot / Gateway 重启（`403 ERR_READ_ONLY`） |
| `POTS_UI_LOCAL_HOMES` | 未设置（回退 `$POTS_HOME` 或 `~/.pots`） | 覆盖本机扫描的 `$POTS_HOME` 目录列表（支持 JSON 数组或路径分隔符） |
| `POTS_UI_USER_DATA_DIR` | Electron `userData` / `~/.pots-ui-server` / `/data/pots-ui` | 覆盖配置与定价缓存目录 |
| `POTS_UI_SSH_DIR` | 未设置（回退 `~/.ssh`） | 外部挂载 `.ssh` 目录路径（容器默认 `/mnt/host-ssh`），自动启用只读沙箱 |
| `POTS_UI_SSH_CONFIG_PATH` | `<sshDir>/config` | 覆盖 OpenSSH 配置文件路径 |
| `POTS_UI_SSH_STRICT_HOST_KEY_CHECKING` | `accept-new` | OpenSSH `StrictHostKeyChecking` 策略（`accept-new` / `yes` / `no`） |
| `POTS_UI_PROTECT_REAL_HOME` | `0` | 设为 `1` 时拦截针对默认本机 `~/.pots` 的重启操作 |
| `POTS_UI_MODELS_DEV_URL` | `https://models.dev/api.json` | 覆盖 `Models.dev` v1 定价目录请求地址 |
| `POTS_UI_MODELS_DEV_V2_URL` | 内置默认地址 | 覆盖 `Models.dev` v2 决策分类器定价目录地址 |
| `POTS_UI_DISABLE_REMOTE_PRICING` | `0` | 设为 `1` 时禁用外网 `Models.dev` 同步，仅使用本地缓存与内置离线兜底单价表 |

---

## 故障排查

- **启动后未发现本机 Bot**：确认 `~/.pots/bots/<id>/bot.json` 存在，或在终端运行 `pots init && pots start` 初始化实例，也可在「主机管理」中添加自定义 `$POTS_HOME` 目录或 SSH 远端主机。
- **SSH 探测在第 2 步失败（`ERR_SSH_REMOTE_NODE`）**：请确认远端主机已安装 Node.js `>= 24`，并位于 `<potsHome>/bin/pots` 所指向路径或常见目录（`/opt/homebrew/bin/node`、`/usr/local/bin/node`、`~/.nvm`、`~/.fnm`、`~/.volta`）。
- **Gateway 运行正常但 Bot 显示离线**：排查对应 Bot 的 `control.sock` 是否响应。当 Bot 目录路径接近 macOS Unix 套接字 104 字节上限时，`pots-ui` 会自动按与 `pi-durable-bot` 相同的 SHA-256 哈希算法解析系统临时目录中的回退套接字路径。
- **离线环境模型计费**：无外网连接时应用冷启动零阻塞，自动优先使用 `<userData>/models-dev-cache.json` 本地缓存，缓存不存在时平滑降级至内置原厂离线兜底单价表。
- **macOS 打包签名说明**：`npm run pack` 在 `electron-builder.yml` 中默认配置 `identity: "-"`（ad-hoc 签名），无需 Apple Developer 付费证书即可在本地构建并验证 `.app` 产物。

---

## 开源协议

本项目基于 [MIT License](LICENSE) 开源。

# pots-ui

**English** | [简体中文](README.zh-CN.md)

[![Electron](https://img.shields.io/badge/Electron-45-47848F?logo=electron)](package.json)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D24-339933?logo=nodedotjs)](package.json)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.x-3178C6?logo=typescript)](tsconfig.json)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)

`pots-ui` is an Electron desktop observability console and restricted host operations client for multi-host [Pots (`pi-durable-bot`)](https://github.com/Crokily/pi-durable-bot) bot fleets. It scans local `$POTS_HOME` directories and remote SSH hosts in read-only mode, visualizes expanded channel-to-bot and inter-bot topologies, inspects deep conversation turns and multi-level subagent trees, and provides scoped restart controls without editing bot definitions or reading secret files.

---

## Visual Showcase

### Multi-Host Expanded Channel Topology (Light)
Displays named external channel endpoints (Discord, Slack, Feishu, Telegram, WeChat, Email) grouped on the left and multi-host bot stacks on the right, with orthogonal corridor routing and health filter counters in the top bar.

![Multi-Host Topology Light](docs/images/topology-light.png)

### Multi-Host Topology (Dark)
Full semantic dark palette with persistent theme state and non-intrusive background refresh.

![Multi-Host Topology Dark](docs/images/topology-dark.png)

### Live Session & Multi-Level Subagent Tree
Tracks context window utilization, current-page prompt cache efficiency, active and historical multi-level subagent trees (`pi_tasks` / `bot.children`), pending `bot_timers`, `bot_routines`, and recent wakes.

![Live Session & Subagents](docs/images/live-session-subagents.png)

### Subagent Drill-Down & Execution Trace
Inspects any active or historical child agent with ancestor breadcrumbs, full `brief` and `result` / error stack cards, independent `pi_entries` conversation stream, and linked `gw_spans` trace waterfall.

![Subagent Drill-Down & Trace](docs/images/subagent-drilldown-trace.png)

### Deep Conversation History & Dual-Source Tool Calls
Paginates `Turn Page` history (`notes.md` handoffs and `pi_submissions` queue), filters entries across 6 categories with full-text search, and renders full reasoning blocks alongside formatted JSON inputs and expandable outputs for both `pi-tool` and `agy-native` executions.

![Conversation History & Tool Calls](docs/images/conversation-history-tools.png)

### Token Usage & Prompt Cache Analytics
Aggregates uncached input, cache read, cache write, output tokens, equivalent USD cost, and low-cache-hit outliers at both per-bot and cluster-wide granularity across `24h`, `7d`, and `30d` windows.

![Tokens Analytics](docs/images/tokens-analytics.png)

### Host Manager, Data Source Switch & SSH Discovery
Switches between real cluster scanning and 100% redacted Demo Mode, manages multiple local `$POTS_HOME` paths, parses `~/.ssh/config` (including `Include` directives), and runs 3-step zero-plugin SSH probes.

![SSH Host Manager](docs/images/ssh-host-manager.png)

---

## Core Features & Permission Boundaries

### Capabilities
- **Real Data First with Built-In Demo Mode**: Launches in `real` mode by default to scan local `~/.pots` and persisted SSH hosts. When no local bots are present, an empty-state guide offers local rescan, custom `$POTS_HOME` / SSH configuration, and one-click switch to an isolated, fully redacted Demo Mode.
- **Expanded Multi-Host Topology**: Renders named channel endpoints, host groups, bot health badges, and directed inter-bot collaboration edges (`shared-channel-mention`, `pots-wake`, `pots-chat-relay`) with hover preview and focus-mode dimming.
- **Deep Main Conversation Inspector**: Splits `conversation_id = 1` by `pi.reset` (`Turn Page`), exposes `handoffNote`, `notes.md`, and `pi_submissions` statuses (`queued`, `running`, `completed`, `failed`, `aborted`), and unifies `pi-tool` and `[agy]` native tool records with one-click copy.
- **Multi-Level Subagent Tree & Drill-Down**: Replays Chord Delta revisions on `bot.children` and joins `pi_conversations`, `pi_tasks`, `pi_entries`, and `gw_spans` to display arbitrary-depth active and historical child trees with independent session and trace inspection.
- **Read-Only Configuration & Message Streams**: Inspects `bot.json`, `bot.json.error`, `AGENTS.md`, `responsibilities.md`, `notes.md`, `MEMORY.md`, cross-bot dispatches, and per-channel event streams with wake decisions (`mention`, `dm`, `relevant`, `judge_no`, `unlisted`, `steer`).

### Strict Permission Boundaries
| Scope | Permitted | Explicitly Excluded |
| :--- | :--- | :--- |
| Observation | Read-only access to `control.sock` (`GET /status`, `GET /context`, `GET /children`), `bot.sqlite`, and bot Markdown/JSON files | Creating or deleting bots; editing `bot.json`, `AGENTS.md`, `responsibilities.md`, `notes.md`, or `memory/` |
| Operations | Restart single bot (config-preserving directory toggle), restart host Gateway, rescan local `$POTS_HOME`, add/test/remove SSH hosts | Sending chat messages; adding or deleting `pots wake` timers or `pots routine` jobs |
| Secrets | File existence check (`fs.statSync`) rendered as `secrets/<file> [secret]` | Reading any byte under `$POTS_HOME/secrets/` or storing plaintext SSH passwords |

---

## Architecture

- **Zero-Native-Addon Read-Only SQLite**: Uses Node.js `>= 24` built-in `node:sqlite` (`DatabaseSync`) inside Electron 45. Every snapshot opens a short-lived `{ readOnly: true, timeout: 3000 }` transaction and closes immediately in `finally` to avoid blocking Gateway WAL checkpoints.
- **Zero-Plugin SSH Collection**: Invokes system `/usr/bin/ssh` using an argument array (`BatchMode=yes`, strict allowlist validation against option injection and path traversal) and pipes an ephemeral read-only probe script to the remote host's Node.js `>= 24` binary. No daemon or file is installed on remote hosts.
- **Dual-Layer Redaction (`[secret]`)**: Never opens files in `$POTS_HOME/secrets/`. All outbound payloads pass through structured key-name and credential-pattern masking (`sk-*`, `xox*-*`, `ghp_*`, `AIza*`, `Bearer`, PEM blocks) and replace the local home prefix with `~`.
- **Electron Process Isolation & Production Guard**: Enforces `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, strict CSP, and blocked external navigation. Under `POTS_UI_PROTECT_REAL_HOME=1` or `POTS_UI_TEST_MODE=1`, restart operations targeting the default local `~/.pots` are rejected at the main-process boundary (`ERR_PROTECTED_PRODUCTION_HOME`).

Detailed specifications:
- Product Requirements: [`docs/prd/pots-ui-prd.md`](docs/prd/pots-ui-prd.md)
- Technical Architecture & IPC RFC: [`docs/rfc/pots-ui-electron-rfc.md`](docs/rfc/pots-ui-electron-rfc.md)

---

## Requirements & Getting Started

### Prerequisites
- **Local Machine**:
  - Node.js `>= 24.0.0` (built-in `node:sqlite` required for integration tests and Electron 45 alignment)
  - macOS arm64 / x64 or Linux with system `/usr/bin/ssh`
  - Optional: local [Pots (`pi-durable-bot`)](https://github.com/Crokily/pi-durable-bot) installation under `~/.pots`
- **Remote SSH Targets** (optional):
  - POSIX `sh` and Node.js `>= 24` accessible via `<potsHome>/bin/pots` or standard paths
  - Key-based authentication (`ssh-agent` or `IdentityFile`; plaintext password auth is not used)

### Install & Run

```bash
# Install dependencies
npm install

# Launch Electron desktop app in development mode (Vite on 127.0.0.1:18140)
npm run dev
```

### Build, Test & Package

```bash
# Static TypeScript type checking (main + renderer)
npm run typecheck

# Production build (main ESM, bundled sandbox-safe CJS preload, Vite renderer)
npm run build

# Automated integration tests (Vitest + isolated temporary $POTS_HOME fixtures)
npm run test:integration

# Real Electron desktop click E2E tests (Playwright _electron)
npm run test:e2e

# Package desktop application bundle into release/ (macOS ad-hoc signed by default)
npm run pack
```

### Runtime Environment Variables

| Variable | Description |
| :--- | :--- |
| `POTS_UI_MODE` | Override initial data source mode (`real` or `demo`) |
| `POTS_UI_LOCAL_HOMES` | Override local `$POTS_HOME` paths (JSON array or path-delimiter separated list) |
| `POTS_UI_USER_DATA_DIR` | Override configuration persistence directory (`pots-ui-config.json`, `ssh-hosts.json`) |
| `POTS_UI_SSH_CONFIG_PATH` | Override OpenSSH config path (default `~/.ssh/config`) |
| `POTS_UI_PROTECT_REAL_HOME` | Set to `1` to block `restartBot` and `restartHostGateway` against default `~/.pots` |

---

## Troubleshooting

- **No bots discovered on startup**: Verify that `~/.pots/bots/<id>/bot.json` exists or add a custom `$POTS_HOME` path in **Host Manager**. To explore the interface without a local installation, click **Enter Demo Mode** from the empty-state guide.
- **SSH test fails at step 2 (`ERR_SSH_REMOTE_NODE`)**: Ensure the remote host has Node.js `>= 24` installed (either referenced by `<potsHome>/bin/pots` or in standard paths such as `/opt/homebrew/bin/node`, `/usr/local/bin/node`, `~/.nvm`, `~/.fnm`, or `~/.volta`).
- **Bot shows offline while Gateway is running**: Check whether `control.sock` is reachable. When the bot directory path approaches macOS's 104-byte Unix socket limit, `pots-ui` automatically resolves the fallback socket path in the system temporary directory using the same SHA-256 hash rule as `pi-durable-bot`.
- **macOS packaging code signature**: `npm run pack` defaults to ad-hoc signing (`identity: "-"` in `electron-builder.yml`) so local builds run without an Apple Developer certificate.

---

## License

Licensed under the [MIT License](LICENSE).

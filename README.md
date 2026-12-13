# pots-ui

**English** | [简体中文](README.zh-CN.md)

[![Electron](https://img.shields.io/badge/Electron-45-47848F?logo=electron)](package.json)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D24-339933?logo=nodedotjs)](package.json)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.x-3178C6?logo=typescript)](tsconfig.json)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)

`pots-ui` is an observability console and restricted host operations client for multi-host [Pots (`pi-durable-bot`)](https://github.com/Crokily/pi-durable-bot) bot fleets, available as both an Electron desktop application and a standalone Node.js / Docker web server. It directly scans local `$POTS_HOME` directories and remote SSH hosts in read-only mode, visualizes expanded channel-to-bot and inter-bot topologies with activity-tiered edges, inspects deep conversation turns, 7-state multi-level subagent trees, paginated 7-day `gw_spans` traces, and `Models.dev`-backed equivalent token cost analytics, and provides scoped restart controls without editing bot definitions or reading secret files.

---

## Visual Showcase

### Multi-Host Expanded Channel Topology (Light)
Displays named external channel endpoints (Discord, Slack, Feishu, Telegram, WeChat, Email) grouped on the left and multi-host bot stacks on the right. Edges orthogonally separate **recency tier** (`<= 1h` active solid line with flow pulse, `1h ~ 24h` static solid line, `> 24h` dormant dashed line, and `idle` dotted binding) from **pathway type** (external channel blue/slate, inter-bot `@mention` violet with solid arrowheads, `pots wake` teal, and error red), with collision-free corridor relative-time badges.

![Multi-Host Topology Light](docs/images/topology-light.png)

### Multi-Host Topology (Dark)
Full semantic dark palette with persistent theme state, dual-section compact legend, and non-intrusive background refresh.

![Multi-Host Topology Dark](docs/images/topology-dark.png)

### Live Session & Multi-Level Subagent Tree
Tracks context window utilization, current-page prompt cache efficiency, active and historical 7-state multi-level subagent trees (`running`, `waiting`, `sleeping`, `completed`, `failed`, `aborted`, `stopped`) with last-activity timestamps, pending `bot_timers`, `bot_routines`, and recent wakes.

![Live Session & Subagents](docs/images/live-session-subagents.png)

### Subagent Drill-Down & Paginated 7-Day Trace
Inspects any active or historical child agent with ancestor breadcrumbs, full `brief` and `result` / error stack cards, independent `pi_entries` conversation stream, and linked `gw_spans` trace waterfall. The main trace view supports server-side 7-day pagination (20 traces/page), reason/error/keyword filters, and one-click cross-bot / cross-page focus navigation.

![Subagent Drill-Down & Trace](docs/images/subagent-drilldown-trace.png)

### Deep Conversation History & Dual-Source Tool Calls
Paginates `Turn Page` history (`notes.md` handoffs and `pi_submissions` queue), filters entries across 6 categories with full-text search, and renders full reasoning blocks alongside formatted JSON inputs and expandable outputs for both `pi-tool` and `agy-native` executions.

![Conversation History & Tool Calls](docs/images/conversation-history-tools.png)

### Token Usage, Prompt Cache & Models.dev Cost Analytics
Aggregates uncached input, cache read, cache write, output tokens, equivalent USD cost (combining native billing, asynchronous `Models.dev` catalog cache, built-in offline fallback pricing, and local-free detection), and low-cache-hit outliers at both per-bot and cluster-wide granularity across `24h`, `7d`, and `30d` windows.

![Tokens Analytics](docs/images/tokens-analytics.png)

### Host Manager & Zero-Plugin SSH Discovery
Manages multiple local `$POTS_HOME` scan paths, recursively parses `~/.ssh/config` (including `Include` directives), and runs 3-step zero-plugin SSH probes with key-based authentication.

![SSH Host Manager](docs/images/ssh-host-manager.png)

---

## Core Features & Permission Boundaries

### Capabilities
- **Direct Real-Cluster Observability**: Scans configured local `$POTS_HOME` paths (default `~/.pots`) and persisted SSH remote hosts immediately on startup. When no local bots or SSH hosts are configured, a structured onboarding guide displays probed paths, `pots init` / `pots start` instructions, and direct actions to rescan or configure hosts.
- **Activity-Tiered Multi-Host Topology**: Decouples edge recency (`active <= 1h` solid + subtle pulse, `recent 1h~24h` static solid, `dormant > 24h` dashed, `idle` dotted) from pathway semantics (`channel`, `@mention`, `pots wake`, `error`), with deterministic corridor badge placement that avoids overlapping host headers and bot cards.
- **Models.dev Pricing Sync & Offline Fallback**: Asynchronously syncs official provider rates from `Models.dev` into `<userData>/models-dev-cache.json` (24h TTL, 0ms startup blocking, silent fallback to built-in offline rates), normalizes multi-level route prefixes and version/date variants, applies context-length tiers, and injects the live catalog snapshot into SSH remote workers for consistent cross-host cost accounting.
- **Server-Side 7-Day `gw_spans` Pagination**: Queries 7-day traces in two SQLite stages (`20` traces/page), reports exact total/error counts and reason distributions, filters by `reason`, `error`, and search keywords, and resolves exact page indices for cross-view `focusTraceId` jumps without locking subsequent navigation.
- **Deep Main Conversation & 7-State Subagent Tree**: Splits `conversation_id = 1` by `pi.reset` (`Turn Page`), unifies `pi-tool` and `[agy]` tool calls, replays 7 Chord Delta frame kinds on `bot.children`, and derives exact 7-state subagent statuses from `control.sock /children` and persistent `pi_tasks` / `pi_submissions` evidence.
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
- **Zero-Plugin SSH Collection**: Invokes system `/usr/bin/ssh` using an argument array (`BatchMode=yes`, strict allowlist validation against option injection and path traversal) and pipes an ephemeral read-only probe script (including the shared pricing module and active catalog snapshot) to the remote host's Node.js `>= 24` binary. No daemon or file is installed on remote hosts.
- **Dual-Layer Redaction (`[secret]`)**: Never opens files in `$POTS_HOME/secrets/`. All outbound payloads pass through structured key-name and credential-pattern masking (`sk-*`, `xox*-*`, `ghp_*`, `AIza*`, `Bearer`, PEM blocks) and replace the local home prefix with `~`.
- **Electron & Standalone Web Server Dual Runtime**: Shares the same pure-Node backend core (`PotsBackendService`). Desktop mode enforces `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, and `connect-src 'none'`; web server mode runs on Node `>= 24` built-in `node:http` + SSE (`GET /api/events`) with zero extra npm runtime dependencies, optional `POTS_UI_AUTH_TOKEN` (`SHA-256` + `timingSafeEqual`, `HttpOnly; SameSite=Strict` cookie or `Bearer` header), and `POTS_UI_READ_ONLY=1` write/restart blocking. Under `POTS_UI_PROTECT_REAL_HOME=1` or `POTS_UI_TEST_MODE=1`, restart operations targeting the default local `~/.pots` are rejected (`ERR_PROTECTED_PRODUCTION_HOME`).
- **Non-Destructive Read-Only `.ssh` Runtime Sandbox**: When `POTS_UI_SSH_DIR` is mounted read-only (for example in Docker), `pots-ui` projects SSH config and key files into an ephemeral `0700`/`0600` runtime sandbox in `os.tmpdir()` without modifying the source directory, injects `IgnoreUnknown UseKeychain,AddKeysToAgent`, rewrites host-specific `.ssh` paths, uses a writable sandbox `known_hosts` (`StrictHostKeyChecking=accept-new`), folds displayed paths back to `~/.ssh/<file>`, and removes the sandbox on exit.

Detailed specifications:
- Product Requirements: [`docs/prd/pots-ui-prd.md`](docs/prd/pots-ui-prd.md)
- Technical Architecture & IPC RFC: [`docs/rfc/pots-ui-electron-rfc.md`](docs/rfc/pots-ui-electron-rfc.md)
- Startup Gate & Standalone Node / Docker Server RFC: [`docs/rfc/pots-ui-server-and-startup-gate-rfc.md`](docs/rfc/pots-ui-server-and-startup-gate-rfc.md)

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
# Static TypeScript type checking (main + server + renderer)
npm run typecheck

# Production build (main ESM, standalone server ESM, CJS preload, Vite renderer)
npm run build

# Start standalone HTTP web server (default http://127.0.0.1:18148)
npm run start:server

# Automated integration tests (Vitest + isolated temporary $POTS_HOME fixtures)
npm run test:integration

# Real Electron desktop click E2E tests (Playwright _electron)
npm run test:e2e

# Package desktop application bundle into release/ (macOS ad-hoc signed by default)
npm run pack
```

### Standalone Node Server & Docker Deployment

You can deploy `pots-ui` as a headless web server on any Linux/macOS host or container without Electron:

```bash
# Build and launch with Docker Compose (mounts host ~/.ssh read-only)
POTS_UI_AUTH_TOKEN="replace-with-strong-token" docker compose up -d --build

# Optional: enable strict read-only mode (disables config edits and bot/gateway restarts)
POTS_UI_AUTH_TOKEN="replace-with-strong-token" POTS_UI_READ_ONLY=1 docker compose up -d
```

Or run the multi-stage Docker image directly:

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

- **Read-only `.ssh` mount safety**: The host `.ssh` directory is mounted at `/mnt/host-ssh:ro`. `pots-ui` never mutates the mounted directory and never persists private keys into `/data/pots-ui`; it builds a process-scoped `0700`/`0600` runtime sandbox in `/tmp` and deletes it on shutdown.
- **Health check**: `GET /api/health` returns `{ "ok": true, "status": "healthy", "authRequired": ..., "readOnly": ... }` without exposing hostnames or paths.

### Runtime Environment Variables

| Variable | Default | Description |
| :--- | :--- | :--- |
| `POTS_UI_HOST` | `127.0.0.1` (Docker: `0.0.0.0`) | HTTP server bind address |
| `POTS_UI_PORT` / `PORT` | `18148` | HTTP server listen port (`POTS_UI_PORT` takes precedence over `PORT`) |
| `POTS_UI_AUTH_TOKEN` | unset | Non-empty token enables Web login gate and `/api/*` authentication (Cookie or `Bearer`) |
| `POTS_UI_READ_ONLY` | `0` | Set to `1` to block config updates, SSH host edits/tests, and bot/gateway restarts (`403 ERR_READ_ONLY`) |
| `POTS_UI_LOCAL_HOMES` | unset (`$POTS_HOME` or `~/.pots`) | Override local `$POTS_HOME` paths (JSON array or path-delimiter separated list) |
| `POTS_UI_USER_DATA_DIR` | Electron `userData` / `~/.pots-ui-server` / `/data/pots-ui` | Override configuration & pricing cache directory |
| `POTS_UI_SSH_DIR` | unset (`~/.ssh`) | Mounted `.ssh` directory path (Docker default `/mnt/host-ssh`); enables read-only runtime sandbox |
| `POTS_UI_SSH_CONFIG_PATH` | `<sshDir>/config` | Override OpenSSH config path |
| `POTS_UI_SSH_STRICT_HOST_KEY_CHECKING` | `accept-new` | OpenSSH `StrictHostKeyChecking` policy (`accept-new` / `yes` / `no`) |
| `POTS_UI_PROTECT_REAL_HOME` | `0` | Set to `1` to block `restartBot` and `restartHostGateway` against default `~/.pots` |
| `POTS_UI_MODELS_DEV_URL` | `https://models.dev/api.json` | Override `Models.dev` v1 catalog endpoint URL |
| `POTS_UI_MODELS_DEV_V2_URL` | built-in default | Override `Models.dev` v2 decision-classifier pricing endpoint URL |
| `POTS_UI_DISABLE_REMOTE_PRICING` | `0` | Set to `1` to disable outbound `Models.dev` fetches and use local cache + built-in fallback rates only |

---

## Troubleshooting

- **No bots discovered on startup**: Verify that `~/.pots/bots/<id>/bot.json` exists, initialize a local instance with `pots init && pots start`, or configure custom local `$POTS_HOME` directories and remote SSH hosts in **Host Manager**.
- **SSH test fails at step 2 (`ERR_SSH_REMOTE_NODE`)**: Ensure the remote host has Node.js `>= 24` installed (either referenced by `<potsHome>/bin/pots` or in standard paths such as `/opt/homebrew/bin/node`, `/usr/local/bin/node`, `~/.nvm`, `~/.fnm`, or `~/.volta`).
- **Bot shows offline while Gateway is running**: Check whether `control.sock` is reachable. When the bot directory path approaches macOS's 104-byte Unix socket limit, `pots-ui` automatically resolves the fallback socket path in the system temporary directory using the same SHA-256 hash rule as `pi-durable-bot`.
- **Offline model pricing**: If the machine has no outbound internet access, `pots-ui` starts with zero network blocking and automatically uses `<userData>/models-dev-cache.json` (when present) and the built-in offline provider rate table.
- **macOS packaging code signature**: `npm run pack` defaults to ad-hoc signing (`identity: "-"` in `electron-builder.yml`) so local builds run without an Apple Developer certificate.

---

## License

Licensed under the [MIT License](LICENSE).

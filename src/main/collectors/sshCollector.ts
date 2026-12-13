import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import {
  createIpcError,
  isPotsIpcErrorCode,
  type PotsIpcErrorCode,
} from '../../shared/ipcChannels.js';
import type { ModelPriceEntry } from '../../shared/modelPricing.js';
import { redactSensitivePayload, redactText } from '../../shared/redact.js';
import type {
  Bot,
  BotDetailBundle,
  ConversationPageDetail,
  ConversationPageQuery,
  Host,
  HostCollectionError,
  SshConnectionInput,
  SshTestResult,
  SshTestStep,
  SubagentSessionDetail,
  SubagentTaskNode,
  SubagentTreeFilter,
  TokenUsageMetric,
  TracePageQuery,
  TracePageResult,
} from '../../shared/types/pots.js';
import {
  assertMutablePotsHome,
  assertValidFolderId,
  expandLocalHome,
  isLoopbackSshTarget,
  isProductionProtectionEnabled,
} from '../safetyGuard.js';
import type { PersistedSshHostRecord } from './sshConfigParser.js';
import {
  resolveStrictHostKeyChecking,
  type PreparedSshRuntime,
  type SshRuntimeSandbox,
  type SshStrictHostKeyCheckingMode,
} from './sshRuntimeSandbox.js';
import type {
  RemoteBotDetailPayload,
  RemoteConversationPagePayload,
  RemoteProbeResult,
  RemoteRestartBotPayload,
  RemoteRestartGatewayPayload,
  RemoteSnapshotPayload,
  RemoteSubagentSessionPayload,
  RemoteSubagentTreePayload,
  RemoteTokensPayload,
  RemoteTracePagePayload,
  RemoteWorkerRequest,
} from './sshRemoteWorker.js';
import type {
  RawChannelEventFact,
  RawPlaceTrafficFact,
  RawWakeSourceFact,
} from './sqliteReader.js';

const HOST_ALLOWLIST_PATTERN = /^[A-Za-z0-9._:-]+$/;
const USER_ALLOWLIST_PATTERN = /^[A-Za-z0-9._-]+$/;
const POTS_HOME_ALLOWLIST_PATTERN = /^(?:~\/|\/)[A-Za-z0-9._/-]*$/;
const DEFAULT_SSH_TIMEOUT_MS = 15_000;
const DEFAULT_OPS_STOP_WAIT_MS = 12_000;
const DEFAULT_OPS_START_WAIT_MS = 15_000;
const MAX_ERROR_DETAIL_LENGTH = 200;
const SSH_AUTH_STDERR_PATTERN =
  /Permission denied|Host key verification failed|Connection refused|Could not resolve|No route to host/i;
const HOME_DIR_PATH_PATTERN = /(?:\/Users\/|\/home\/)[^/\s:'"]+/g;

const CURRENT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DIST_ROOT_DIR = path.resolve(CURRENT_DIR, '../..');

const COMPILED_WORKER_FILES: readonly string[] = [
  'shared/ipcChannels.js',
  'shared/modelPricing.js',
  'shared/redact.js',
  'main/safetyGuard.js',
  'main/collectors/sqliteReader.js',
  'main/collectors/localCollector.js',
  'main/ops/hostOps.js',
  'main/collectors/sshRemoteWorker.js',
];

// Single-quote-free bootstrap so POSIX sh passes it verbatim to remote node -e without remote disk writes or large env vars.
const REMOTE_NODE_BOOTSTRAP_JS = [
  'const m=Number((process.versions.node||"0").split(".")[0]);',
  'if(!Number.isFinite(m)||m<24){process.stdout.write(JSON.stringify({ok:false,code:"ERR_SSH_REMOTE_NODE",error:"远端 Node 版本低于 24，不支持 node:sqlite"}));process.exit(0);}',
  'const fs=require("node:fs"),zlib=require("node:zlib"),mod=require("node:module"),path=require("node:path");',
  'const raw=fs.readFileSync(0,"utf8").replace(/\\s+/g,"");',
  'const envelope=JSON.parse(zlib.gunzipSync(Buffer.from(raw,"base64")).toString("utf8"));',
  'globalThis.__POTS_UI_REMOTE_REQUEST__=envelope.request;',
  'const map=new Map(Object.entries(envelope.modules||{}));',
  'mod.registerHooks({',
  'resolve(s,c,n){if(s.startsWith("pots-mem://"))return{url:s,shortCircuit:true};if(c.parentURL&&c.parentURL.startsWith("pots-mem://")&&(s.startsWith("./")||s.startsWith("../"))){const p=path.posix.resolve(path.posix.dirname(c.parentURL.slice(11)),s);return{url:"pots-mem://"+p,shortCircuit:true};}return n(s,c);},',
  'load(u,c,n){if(u.startsWith("pots-mem://")){const src=map.get(u.slice(11));if(src===undefined)throw new Error("Missing virtual module: "+u);return{format:"module",source:src,shortCircuit:true};}return n(u,c);}',
  '});',
  'import("pots-mem:///main/collectors/sshRemoteWorker.js").then((w)=>w.runRemoteWorker()).catch((e)=>{process.stdout.write(JSON.stringify({ok:false,error:String(e&&e.message||e)}));process.exitCode=1;});',
].join('');

export interface SshCollectorContext {
  readonly env: NodeJS.ProcessEnv;
  readonly homeDir: string;
  readonly timeoutMs: number;
  readonly pricingCatalog?: Readonly<Record<string, ModelPriceEntry>>;
  readonly sshSandbox?: SshRuntimeSandbox;
}

export interface SshHostSnapshotResult {
  readonly host: Host;
  readonly bots: readonly Bot[];
  readonly placeFactsByBotId: ReadonlyMap<string, readonly RawPlaceTrafficFact[]>;
  readonly collaborationEventsByBotId: ReadonlyMap<string, readonly RawChannelEventFact[]>;
  readonly wakeSourcesByBotId: ReadonlyMap<string, readonly RawWakeSourceFact[]>;
}

export interface SshExecOutcome {
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
  readonly latencyMs: number;
}

export interface ParsedRemoteEnvelope {
  readonly ok: boolean;
  readonly code?: PotsIpcErrorCode;
  readonly error?: string;
  readonly result?: Record<string, unknown>;
}

let cachedVirtualModulesPromise: Promise<Readonly<Record<string, string>>> | undefined;
const activeRemoteRestartFoldersByHost = new Map<string, Set<string>>();

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return undefined;
  }
  return value as Record<string, unknown>;
}

function toSshConnectionInput(record: PersistedSshHostRecord): SshConnectionInput {
  return {
    alias: record.alias,
    host: record.host,
    port: record.port,
    user: record.user,
    authMethod: record.authMethod,
    ...(record.identityFile ? { identityFile: record.identityFile } : {}),
    potsHome: record.potsHome,
    fromSshConfig: record.fromSshConfig,
  };
}

function encodeCombinedRemotePayload(
  modules: Readonly<Record<string, string>>,
  request: RemoteWorkerRequest,
): string {
  const gzipped = zlib.gzipSync(Buffer.from(JSON.stringify({ modules, request }), 'utf8'));
  return gzipped.toString('base64').replace(/.{1,76}/g, '$&\n').trimEnd();
}

async function buildRemoteVirtualModules(): Promise<Readonly<Record<string, string>>> {
  const compiledEntry = path.join(CURRENT_DIR, 'sshRemoteWorker.js');
  if (fs.existsSync(compiledEntry)) {
    const moduleMap: Record<string, string> = {};
    for (const relPath of COMPILED_WORKER_FILES) {
      const fullPath = path.join(DIST_ROOT_DIR, relPath);
      moduleMap[`/${relPath}`] = fs.readFileSync(fullPath, 'utf8');
    }
    return moduleMap;
  }

  const sourceEntry = path.join(CURRENT_DIR, 'sshRemoteWorker.ts');
  const esbuild = await import('esbuild');
  const built = await esbuild.build({
    entryPoints: [sourceEntry],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    external: ['node:*'],
    minify: true,
    write: false,
  });
  const outputFile = built.outputFiles[0];
  if (!outputFile) {
    throw createIpcError('ERR_SSH_REMOTE_NODE', '无法构建远端同构采集脚本');
  }
  return {
    '/main/collectors/sshRemoteWorker.js': outputFile.text,
  };
}

async function getRemoteVirtualModules(): Promise<Readonly<Record<string, string>>> {
  if (!cachedVirtualModulesPromise) {
    cachedVirtualModulesPromise = buildRemoteVirtualModules().catch((error: unknown) => {
      cachedVirtualModulesPromise = undefined;
      throw error;
    });
  }
  return cachedVirtualModulesPromise;
}

export function validateSshConnectionInput(input: SshConnectionInput): void {
  if (!input.alias || input.alias.trim().length === 0 || input.alias.length > 64) {
    throw createIpcError('ERR_INVALID_INPUT', 'SSH 主机别名不能为空且长度不能超过 64');
  }
  if (!HOST_ALLOWLIST_PATTERN.test(input.host) || input.host.startsWith('-')) {
    throw createIpcError('ERR_INVALID_INPUT', `非法 SSH 主机地址: ${input.host}`);
  }
  if (!USER_ALLOWLIST_PATTERN.test(input.user) || input.user.startsWith('-')) {
    throw createIpcError('ERR_INVALID_INPUT', `非法 SSH 用户名: ${input.user}`);
  }
  if (!Number.isInteger(input.port) || input.port < 1 || input.port > 65_535) {
    throw createIpcError('ERR_INVALID_INPUT', `非法 SSH 端口: ${String(input.port)}`);
  }
  if (input.authMethod !== 'ssh-agent' && input.authMethod !== 'identity-file') {
    throw createIpcError('ERR_INVALID_INPUT', 'SSH 认证方式仅支持 ssh-agent 或 identity-file');
  }
  if (input.authMethod === 'identity-file') {
    if (
      !input.identityFile ||
      input.identityFile.trim().length === 0 ||
      input.identityFile.startsWith('-') ||
      input.identityFile.includes('\0')
    ) {
      throw createIpcError('ERR_INVALID_INPUT', '无效的 SSH 私钥文件路径');
    }
  }
  if (!POTS_HOME_ALLOWLIST_PATTERN.test(input.potsHome)) {
    throw createIpcError('ERR_INVALID_INPUT', `非法远端 POTS_HOME 路径: ${input.potsHome}`);
  }
  const segments = input.potsHome.split('/');
  if (segments.some((seg) => seg === '..')) {
    throw createIpcError('ERR_INVALID_INPUT', '远端 POTS_HOME 路径禁止包含 .. 路径穿越段');
  }
}

export interface BuildSshArgsOptions {
  readonly runtime?: PreparedSshRuntime;
  readonly sandbox?: SshRuntimeSandbox;
  readonly strictHostKeyChecking?: SshStrictHostKeyCheckingMode;
}

export function buildSshArgs(
  input: SshConnectionInput,
  homeDir: string,
  options?: BuildSshArgsOptions,
): string[] {
  validateSshConnectionInput(input);
  const runtime = options?.runtime;
  const resolvedIdentityFile =
    input.authMethod === 'identity-file' && input.identityFile
      ? options?.sandbox
        ? options.sandbox.mapIdentityFile(input.identityFile)
        : expandLocalHome(input.identityFile, homeDir)
      : undefined;
  const strictMode = options?.strictHostKeyChecking ?? runtime?.strictHostKeyChecking;

  return [
    ...(runtime?.effectiveConfigPath ? ['-F', runtime.effectiveConfigPath] : []),
    '-o',
    'BatchMode=yes',
    '-o',
    'ConnectTimeout=6',
    '-o',
    'ServerAliveInterval=5',
    '-o',
    'ServerAliveCountMax=2',
    '-o',
    'ControlMaster=no',
    '-o',
    'ControlPath=none',
    ...(runtime?.knownHostsPath ? ['-o', `UserKnownHostsFile=${runtime.knownHostsPath}`] : []),
    ...(strictMode ? ['-o', `StrictHostKeyChecking=${strictMode}`] : []),
    '-p',
    String(input.port),
    ...(resolvedIdentityFile ? ['-i', resolvedIdentityFile] : []),
    '--',
    `${input.user}@${input.host}`,
    'sh',
    '-s',
  ];
}

export async function buildRemoteBootstrapScript(
  requestPayload: RemoteWorkerRequest,
): Promise<string> {
  const modules = await getRemoteVirtualModules();
  const payloadGzipBase64 = encodeCombinedRemotePayload(modules, requestPayload);
  const shellPotsHomeExpr = requestPayload.potsHome.startsWith('~/')
    ? `"$HOME/${requestPayload.potsHome.slice(2)}"`
    : `'${requestPayload.potsHome}'`;

  return [
    'set -eu',
    'NODE_BIN=""',
    'BEST_MAJOR=0',
    'BEST_VER=""',
    'check_node_cand() {',
    '  cand="$1"',
    '  if [ -z "$cand" ] || [ ! -x "$cand" ]; then return 1; fi',
    '  ver=$("$cand" -p "process.versions.node" 2>/dev/null || true)',
    '  major=$(printf "%s" "$ver" | cut -d. -f1)',
    '  case "$major" in ""|*[!0-9]*) return 1 ;; esac',
    '  if [ "$major" -gt "$BEST_MAJOR" ]; then BEST_MAJOR="$major"; BEST_VER="$ver"; fi',
    '  if [ "$major" -ge 24 ]; then NODE_BIN="$cand"; return 0; fi',
    '  return 1',
    '}',
    `POTS_HOME_EXPANDED=${shellPotsHomeExpr}`,
    'if [ -f "$POTS_HOME_EXPANDED/bin/pots" ]; then',
    '  CAND=$(sed -n \'s/^exec "\\([^"]*\\)".*/\\1/p\' "$POTS_HOME_EXPANDED/bin/pots" | head -n 1)',
    '  check_node_cand "$CAND" || true',
    'fi',
    'if [ -z "$NODE_BIN" ]; then',
    '  PATH_NODE=$(command -v node 2>/dev/null || true)',
    '  check_node_cand "$PATH_NODE" || true',
    'fi',
    'if [ -z "$NODE_BIN" ]; then',
    '  for c in /opt/homebrew/bin/node /usr/local/bin/node; do',
    '    if check_node_cand "$c"; then break; fi',
    '  done',
    'fi',
    'if [ -z "$NODE_BIN" ] && [ -d "$HOME/.nvm/versions/node" ]; then',
    '  NVM_VERS=$(ls -1 "$HOME/.nvm/versions/node" 2>/dev/null | sed \'s/^v//\' | sort -t. -k1,1nr -k2,2nr -k3,3nr || true)',
    '  for v in $NVM_VERS; do',
    '    if check_node_cand "$HOME/.nvm/versions/node/v$v/bin/node" || check_node_cand "$HOME/.nvm/versions/node/$v/bin/node"; then break; fi',
    '  done',
    'fi',
    'if [ -z "$NODE_BIN" ]; then',
    '  for c in "$HOME/.fnm/aliases/default/bin/node" "$HOME/.volta/bin/node" "$HOME/.local/bin/node"; do',
    '    if check_node_cand "$c"; then break; fi',
    '  done',
    'fi',
    'if [ -z "$NODE_BIN" ] || [ ! -x "$NODE_BIN" ]; then',
    '  if [ "$BEST_MAJOR" -gt 0 ]; then',
    '    SAFE_VER=$(printf "%s" "$BEST_VER" | tr -cd \'0-9A-Za-z._+-\')',
    '    printf \'{"ok":false,"code":"ERR_SSH_REMOTE_NODE","error":"远端 Node 版本低于 24（最高检测到 v%s），不支持 node:sqlite"}\' "${SAFE_VER:-$BEST_MAJOR}"',
    '  else',
    '    printf \'{"ok":false,"code":"ERR_SSH_REMOTE_NODE","error":"远端未找到 Node.js 可执行文件"}\'',
    '  fi',
    '  exit 0',
    'fi',
    `"$NODE_BIN" -e '${REMOTE_NODE_BOOTSTRAP_JS}' <<'__POTS_UI_BUNDLE_EOF__'`,
    payloadGzipBase64,
    '__POTS_UI_BUNDLE_EOF__',
    '',
  ].join('\n');
}

function executeSshScript(params: {
  readonly input: SshConnectionInput;
  readonly script: string;
  readonly context: SshCollectorContext;
}): Promise<SshExecOutcome> {
  const sshBin = params.context.env.POTS_UI_SSH_BIN || '/usr/bin/ssh';
  const runtime = params.context.sshSandbox?.prepare();
  const explicitConfigPath = params.context.env.POTS_UI_SSH_CONFIG_PATH?.trim();
  const fallbackRuntime: PreparedSshRuntime | undefined =
    runtime ??
    (explicitConfigPath && explicitConfigPath.length > 0
      ? {
          active: false,
          sourceDir: path.dirname(expandLocalHome(explicitConfigPath, params.context.homeDir)),
          sourceConfigPath: expandLocalHome(explicitConfigPath, params.context.homeDir),
          effectiveConfigPath: expandLocalHome(explicitConfigPath, params.context.homeDir),
          strictHostKeyChecking: resolveStrictHostKeyChecking(params.context.env),
        }
      : undefined);
  const args = buildSshArgs(params.input, params.context.homeDir, {
    ...(fallbackRuntime ? { runtime: fallbackRuntime } : {}),
    ...(params.context.sshSandbox ? { sandbox: params.context.sshSandbox } : {}),
    strictHostKeyChecking:
      fallbackRuntime?.strictHostKeyChecking ?? resolveStrictHostKeyChecking(params.context.env),
  });
  const startedAt = Date.now();

  return new Promise<SshExecOutcome>((resolve) => {
    const child = spawn(sshBin, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: params.context.env,
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let timedOut = false;
    let finished = false;
    let killTimer: NodeJS.Timeout | undefined;

    const destroyStdinSafely = (): void => {
      if (!child.stdin.destroyed) {
        child.stdin.destroy();
      }
    };

    const handleStreamError = (error: NodeJS.ErrnoException): void => {
      if (error.code === 'EPIPE' || error.code === 'ERR_STREAM_DESTROYED') {
        return;
      }
      stderrChunks.push(Buffer.from(error.message, 'utf8'));
    };

    const finish = (exitCode: number | null): void => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (killTimer !== undefined) {
        clearTimeout(killTimer);
        killTimer = undefined;
      }
      destroyStdinSafely();
      resolve({
        exitCode,
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: Buffer.concat(stderrChunks).toString('utf8'),
        timedOut,
        latencyMs: Math.max(1, Date.now() - startedAt),
      });
    };

    const timer = setTimeout(() => {
      timedOut = true;
      destroyStdinSafely();
      child.kill('SIGTERM');
      killTimer = setTimeout(() => {
        if (!finished) {
          destroyStdinSafely();
          child.kill('SIGKILL');
          finish(null);
        }
      }, 300);
    }, params.context.timeoutMs);

    child.stdin.on('error', handleStreamError);
    child.stdout.on('error', handleStreamError);
    child.stderr.on('error', handleStreamError);
    child.stdout.on('data', (chunk: Buffer) => stdoutChunks.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => stderrChunks.push(chunk));
    child.on('error', (error) => {
      stderrChunks.push(Buffer.from(error.message, 'utf8'));
      finish(1);
    });
    child.on('close', (code) => {
      finish(code);
    });

    if (!child.stdin.destroyed) {
      try {
        child.stdin.end(params.script);
      } catch (error) {
        handleStreamError(
          error instanceof Error ? (error as NodeJS.ErrnoException) : new Error(String(error)),
        );
      }
    }
  });
}

function parseRemoteJsonEnvelope(stdout: string): ParsedRemoteEnvelope | undefined {
  const trimmed = stdout.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  try {
    const parsed = asRecord(JSON.parse(trimmed));
    if (!parsed) {
      return undefined;
    }
    const rawCode = typeof parsed.code === 'string' ? parsed.code : undefined;
    const code = rawCode && isPotsIpcErrorCode(rawCode) ? rawCode : undefined;
    return {
      ok: parsed.ok === true,
      ...(code ? { code } : {}),
      ...(typeof parsed.error === 'string' ? { error: parsed.error } : {}),
      ...(asRecord(parsed.result) ? { result: asRecord(parsed.result) } : {}),
    };
  } catch {
    return undefined;
  }
}

export function formatRedactedErrorDetail(
  raw: string | undefined,
  options?: {
    readonly homeDir?: string;
    readonly sandbox?: SshRuntimeSandbox;
  },
): string | undefined {
  if (!raw) {
    return undefined;
  }
  let text = options?.sandbox ? options.sandbox.redactSandboxText(raw) : raw;
  if (options?.homeDir && options.homeDir.length > 0) {
    const normalizedHome = options.homeDir.endsWith('/')
      ? options.homeDir.slice(0, -1)
      : options.homeDir;
    if (normalizedHome.length > 0 && text.includes(normalizedHome)) {
      text = text.split(normalizedHome).join('~');
    }
  }
  const normalized = redactText(text)
    .replace(HOME_DIR_PATH_PATTERN, '~')
    .replace(/\s+/g, ' ')
    .trim();
  if (normalized.length === 0) {
    return undefined;
  }
  if (normalized.length <= MAX_ERROR_DETAIL_LENGTH) {
    return normalized;
  }
  return `${normalized.slice(0, MAX_ERROR_DETAIL_LENGTH - 3)}...`;
}

function summarizeErrorCode(code: PotsIpcErrorCode): string {
  switch (code) {
    case 'ERR_SSH_TIMEOUT':
      return 'SSH 采集超时';
    case 'ERR_SSH_AUTH':
      return 'SSH 认证或连接失败';
    case 'ERR_SSH_REMOTE_NODE':
      return '远端 Node 版本不满足要求';
    case 'ERR_POTS_HOME_MISSING':
      return '远端 POTS_HOME 目录不存在';
    case 'ERR_SSH_EXEC':
      return '远端采集脚本执行失败';
    default:
      return '远端采集失败';
  }
}

export function classifySshFailure(params: {
  readonly outcome: SshExecOutcome;
  readonly envelope?: ParsedRemoteEnvelope;
  readonly timeoutMs: number;
  readonly now: number;
  readonly homeDir?: string;
  readonly sandbox?: SshRuntimeSandbox;
}): HostCollectionError {
  const { outcome, envelope, timeoutMs, now, homeDir, sandbox } = params;
  const redactOpts = { ...(homeDir ? { homeDir } : {}), ...(sandbox ? { sandbox } : {}) };

  if (outcome.timedOut) {
    const detail = formatRedactedErrorDetail(`SSH 采集超时（>${timeoutMs} ms）`, redactOpts);
    return {
      code: 'ERR_SSH_TIMEOUT',
      summary: summarizeErrorCode('ERR_SSH_TIMEOUT'),
      ...(detail ? { detail } : {}),
      at: now,
    };
  }

  if (envelope && !envelope.ok) {
    const code: PotsIpcErrorCode = envelope.code ?? 'ERR_SSH_EXEC';
    const detail = formatRedactedErrorDetail(envelope.error ?? outcome.stderr, redactOpts);
    return {
      code,
      summary: summarizeErrorCode(code),
      ...(detail ? { detail } : {}),
      at: now,
    };
  }

  if (outcome.exitCode === 255 || SSH_AUTH_STDERR_PATTERN.test(outcome.stderr)) {
    const detail = formatRedactedErrorDetail(
      outcome.stderr || `SSH 退出码 ${String(outcome.exitCode)}`,
      redactOpts,
    );
    return {
      code: 'ERR_SSH_AUTH',
      summary: summarizeErrorCode('ERR_SSH_AUTH'),
      ...(detail ? { detail } : {}),
      at: now,
    };
  }

  const fallbackDetail =
    outcome.stderr.trim().length > 0
      ? outcome.stderr
      : outcome.stdout.trim().length > 0
        ? '远端返回非合法 JSON 输出'
        : `远端命令退出码 ${String(outcome.exitCode)}`;
  const detail = formatRedactedErrorDetail(fallbackDetail, redactOpts);
  return {
    code: 'ERR_SSH_EXEC',
    summary: summarizeErrorCode('ERR_SSH_EXEC'),
    ...(detail ? { detail } : {}),
    at: now,
  };
}

async function invokeRemoteWorker<T>(params: {
  readonly input: SshConnectionInput;
  readonly request: RemoteWorkerRequest;
  readonly context: SshCollectorContext;
  readonly fallbackErrorCode: PotsIpcErrorCode;
  readonly actionLabel: string;
}): Promise<{ readonly result: T; readonly latencyMs: number }> {
  const script = await buildRemoteBootstrapScript(params.request);
  const outcome = await executeSshScript({
    input: params.input,
    script,
    context: params.context,
  });

  if (outcome.timedOut) {
    throw createIpcError(
      'ERR_SSH_TIMEOUT',
      `远端执行 ${params.actionLabel} 超时（>${params.context.timeoutMs} ms）`,
    );
  }

  const envelope = parseRemoteJsonEnvelope(outcome.stdout);
  if (!envelope) {
    const classified = classifySshFailure({
      outcome,
      timeoutMs: params.context.timeoutMs,
      now: Date.now(),
      homeDir: params.context.homeDir,
      ...(params.context.sshSandbox ? { sandbox: params.context.sshSandbox } : {}),
    });
    const detail = classified.detail ?? `SSH 退出码 ${String(outcome.exitCode)}`;
    throw createIpcError(classified.code, `远端执行 ${params.actionLabel} 失败: ${detail}`);
  }

  if (!envelope.ok || !envelope.result) {
    const code = envelope.code ?? params.fallbackErrorCode;
    const errText =
      formatRedactedErrorDetail(envelope.error ?? outcome.stderr, {
        homeDir: params.context.homeDir,
        ...(params.context.sshSandbox ? { sandbox: params.context.sshSandbox } : {}),
      }) ?? `远端 ${params.actionLabel} 失败`;
    throw createIpcError(code, errText);
  }

  return {
    result: redactSensitivePayload(envelope.result) as T,
    latencyMs: outcome.latencyMs,
  };
}

function buildSshHostFromRemote(params: {
  readonly record: PersistedSshHostRecord;
  readonly remoteHost: Host;
  readonly latencyMs: number;
  readonly now: number;
}): Host {
  const gw = params.remoteHost.gateway;
  const isRemoteError = params.remoteHost.collectionStatus === 'error';
  const collectionError = isRemoteError ? params.remoteHost.collectionError : undefined;

  return {
    id: params.record.id,
    alias: params.record.alias,
    hostname: params.remoteHost.hostname || params.record.host,
    osDescription: params.remoteHost.osDescription || 'Linux',
    connectionMode: 'ssh',
    sshConfig: {
      host: params.record.host,
      port: params.record.port,
      user: params.record.user,
      authMethod: params.record.authMethod,
      ...(params.record.identityFile ? { identityFile: params.record.identityFile } : {}),
      fromSshConfig: params.record.fromSshConfig,
      latencyMs: params.latencyMs,
    },
    potsHome: params.record.potsHome,
    reachability: isRemoteError ? 'offline' : gw.running ? 'online' : 'degraded',
    collectionStatus: isRemoteError ? 'error' : 'ok',
    ...(collectionError ? { collectionError } : {}),
    gateway: {
      running: gw.running,
      ...(gw.pid !== undefined ? { pid: gw.pid } : {}),
      version: gw.version || 'unknown',
      serviceInstalled: gw.serviceInstalled,
      serviceKind: gw.serviceKind,
      ...(gw.pageServerPort !== undefined ? { pageServerPort: gw.pageServerPort } : {}),
      lastScanAt: params.now,
      ...(gw.running ? { lastAliveAt: params.now } : {}),
    },
  };
}

export async function testSshConnection(params: {
  readonly input: SshConnectionInput;
  readonly context: SshCollectorContext;
}): Promise<SshTestResult> {
  validateSshConnectionInput(params.input);

  const script = await buildRemoteBootstrapScript({
    op: 'probe',
    potsHome: params.input.potsHome,
  });
  const outcome = await executeSshScript({
    input: params.input,
    script,
    context: params.context,
  });

  if (outcome.timedOut) {
    return {
      ok: false,
      latencyMs: outcome.latencyMs,
      gatewayPid: 0,
      gatewayVersion: 'unknown',
      osDescription: '连接超时',
      discoveredBotNames: [],
      steps: [
        {
          step: 1,
          label: 'SSH 握手与密钥认证',
          detail: `连接超时（>${params.context.timeoutMs} ms）`,
          status: 'error',
        },
        {
          step: 2,
          label: '远端运行环境与 Gateway 状态探测',
          detail: '未执行',
          status: 'error',
        },
        {
          step: 3,
          label: '只读扫描远端 Bot 实例',
          detail: '未执行',
          status: 'error',
        },
      ],
    };
  }

  if (outcome.exitCode !== 0 && outcome.stdout.trim().length === 0) {
    const errDetail =
      formatRedactedErrorDetail(outcome.stderr, {
        homeDir: params.context.homeDir,
        ...(params.context.sshSandbox ? { sandbox: params.context.sshSandbox } : {}),
      }) ?? `SSH 退出码 ${String(outcome.exitCode)}`;
    return {
      ok: false,
      latencyMs: outcome.latencyMs,
      gatewayPid: 0,
      gatewayVersion: 'unknown',
      osDescription: 'SSH 认证或连接失败',
      discoveredBotNames: [],
      steps: [
        {
          step: 1,
          label: 'SSH 握手与密钥认证',
          detail: errDetail,
          status: 'error',
        },
        {
          step: 2,
          label: '远端运行环境与 Gateway 状态探测',
          detail: '未执行',
          status: 'error',
        },
        {
          step: 3,
          label: '只读扫描远端 Bot 实例',
          detail: '未执行',
          status: 'error',
        },
      ],
    };
  }

  const envelope = parseRemoteJsonEnvelope(outcome.stdout);
  if (!envelope || !envelope.ok || !envelope.result) {
    const redactOpts = {
      homeDir: params.context.homeDir,
      ...(params.context.sshSandbox ? { sandbox: params.context.sshSandbox } : {}),
    };
    const step2Detail =
      formatRedactedErrorDetail(envelope?.error, redactOpts) ??
      formatRedactedErrorDetail(outcome.stderr, redactOpts) ??
      '远端探测返回非预期格式';
    return {
      ok: false,
      latencyMs: outcome.latencyMs,
      gatewayPid: 0,
      gatewayVersion: 'unknown',
      osDescription: '远端环境不满足要求',
      discoveredBotNames: [],
      steps: [
        {
          step: 1,
          label: 'SSH 握手与密钥认证',
          detail: `认证通过（${outcome.latencyMs} ms）`,
          status: 'ok',
        },
        {
          step: 2,
          label: '远端运行环境与 Gateway 状态探测',
          detail: step2Detail,
          status: 'error',
        },
        {
          step: 3,
          label: '只读扫描远端 Bot 实例',
          detail: '未执行',
          status: 'error',
        },
      ],
    };
  }

  const result = envelope.result as unknown as RemoteProbeResult;
  const osDescription = typeof result.osDescription === 'string' ? result.osDescription : 'Linux';
  const nodeVersion = typeof result.nodeVersion === 'string' ? result.nodeVersion : '24+';
  const gatewayPid = typeof result.gatewayPid === 'number' ? result.gatewayPid : 0;
  const gatewayVersion = typeof result.gatewayVersion === 'string' ? result.gatewayVersion : 'unknown';
  const potsHomeExists = result.potsHomeExists === true;
  const discoveredBotNames = Array.isArray(result.discoveredBotNames)
    ? result.discoveredBotNames.filter((item): item is string => typeof item === 'string')
    : [];

  const steps: SshTestStep[] = [
    {
      step: 1,
      label: 'SSH 握手与密钥认证',
      detail: `连接成功（${outcome.latencyMs} ms）`,
      status: 'ok',
    },
    {
      step: 2,
      label: '远端运行环境与 Gateway 状态探测',
      detail: potsHomeExists
        ? `Node ${nodeVersion} · ${osDescription} · Gateway ${gatewayPid > 0 ? `PID ${gatewayPid}` : '未运行'}`
        : `Node ${nodeVersion} · 未发现目录 ${params.input.potsHome}`,
      status: potsHomeExists ? 'ok' : 'error',
    },
    {
      step: 3,
      label: '只读扫描远端 Bot 实例',
      detail: `发现 ${discoveredBotNames.length} 个 Bot 实例`,
      status: potsHomeExists ? 'ok' : 'error',
    },
  ];

  return {
    ok: potsHomeExists,
    latencyMs: outcome.latencyMs,
    gatewayPid,
    gatewayVersion,
    osDescription,
    discoveredBotNames,
    steps,
  };
}

export async function collectSshHostSnapshot(params: {
  readonly record: PersistedSshHostRecord;
  readonly context: SshCollectorContext;
  readonly allocateBotId: (hostId: string, folderId: string) => string;
  readonly cachedSnapshot?: SshHostSnapshotResult;
  readonly now: number;
}): Promise<SshHostSnapshotResult> {
  const input = toSshConnectionInput(params.record);
  const activeRestartFolderIds = [
    ...(activeRemoteRestartFoldersByHost.get(params.record.id) ?? []),
  ];

  const script = await buildRemoteBootstrapScript({
    op: 'snapshot',
    hostId: params.record.id,
    potsHome: params.record.potsHome,
    activeRestartFolderIds,
    now: params.now,
    ...(params.context.pricingCatalog ? { pricingOverrides: params.context.pricingCatalog } : {}),
  });

  const outcome = await executeSshScript({
    input,
    script,
    context: params.context,
  });

  const envelope = !outcome.timedOut ? parseRemoteJsonEnvelope(outcome.stdout) : undefined;

  if (outcome.timedOut || !envelope || !envelope.ok || !envelope.result) {
    const collectionError = classifySshFailure({
      outcome,
      envelope,
      timeoutMs: params.context.timeoutMs,
      now: params.now,
      homeDir: params.context.homeDir,
      ...(params.context.sshSandbox ? { sandbox: params.context.sshSandbox } : {}),
    });

    if (params.cachedSnapshot && params.cachedSnapshot.host.collectionStatus !== 'error') {
      return {
        ...params.cachedSnapshot,
        host: {
          ...params.cachedSnapshot.host,
          reachability: 'degraded',
          collectionStatus: 'degraded',
          collectionError,
          ...(params.cachedSnapshot.host.sshConfig
            ? {
                sshConfig: {
                  ...params.cachedSnapshot.host.sshConfig,
                  latencyMs: outcome.latencyMs,
                },
              }
            : {}),
          gateway: {
            ...params.cachedSnapshot.host.gateway,
            lastScanAt: params.now,
          },
        },
      };
    }

    const offlineHost: Host = {
      id: params.record.id,
      alias: params.record.alias,
      hostname: params.record.host,
      osDescription: collectionError.summary,
      connectionMode: 'ssh',
      sshConfig: {
        host: params.record.host,
        port: params.record.port,
        user: params.record.user,
        authMethod: params.record.authMethod,
        ...(params.record.identityFile ? { identityFile: params.record.identityFile } : {}),
        fromSshConfig: params.record.fromSshConfig,
        latencyMs: outcome.latencyMs,
      },
      potsHome: params.record.potsHome,
      reachability: 'offline',
      collectionStatus: 'error',
      collectionError,
      gateway: {
        running: false,
        version: 'unknown',
        serviceInstalled: false,
        serviceKind: 'systemd --user',
        lastScanAt: params.now,
      },
    };
    return {
      host: offlineHost,
      bots: [],
      placeFactsByBotId: new Map(),
      collaborationEventsByBotId: new Map(),
      wakeSourcesByBotId: new Map(),
    };
  }

  const res = redactSensitivePayload(envelope.result) as unknown as RemoteSnapshotPayload;
  const rawBots = Array.isArray(res.bots) ? res.bots : [];
  const rawPlaceFacts = res.placeFacts ?? {};
  const rawCollaborationEvents = res.collaborationEvents ?? {};
  const rawWakeSources = res.wakeSources ?? {};

  const bots: Bot[] = [];
  const placeFactsByBotId = new Map<string, readonly RawPlaceTrafficFact[]>();
  const collaborationEventsByBotId = new Map<string, readonly RawChannelEventFact[]>();
  const wakeSourcesByBotId = new Map<string, readonly RawWakeSourceFact[]>();

  for (const rawBot of rawBots) {
    const folderId = rawBot.folderId ?? rawBot.id;
    const allocatedId = params.allocateBotId(params.record.id, folderId);
    bots.push({
      ...rawBot,
      id: allocatedId,
      folderId,
      hostId: params.record.id,
    });
    placeFactsByBotId.set(allocatedId, rawPlaceFacts[folderId] ?? []);
    collaborationEventsByBotId.set(allocatedId, rawCollaborationEvents[folderId] ?? []);
    wakeSourcesByBotId.set(allocatedId, rawWakeSources[folderId] ?? []);
  }

  const host = buildSshHostFromRemote({
    record: params.record,
    remoteHost: res.host,
    latencyMs: outcome.latencyMs,
    now: params.now,
  });

  return {
    host,
    bots,
    placeFactsByBotId,
    collaborationEventsByBotId,
    wakeSourcesByBotId,
  };
}

export async function collectSshRemoteBotDetail(params: {
  readonly record: PersistedSshHostRecord;
  readonly folderId: string;
  readonly botId: string;
  readonly context: SshCollectorContext;
  readonly now: number;
}): Promise<Omit<BotDetailBundle, 'interBotMessages'>> {
  assertValidFolderId(params.folderId);
  const { result } = await invokeRemoteWorker<RemoteBotDetailPayload>({
    input: toSshConnectionInput(params.record),
    request: {
      op: 'bot-detail',
      hostId: params.record.id,
      potsHome: params.record.potsHome,
      folderId: params.folderId,
      botId: params.botId,
      now: params.now,
      ...(params.context.pricingCatalog ? { pricingOverrides: params.context.pricingCatalog } : {}),
    },
    context: params.context,
    fallbackErrorCode: 'ERR_NOT_FOUND',
    actionLabel: `获取 Bot ${params.botId} 详情`,
  });
  return result.bundle;
}

export async function collectSshRemoteConversationPage(params: {
  readonly record: PersistedSshHostRecord;
  readonly folderId: string;
  readonly botId: string;
  readonly query: ConversationPageQuery;
  readonly context: SshCollectorContext;
}): Promise<ConversationPageDetail> {
  assertValidFolderId(params.folderId);
  const { result } = await invokeRemoteWorker<RemoteConversationPagePayload>({
    input: toSshConnectionInput(params.record),
    request: {
      op: 'conversation-page',
      hostId: params.record.id,
      potsHome: params.record.potsHome,
      folderId: params.folderId,
      botId: params.botId,
      query: params.query,
      ...(params.context.pricingCatalog ? { pricingOverrides: params.context.pricingCatalog } : {}),
    },
    context: params.context,
    fallbackErrorCode: 'ERR_NOT_FOUND',
    actionLabel: `获取 Bot ${params.botId} 会话分页`,
  });
  return result.page;
}

export async function collectSshBotTracePage(params: {
  readonly record: PersistedSshHostRecord;
  readonly folderId: string;
  readonly botId: string;
  readonly query: TracePageQuery;
  readonly context: SshCollectorContext;
  readonly now: number;
}): Promise<TracePageResult> {
  assertValidFolderId(params.folderId);
  const { result } = await invokeRemoteWorker<RemoteTracePagePayload>({
    input: toSshConnectionInput(params.record),
    request: {
      op: 'trace-page',
      hostId: params.record.id,
      potsHome: params.record.potsHome,
      folderId: params.folderId,
      botId: params.botId,
      query: params.query,
      now: params.now,
      ...(params.context.pricingCatalog ? { pricingOverrides: params.context.pricingCatalog } : {}),
    },
    context: params.context,
    fallbackErrorCode: 'ERR_NOT_FOUND',
    actionLabel: `获取 Bot ${params.botId} 追踪分页`,
  });
  return result.page;
}

export async function collectSshRemoteSubagentTree(params: {
  readonly record: PersistedSshHostRecord;
  readonly folderId: string;
  readonly botId: string;
  readonly filter: SubagentTreeFilter;
  readonly context: SshCollectorContext;
  readonly now: number;
}): Promise<readonly SubagentTaskNode[]> {
  assertValidFolderId(params.folderId);
  const { result } = await invokeRemoteWorker<RemoteSubagentTreePayload>({
    input: toSshConnectionInput(params.record),
    request: {
      op: 'subagent-tree',
      hostId: params.record.id,
      potsHome: params.record.potsHome,
      folderId: params.folderId,
      botId: params.botId,
      filter: params.filter,
      now: params.now,
      ...(params.context.pricingCatalog ? { pricingOverrides: params.context.pricingCatalog } : {}),
    },
    context: params.context,
    fallbackErrorCode: 'ERR_NOT_FOUND',
    actionLabel: `获取 Bot ${params.botId} 子 Agent 树`,
  });
  return result.nodes;
}

export async function collectSshRemoteSubagentSession(params: {
  readonly record: PersistedSshHostRecord;
  readonly folderId: string;
  readonly botId: string;
  readonly childId: string;
  readonly context: SshCollectorContext;
  readonly now: number;
}): Promise<SubagentSessionDetail> {
  assertValidFolderId(params.folderId);
  const { result } = await invokeRemoteWorker<RemoteSubagentSessionPayload>({
    input: toSshConnectionInput(params.record),
    request: {
      op: 'subagent-session',
      hostId: params.record.id,
      potsHome: params.record.potsHome,
      folderId: params.folderId,
      botId: params.botId,
      childId: params.childId,
      now: params.now,
      ...(params.context.pricingCatalog ? { pricingOverrides: params.context.pricingCatalog } : {}),
    },
    context: params.context,
    fallbackErrorCode: 'ERR_NOT_FOUND',
    actionLabel: `获取子 Agent ${params.childId} 会话详情`,
  });
  return result.session;
}

export async function collectSshHostTokensMetric(params: {
  readonly record: PersistedSshHostRecord;
  readonly context: SshCollectorContext;
  readonly now: number;
}): Promise<TokenUsageMetric> {
  const { result } = await invokeRemoteWorker<RemoteTokensPayload>({
    input: toSshConnectionInput(params.record),
    request: {
      op: 'tokens',
      potsHome: params.record.potsHome,
      now: params.now,
      ...(params.context.pricingCatalog ? { pricingOverrides: params.context.pricingCatalog } : {}),
    },
    context: params.context,
    fallbackErrorCode: 'ERR_SSH_REMOTE_NODE',
    actionLabel: `汇总主机 ${params.record.alias} Token 统计`,
  });
  return result.metric;
}

export async function restartSshRemoteBot(params: {
  readonly record: PersistedSshHostRecord;
  readonly folderId: string;
  readonly botId: string;
  readonly context: SshCollectorContext;
  readonly stopWaitMs?: number;
  readonly startWaitMs?: number;
}): Promise<Bot> {
  assertMutablePotsHome({
    connectionMode: 'ssh',
    sshHost: params.record.host,
    potsHome: params.record.potsHome,
    env: params.context.env,
    homeDir: params.context.homeDir,
  });
  assertValidFolderId(params.folderId);

  const protectRealHome =
    isProductionProtectionEnabled(params.context.env) &&
    isLoopbackSshTarget(params.record.host, params.context.env);
  const stopWaitMs = params.stopWaitMs ?? DEFAULT_OPS_STOP_WAIT_MS;
  const startWaitMs = params.startWaitMs ?? DEFAULT_OPS_START_WAIT_MS;
  const execTimeoutMs = Math.max(params.context.timeoutMs, stopWaitMs + startWaitMs + 10_000);

  let lockSet = activeRemoteRestartFoldersByHost.get(params.record.id);
  if (!lockSet) {
    lockSet = new Set<string>();
    activeRemoteRestartFoldersByHost.set(params.record.id, lockSet);
  }
  lockSet.add(params.folderId);

  try {
    const { result } = await invokeRemoteWorker<RemoteRestartBotPayload>({
      input: toSshConnectionInput(params.record),
      request: {
        op: 'restart-bot',
        hostId: params.record.id,
        potsHome: params.record.potsHome,
        folderId: params.folderId,
        botId: params.botId,
        stopWaitMs,
        startWaitMs,
        protectRealHome,
      },
      context: { ...params.context, timeoutMs: execTimeoutMs },
      fallbackErrorCode: 'ERR_OPS_TIMEOUT',
      actionLabel: `重启远端 Bot ${params.botId}`,
    });
    return {
      ...result.bot,
      id: params.botId,
      folderId: params.folderId,
      hostId: params.record.id,
    };
  } finally {
    lockSet.delete(params.folderId);
    if (lockSet.size === 0) {
      activeRemoteRestartFoldersByHost.delete(params.record.id);
    }
  }
}

export async function restartSshRemoteGateway(params: {
  readonly record: PersistedSshHostRecord;
  readonly folderToBotId: Readonly<Record<string, string>>;
  readonly context: SshCollectorContext;
  readonly stopWaitMs?: number;
  readonly startWaitMs?: number;
  readonly now: number;
}): Promise<{ readonly host: Host; readonly updatedBots: readonly Bot[] }> {
  assertMutablePotsHome({
    connectionMode: 'ssh',
    sshHost: params.record.host,
    potsHome: params.record.potsHome,
    env: params.context.env,
    homeDir: params.context.homeDir,
  });

  const protectRealHome =
    isProductionProtectionEnabled(params.context.env) &&
    isLoopbackSshTarget(params.record.host, params.context.env);
  const stopWaitMs = params.stopWaitMs ?? DEFAULT_OPS_STOP_WAIT_MS;
  const startWaitMs = params.startWaitMs ?? DEFAULT_OPS_START_WAIT_MS;
  const execTimeoutMs = Math.max(params.context.timeoutMs, stopWaitMs + startWaitMs * 2 + 10_000);

  const { result, latencyMs } = await invokeRemoteWorker<RemoteRestartGatewayPayload>({
    input: toSshConnectionInput(params.record),
    request: {
      op: 'restart-gateway',
      hostId: params.record.id,
      potsHome: params.record.potsHome,
      folderToBotId: params.folderToBotId,
      stopWaitMs,
      startWaitMs,
      protectRealHome,
    },
    context: { ...params.context, timeoutMs: execTimeoutMs },
    fallbackErrorCode: 'ERR_OPS_TIMEOUT',
    actionLabel: `重启远端主机 ${params.record.alias} Gateway`,
  });

  const host = buildSshHostFromRemote({
    record: params.record,
    remoteHost: result.host,
    latencyMs,
    now: params.now,
  });
  const updatedBots = result.updatedBots.map((bot) => {
    const folderId = bot.folderId ?? bot.id;
    return {
      ...bot,
      id: params.folderToBotId[folderId] ?? bot.id,
      folderId,
      hostId: params.record.id,
    };
  });

  return { host, updatedBots };
}

export const DEFAULT_SSH_COLLECTOR_TIMEOUT_MS = DEFAULT_SSH_TIMEOUT_MS;

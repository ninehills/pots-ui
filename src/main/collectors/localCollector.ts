import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createIpcError } from '../../shared/ipcChannels.js';
import type { ModelPriceEntry } from '../../shared/modelPricing.js';
import {
  formatDisplayPathForHomes,
  formatSecretRef,
  redactJsonText,
  redactSensitivePayload,
  redactText,
} from '../../shared/redact.js';
import type {
  Bot,
  BotChannelBinding,
  BotConfigBundle,
  BotDetailBundle,
  BotRuntimeStatus,
  ChannelPlatform,
  ConversationPageDetail,
  ConversationPageQuery,
  Host,
  LiveSession,
  LocalHomeProbeSummary,
  MemoryIndexItem,
  ServiceManagerKind,
  SubagentSessionDetail,
  SubagentTaskNode,
  SubagentTreeFilter,
  ThinkingLevel,
  TokenUsageMetric,
  TracePageQuery,
  TracePageResult,
} from '../../shared/types/pots.js';
import { expandLocalHome, safeRealpath } from '../safetyGuard.js';
import {
  readBotConversationPage,
  readBotSqliteDetail,
  readBotSqliteOverview,
  readBotSubagentSession,
  readBotSubagentTree,
  readBotTokensMetric,
  readBotTracePage,
  type LiveControlChild,
  type LiveControlContext,
  type RawChannelEventFact,
  type RawPlaceTrafficFact,
  type RawWakeSourceFact,
} from './sqliteReader.js';

const BOT_FOLDER_ID_PATTERN = /^[a-z0-9][a-z0-9_-]*$/;
const RESTARTING_PREFIX = '.restarting-';
const CONTROL_HTTP_TIMEOUT_MS = 1500;
const GATEWAY_VALUE_OPTIONS: ReadonlySet<string> = new Set(['--log-level', '--completions']);
const DEFAULT_CONTEXT_WINDOW_TOKENS = 1_048_576;
const DEFAULT_COMPACT_TOKENS = 983_040;

const DEFAULT_BOT_SETTINGS: BotConfigBundle['parsedBotJson']['settings'] = {
  debounceMs: 3000,
  debounceMaxMs: 20_000,
  judgeThreshold: 0.5,
  judgeContextMessages: 20,
  maxChildren: 50,
  autoMemory: true,
  memoryExtraction: false,
  memoryTidy: true,
  compaction: {},
};

export interface LiveControlStatus {
  readonly id?: string;
  readonly version?: string;
  readonly name?: string;
  readonly model?: string;
  readonly judge?: string;
  readonly busy?: boolean;
  readonly children?: number;
  readonly lastError?: string;
  readonly holds?: readonly {
    readonly model?: string;
    readonly cause?: string;
    readonly since?: number;
    readonly until?: number;
    readonly nextCheckAt?: number;
    readonly lastError?: string;
    readonly why?: string;
  }[];
  readonly channels?: readonly {
    readonly id?: string;
    readonly me?: string;
  }[];
}

export interface LocalBotDescriptor {
  readonly botId: string;
  readonly folderId: string;
  readonly hostId: string;
  readonly potsHome: string;
  readonly botDir: string;
  readonly dbPath: string;
}

export interface LocalHostCollectionResult {
  readonly host: Host;
  readonly bots: readonly Bot[];
  readonly botDescriptors: readonly LocalBotDescriptor[];
  readonly placeFactsByBotId: ReadonlyMap<string, readonly RawPlaceTrafficFact[]>;
  readonly collaborationEventsByBotId: ReadonlyMap<string, readonly RawChannelEventFact[]>;
  readonly wakeSourcesByBotId: ReadonlyMap<string, readonly RawWakeSourceFact[]>;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return undefined;
  }
  return value as Record<string, unknown>;
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function asBoolean(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

function normalizeThinking(value: unknown): ThinkingLevel {
  switch (value) {
    case 'off':
    case 'minimal':
    case 'low':
    case 'medium':
    case 'high':
    case 'xhigh':
    case 'max':
      return value;
    default:
      return 'medium';
  }
}

function normalizePlatform(value: unknown): ChannelPlatform {
  switch (value) {
    case 'slack':
    case 'discord':
    case 'telegram':
    case 'feishu':
    case 'wechat':
    case 'email':
    case 'teams':
    case 'whatsapp':
    case 'terminal':
      return value;
    default:
      return 'terminal';
  }
}

export function resolveControlSocketPath(
  botDir: string,
  options?: { readonly platform?: NodeJS.Platform; readonly tmpDir?: string },
): string {
  const platform = options?.platform ?? process.platform;
  const tmpDir = options?.tmpDir ?? os.tmpdir();
  const hash = createHash('sha256')
    .update(platform === 'win32' ? botDir.toLowerCase() : botDir)
    .digest('hex')
    .slice(0, 16);
  const name = `pots-${hash}`;
  if (platform === 'win32') {
    return `\\\\.\\pipe\\${name}`;
  }
  const direct = path.join(botDir, 'control.sock');
  // macOS Unix socket path ceiling is 104 bytes; mirror pi-durable-bot's 100-byte fallback threshold.
  return Buffer.byteLength(direct) < 100 ? direct : path.join(tmpDir, `${name}.sock`);
}

export async function probeControlSocketGet<T>(
  socketPath: string,
  requestPath: '/status' | '/context' | '/children',
  timeoutMs: number,
): Promise<T | undefined> {
  if (process.platform !== 'win32' && !fs.existsSync(socketPath)) {
    return undefined;
  }

  return new Promise<T | undefined>((resolve) => {
    let settled = false;
    const finish = (value: T | undefined): void => {
      if (settled) return;
      settled = true;
      resolve(value);
    };

    const req = http.request(
      {
        socketPath,
        method: 'GET',
        path: requestPath,
        timeout: timeoutMs,
        agent: false,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          try {
            const raw = Buffer.concat(chunks).toString('utf8');
            const parsed = asRecord(JSON.parse(raw));
            if (parsed?.ok === true && parsed.result !== undefined && parsed.result !== null) {
              finish(parsed.result as T);
              return;
            }
            finish(undefined);
          } catch {
            finish(undefined);
          }
        });
      },
    );

    req.on('timeout', () => {
      req.destroy();
      finish(undefined);
    });
    req.on('error', () => {
      finish(undefined);
    });
    req.end();
  });
}

export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const rec = asRecord(error);
    return rec?.code === 'EPERM';
  }
}

export function readProcessCommandLine(pid: number): readonly string[] | undefined {
  try {
    if (process.platform === 'linux') {
      return fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter(Boolean);
    }
    if (process.platform === 'win32') {
      return undefined;
    }
    const line = execFileSync('ps', ['-ww', '-p', String(pid), '-o', 'command='], {
      encoding: 'utf8',
      timeout: 3000,
    });
    return [...line.matchAll(/"([^"]*)"|(\S+)/g)]
      .map((match) => match[1] ?? match[2] ?? '')
      .filter((item) => item.length > 0);
  } catch {
    return undefined;
  }
}

export function isGatewayCommandLine(args: readonly string[]): boolean {
  const entry = args.findIndex((arg) => {
    const baseName = arg.split(/[\\/]/).pop() ?? '';
    return (
      /^pots(?:\.[cm]?[jt]s|\.cmd)$/i.test(baseName) ||
      (/^pots$/i.test(baseName) && baseName !== arg)
    );
  });
  if (entry < 0) {
    return false;
  }
  for (let i = entry + 1; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg.startsWith('-')) {
      return arg === 'start';
    }
    if (GATEWAY_VALUE_OPTIONS.has(arg)) {
      i += 1;
    }
  }
  return false;
}

export function inspectGatewayProcess(potsHome: string): {
  readonly running: boolean;
  readonly pid?: number;
} {
  const pidFile = path.join(potsHome, 'gateway.pid');
  if (!fs.existsSync(pidFile)) {
    return { running: false };
  }
  const raw = fs.readFileSync(pidFile, 'utf8').trim();
  const pid = Number(raw);
  if (!Number.isInteger(pid) || pid <= 0) {
    return { running: false };
  }
  if (!isProcessAlive(pid)) {
    return { running: false };
  }
  const args = readProcessCommandLine(pid);
  if (args && args.length > 0 && !isGatewayCommandLine(args)) {
    return { running: false };
  }
  return { running: true, pid };
}

export function parsePotsBinShim(potsHome: string): {
  readonly nodeBin: string;
  readonly potsEntry: string;
} | undefined {
  const binPath = path.join(potsHome, 'bin', 'pots');
  if (!fs.existsSync(binPath)) {
    return undefined;
  }
  try {
    const content = fs.readFileSync(binPath, 'utf8');
    const match = /exec\s+"([^"]+)"\s+"([^"]+)"/.exec(content);
    if (!match) {
      return undefined;
    }
    return { nodeBin: match[1], potsEntry: match[2] };
  } catch {
    return undefined;
  }
}

export function detectPackageVersionFromBin(potsHome: string): string | undefined {
  const shim = parsePotsBinShim(potsHome);
  if (!shim) {
    return undefined;
  }
  const candidates = [
    path.resolve(path.dirname(shim.potsEntry), '../../package.json'),
    path.resolve(path.dirname(shim.potsEntry), '../package.json'),
  ];
  for (const pkgPath of candidates) {
    if (!fs.existsSync(pkgPath)) {
      continue;
    }
    try {
      const parsed = asRecord(JSON.parse(fs.readFileSync(pkgPath, 'utf8')));
      const version = asString(parsed?.version);
      if (version) {
        return version;
      }
    } catch {
      continue;
    }
  }
  return undefined;
}

export function detectServiceManagerBinding(
  potsHome: string,
  homeDir: string,
): { readonly serviceInstalled: boolean; readonly serviceKind: ServiceManagerKind } {
  const realTarget = safeRealpath(potsHome);

  if (process.platform === 'darwin') {
    const plistPath = path.join(homeDir, 'Library/LaunchAgents/io.github.crokily.pots.plist');
    if (fs.existsSync(plistPath)) {
      try {
        const content = fs.readFileSync(plistPath, 'utf8');
        const match = /<key>WorkingDirectory<\/key>\s*<string>([^<]+)<\/string>/.exec(content);
        if (match && safeRealpath(match[1].trim()) === realTarget) {
          return { serviceInstalled: true, serviceKind: 'launchd' };
        }
      } catch {
        // 无法读取 plist 时按未绑定系统服务处理
      }
    }
    return { serviceInstalled: false, serviceKind: 'launchd' };
  }

  if (process.platform === 'linux') {
    const userUnit = path.join(homeDir, '.config/systemd/user/pots.service');
    if (fs.existsSync(userUnit)) {
      try {
        const content = fs.readFileSync(userUnit, 'utf8');
        const match = /^WorkingDirectory=(.+)$/m.exec(content);
        if (match && safeRealpath(match[1].trim()) === realTarget) {
          return { serviceInstalled: true, serviceKind: 'systemd --user' };
        }
      } catch {
        // 忽略读取异常
      }
    }
    const systemUnit = '/etc/systemd/system/pots.service';
    if (fs.existsSync(systemUnit)) {
      try {
        const content = fs.readFileSync(systemUnit, 'utf8');
        const match = /^WorkingDirectory=(.+)$/m.exec(content);
        if (match && safeRealpath(match[1].trim()) === realTarget) {
          return { serviceInstalled: true, serviceKind: 'systemd' };
        }
      } catch {
        // 忽略读取异常
      }
    }
    return { serviceInstalled: false, serviceKind: 'systemd --user' };
  }

  return { serviceInstalled: false, serviceKind: 'Task Scheduler' };
}

function readPageServerPort(potsHome: string): number | undefined {
  const settingsPath = path.join(potsHome, 'settings.json');
  if (!fs.existsSync(settingsPath)) {
    return undefined;
  }
  try {
    const parsed = asRecord(JSON.parse(fs.readFileSync(settingsPath, 'utf8')));
    return asNumber(parsed?.pagePort);
  } catch {
    return undefined;
  }
}

export function recoverOrphanedRestartingFolders(
  potsHome: string,
  activeRestartFolderKeys: ReadonlySet<string>,
): void {
  const botsDir = path.join(potsHome, 'bots');
  if (!fs.existsSync(botsDir)) {
    return;
  }
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(botsDir, { withFileTypes: true });
  } catch {
    return;
  }

  const realHome = safeRealpath(potsHome);
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith(RESTARTING_PREFIX)) {
      continue;
    }
    const folderId = entry.name.slice(RESTARTING_PREFIX.length);
    if (!BOT_FOLDER_ID_PATTERN.test(folderId)) {
      continue;
    }
    const lockKey = `${realHome}::${folderId}`;
    if (activeRestartFolderKeys.has(lockKey)) {
      continue;
    }
    const targetPath = path.join(botsDir, folderId);
    if (fs.existsSync(targetPath)) {
      continue;
    }
    try {
      fs.renameSync(path.join(botsDir, entry.name), targetPath);
    } catch {
      // 恢复冲突时等待下轮扫描重试
    }
  }
}

function isPathWithinRoot(rootDir: string, targetPath: string): boolean {
  const relative = path.relative(rootDir, targetPath);
  return relative.length > 0 && !relative.startsWith('..') && !path.isAbsolute(relative);
}

function hasParentTraversalSegment(rawPath: string): boolean {
  return rawPath.split(/[/\\]+/).some((segment) => segment === '..');
}

function buildDisplayHomeCandidates(displayHomeDir: string, homeDir: string): string[] {
  const candidates: string[] = [];
  const push = (dir: string): void => {
    if (dir.length > 0 && !candidates.includes(dir)) {
      candidates.push(dir);
    }
  };
  push(displayHomeDir);
  if (displayHomeDir.length > 0) {
    push(safeRealpath(displayHomeDir));
  }
  push(homeDir);
  if (homeDir.length > 0) {
    push(safeRealpath(homeDir));
  }
  return candidates;
}

function formatCollectorDisplayPath(
  targetPath: string,
  displayHomeDir: string,
  homeDir: string,
): string {
  const candidates = buildDisplayHomeCandidates(displayHomeDir, homeDir);
  const direct = formatDisplayPathForHomes(targetPath, candidates);
  if (direct !== targetPath) {
    return direct;
  }
  if (path.isAbsolute(targetPath)) {
    const realTarget = safeRealpath(targetPath);
    if (realTarget !== targetPath) {
      const foldedReal = formatDisplayPathForHomes(realTarget, candidates);
      if (foldedReal !== realTarget) {
        return foldedReal;
      }
    }
  }
  return targetPath;
}

function checkSecretFileExists(
  potsHome: string,
  rawSecretRef: string,
  homeDir: string,
  displayHomeDir: string,
): string {
  const trimmed = rawSecretRef.trim();
  if (trimmed.length === 0 || trimmed.includes('\0') || hasParentTraversalSegment(trimmed)) {
    return formatSecretRef('invalid', false);
  }

  const resolvedPotsHome = path.resolve(potsHome);
  const resolvedHomeDir = homeDir.length > 0 ? path.resolve(homeDir) : '';
  const secretsRoot = path.resolve(resolvedPotsHome, 'secrets');

  let candidate: string;
  if (trimmed === '~' || trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    if (resolvedHomeDir.length === 0) {
      return formatSecretRef('invalid', false);
    }
    candidate = path.resolve(expandLocalHome(trimmed.replace(/\\/g, '/'), resolvedHomeDir));
  } else if (path.isAbsolute(trimmed)) {
    candidate = path.resolve(trimmed);
  } else {
    const cleanRel = trimmed.replace(/^secrets[/\\]/, '');
    candidate = path.resolve(secretsRoot, cleanRel);
  }

  if (isPathWithinRoot(resolvedPotsHome, candidate)) {
    const displayRef = path.relative(resolvedPotsHome, candidate).replace(/\\/g, '/');
    // 严格只探测存在性，严禁读取凭据文件任何字节
    return formatSecretRef(displayRef, fs.existsSync(candidate));
  }

  if (resolvedHomeDir.length > 0 && isPathWithinRoot(resolvedHomeDir, candidate)) {
    const displayRef = formatCollectorDisplayPath(candidate, displayHomeDir, resolvedHomeDir);
    // 严格只探测存在性，严禁读取凭据文件任何字节
    return formatSecretRef(displayRef, fs.existsSync(candidate));
  }

  return formatSecretRef(path.basename(candidate) || 'invalid', false);
}

function normalizeHomePathsDeep(
  value: unknown,
  displayHomeDir: string,
  homeDir: string,
): unknown {
  if (typeof value === 'string') {
    return formatCollectorDisplayPath(value, displayHomeDir, homeDir);
  }
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => normalizeHomePathsDeep(item, displayHomeDir, homeDir));
  }
  const output: Record<string, unknown> = {};
  for (const [key, entryValue] of Object.entries(value)) {
    output[key] = normalizeHomePathsDeep(entryValue, displayHomeDir, homeDir);
  }
  return output;
}

function sanitizeRawBotJson(params: {
  readonly rawText: string;
  readonly potsHome: string;
  readonly homeDir: string;
  readonly displayHomeDir: string;
}): string {
  try {
    const parsed: unknown = JSON.parse(params.rawText);
    const root = asRecord(parsed);
    if (!root) {
      return redactJsonText(params.rawText, 2);
    }
    const redacted = redactSensitivePayload(root);
    if (Array.isArray(redacted.channels)) {
      redacted.channels = redacted.channels.map((item) => {
        const rec = asRecord(item);
        if (!rec) {
          return item;
        }
        const next: Record<string, unknown> = { ...rec };
        if (typeof next.secrets === 'string' && next.secrets.trim().length > 0) {
          next.secrets = checkSecretFileExists(
            params.potsHome,
            next.secrets,
            params.homeDir,
            params.displayHomeDir,
          );
        } else if (Array.isArray(next.secrets)) {
          next.secrets = next.secrets.map((entry) =>
            typeof entry === 'string' && entry.trim().length > 0
              ? checkSecretFileExists(params.potsHome, entry, params.homeDir, params.displayHomeDir)
              : entry,
          );
        }
        return next;
      });
    }
    const vncRec = asRecord(redacted.vnc);
    if (vncRec && typeof vncRec.passwordFile === 'string' && vncRec.passwordFile.trim().length > 0) {
      redacted.vnc = {
        ...vncRec,
        passwordFile: checkSecretFileExists(
          params.potsHome,
          vncRec.passwordFile,
          params.homeDir,
          params.displayHomeDir,
        ),
      };
    }
    const normalized = normalizeHomePathsDeep(redacted, params.displayHomeDir, params.homeDir);
    return JSON.stringify(normalized, null, 2);
  } catch {
    let redactedText = redactJsonText(params.rawText, 2);
    for (const candidate of buildDisplayHomeCandidates(params.displayHomeDir, params.homeDir)) {
      const normalizedHome = candidate.endsWith('/') ? candidate.slice(0, -1) : candidate;
      if (normalizedHome.length > 0) {
        redactedText = redactedText.split(normalizedHome).join('~');
      }
    }
    return redactedText;
  }
}

function readOptionalTextFile(filePath: string): string {
  if (!fs.existsSync(filePath)) {
    return '';
  }
  try {
    return redactText(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return '';
  }
}

function parseMemoryIndexLines(markdown: string, scope: 'bot' | 'shared'): MemoryIndexItem[] {
  const items: MemoryIndexItem[] = [];
  const lines = markdown.split(/\r?\n/);
  const linkPattern = /^\s*[-*]\s+\[([^\]]+)\]\(([^)]+)\)\s*(?:[—–:-]\s*(.*))?$/;

  for (const line of lines) {
    const match = linkPattern.exec(line);
    if (!match) {
      continue;
    }
    const title = redactText(match[1].trim());
    const fileName = match[2].trim();
    const rawSummary = redactText((match[3] ?? '').trim());
    const expiresMatch = /\bexpires?[:\s]+(\d{4}-\d{2}-\d{2})/i.exec(rawSummary);
    items.push({
      title,
      fileName,
      summary: rawSummary,
      scope,
      ...(expiresMatch ? { expires: expiresMatch[1] } : {}),
    });
  }
  return items;
}

function parseBotDefinitionFiles(params: {
  readonly potsHome: string;
  readonly botDir: string;
  readonly folderId: string;
  readonly botId: string;
  readonly homeDir: string;
  readonly displayHomeDir?: string;
  readonly liveStatus?: LiveControlStatus;
}): {
  readonly parsedName: string;
  readonly model: string;
  readonly thinking: ThinkingLevel;
  readonly judge: string;
  readonly channels: readonly BotChannelBinding[];
  readonly hasDefinitionError: boolean;
  readonly definitionError?: string;
  readonly configBundle: BotConfigBundle;
} {
  const defPath = path.join(params.botDir, 'bot.json');
  const errPath = path.join(params.botDir, 'bot.json.error');
  const definitionErrorRaw = fs.existsSync(errPath) ? readOptionalTextFile(errPath).trim() : '';
  let rawText = '{}';
  let parseError = definitionErrorRaw;
  let parsedRoot: Record<string, unknown> = {};

  if (fs.existsSync(defPath)) {
    try {
      rawText = fs.readFileSync(defPath, 'utf8');
      const jsonParsed = asRecord(JSON.parse(rawText));
      if (jsonParsed) {
        parsedRoot = jsonParsed;
      } else {
        parseError = parseError || 'bot.json 根节点不是 JSON 对象';
      }
    } catch (error) {
      parseError = parseError || (error instanceof Error ? error.message : String(error));
    }
  } else {
    parseError = parseError || '缺少 bot.json';
  }

  const liveChannelSelfById = new Map<string, string>();
  for (const ch of params.liveStatus?.channels ?? []) {
    if (ch.id && ch.me) {
      liveChannelSelfById.set(ch.id, ch.me);
    }
  }

  const rawChannels = Array.isArray(parsedRoot.channels) ? parsedRoot.channels : [];
  const channels: BotChannelBinding[] = [];
  for (const item of rawChannels) {
    const rec = asRecord(item);
    if (!rec) continue;
    const id = asString(rec.id);
    if (!id) continue;
    const type = normalizePlatform(rec.type);
    const wakeFrom = Array.isArray(rec.wakeFrom)
      ? rec.wakeFrom.filter((entry): entry is string => typeof entry === 'string')
      : undefined;

    let secretsMasked: string | undefined;
    const effectiveDisplayHomeDir = params.displayHomeDir ?? params.homeDir;
    if (typeof rec.secrets === 'string' && rec.secrets.trim().length > 0) {
      secretsMasked = checkSecretFileExists(
        params.potsHome,
        rec.secrets,
        params.homeDir,
        effectiveDisplayHomeDir,
      );
    } else if (Array.isArray(rec.secrets)) {
      const refs = rec.secrets
        .filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0)
        .map((entry) =>
          checkSecretFileExists(params.potsHome, entry, params.homeDir, effectiveDisplayHomeDir),
        );
      if (refs.length > 0) {
        secretsMasked = refs.join(', ');
      }
    }

    const selfAddress = liveChannelSelfById.get(id) ?? asString(rec.address) ?? asString(rec.email);
    const connected = params.liveStatus !== undefined && (liveChannelSelfById.has(id) || type === 'terminal');

    channels.push({
      id,
      type,
      ...(selfAddress ? { selfAddress } : {}),
      connected,
      ...(secretsMasked ? { secretsMasked } : {}),
      ...(wakeFrom ? { wakeFrom } : {}),
    });
  }

  const name = asString(parsedRoot.name)?.trim() || params.folderId;
  const model = asString(parsedRoot.model)?.trim() || params.liveStatus?.model || 'unknown';
  const thinking = normalizeThinking(parsedRoot.thinking);
  const judge = asString(parsedRoot.judge)?.trim() || params.liveStatus?.judge || 'off';

  const screenRec = asRecord(parsedRoot.screen);
  const screen: Record<string, string> | undefined = screenRec
    ? Object.fromEntries(
        Object.entries(screenRec)
          .filter((entry): entry is [string, string] => typeof entry[1] === 'string')
          .map(([key, value]) => [key, redactText(value)]),
      )
    : undefined;

  const vncRec = asRecord(parsedRoot.vnc);
  const vncPort = asNumber(vncRec?.port);
  const vncPasswordFile = asString(vncRec?.passwordFile);
  const vnc =
    vncPort !== undefined
      ? {
          port: vncPort,
          ...(vncPasswordFile
            ? {
                passwordFileMasked: checkSecretFileExists(
                  params.potsHome,
                  vncPasswordFile,
                  params.homeDir,
                  params.displayHomeDir ?? params.homeDir,
                ),
              }
            : {}),
        }
      : undefined;

  const outageRec = asRecord(parsedRoot.outage);
  const outage: Record<string, string> | undefined = outageRec
    ? Object.fromEntries(
        Object.entries(outageRec)
          .filter((entry): entry is [string, string] => typeof entry[1] === 'string')
          .map(([key, value]) => [key, redactText(value)]),
      )
    : undefined;

  const settingsRec = asRecord(parsedRoot.settings);
  const compactionRec = asRecord(settingsRec?.compaction);
  const settings: BotConfigBundle['parsedBotJson']['settings'] = {
    debounceMs: asNumber(settingsRec?.debounceMs) ?? DEFAULT_BOT_SETTINGS.debounceMs,
    debounceMaxMs: asNumber(settingsRec?.debounceMaxMs) ?? DEFAULT_BOT_SETTINGS.debounceMaxMs,
    judgeThreshold: asNumber(settingsRec?.judgeThreshold) ?? DEFAULT_BOT_SETTINGS.judgeThreshold,
    judgeContextMessages:
      asNumber(settingsRec?.judgeContextMessages) ?? DEFAULT_BOT_SETTINGS.judgeContextMessages,
    maxChildren: asNumber(settingsRec?.maxChildren) ?? DEFAULT_BOT_SETTINGS.maxChildren,
    autoMemory: asBoolean(settingsRec?.autoMemory) ?? DEFAULT_BOT_SETTINGS.autoMemory,
    memoryExtraction:
      asBoolean(settingsRec?.memoryExtraction) ?? DEFAULT_BOT_SETTINGS.memoryExtraction,
    memoryTidy: asBoolean(settingsRec?.memoryTidy) ?? DEFAULT_BOT_SETTINGS.memoryTidy,
    compaction: {
      ...(asNumber(compactionRec?.reserveTokens) !== undefined
        ? { reserveTokens: asNumber(compactionRec?.reserveTokens) }
        : {}),
      ...(asNumber(compactionRec?.keepRecentTokens) !== undefined
        ? { keepRecentTokens: asNumber(compactionRec?.keepRecentTokens) }
        : {}),
      ...(asNumber(compactionRec?.backgroundTokens) !== undefined
        ? { backgroundTokens: asNumber(compactionRec?.backgroundTokens) }
        : {}),
    },
  };

  const botMemoryMd = readOptionalTextFile(path.join(params.botDir, 'memory', 'MEMORY.md'));
  const sharedMemoryMd = readOptionalTextFile(path.join(params.potsHome, 'memory', 'MEMORY.md'));
  const memoryIndex: MemoryIndexItem[] = [
    ...parseMemoryIndexLines(botMemoryMd, 'bot'),
    ...parseMemoryIndexLines(sharedMemoryMd, 'shared'),
  ];

  const rawMemoryMd = [
    botMemoryMd.trim() ? `# Bot Memory\n${botMemoryMd.trim()}` : '',
    sharedMemoryMd.trim() ? `# Shared Memory\n${sharedMemoryMd.trim()}` : '',
  ]
    .filter((section) => section.length > 0)
    .join('\n\n');

  const effectiveDisplayHomeDir = params.displayHomeDir ?? params.homeDir;
  const definitionError = parseError.length > 0 ? redactText(parseError) : undefined;
  const configBundle: BotConfigBundle = {
    botId: params.botId,
    folderPath: formatCollectorDisplayPath(params.botDir, effectiveDisplayHomeDir, params.homeDir),
    ...(definitionError ? { definitionError } : {}),
    rawBotJson: sanitizeRawBotJson({
      rawText,
      potsHome: params.potsHome,
      homeDir: params.homeDir,
      displayHomeDir: effectiveDisplayHomeDir,
    }),
    parsedBotJson: {
      name,
      model,
      thinking,
      judge,
      channels,
      ...(screen ? { screen } : {}),
      ...(vnc ? { vnc } : {}),
      ...(outage ? { outage } : {}),
      settings,
    },
    agentsMd: readOptionalTextFile(path.join(params.botDir, 'AGENTS.md')),
    responsibilitiesMd: readOptionalTextFile(path.join(params.botDir, 'responsibilities.md')),
    notesMd: readOptionalTextFile(path.join(params.botDir, 'notes.md')),
    memoryIndex,
    rawMemoryMd,
  };

  return {
    parsedName: name,
    model,
    thinking,
    judge,
    channels,
    hasDefinitionError: Boolean(definitionError),
    ...(definitionError ? { definitionError } : {}),
    configBundle,
  };
}

function extractLiveModelHold(
  liveStatus: LiveControlStatus | undefined,
): LiveSession['modelHold'] | undefined {
  const firstHold = liveStatus?.holds?.[0];
  if (!firstHold || !firstHold.model) {
    return undefined;
  }
  const cause: NonNullable<LiveSession['modelHold']>['cause'] =
    firstHold.cause === 'quota' ||
    firstHold.cause === 'rate_limit' ||
    firstHold.cause === 'login' ||
    firstHold.cause === 'provider_down'
      ? firstHold.cause
      : 'provider_down';
  return {
    model: firstHold.model,
    cause,
    since: firstHold.since ?? Date.now(),
    ...(firstHold.until !== undefined ? { until: firstHold.until } : {}),
    ...(firstHold.nextCheckAt !== undefined ? { nextCheckAt: firstHold.nextCheckAt } : {}),
    lastError: redactText(firstHold.lastError ?? firstHold.why ?? '模型暂不可用'),
  };
}

export function listBotFolderIds(potsHome: string): string[] {
  const botsDir = path.join(potsHome, 'bots');
  if (!fs.existsSync(botsDir)) {
    return [];
  }
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(botsDir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((entry) => entry.isDirectory() && BOT_FOLDER_ID_PATTERN.test(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));
}

export function probeLocalHomeSummary(params: {
  readonly hostId: string;
  readonly physicalPath: string;
  readonly displayPath: string;
}): LocalHomeProbeSummary {
  const exists = fs.existsSync(params.physicalPath);
  if (!exists) {
    return {
      hostId: params.hostId,
      potsHome: params.displayPath,
      displayPath: params.displayPath,
      exists: false,
      gatewayRunning: false,
      botCount: 0,
    };
  }
  const gw = inspectGatewayProcess(params.physicalPath);
  const botFolders = listBotFolderIds(params.physicalPath);
  return {
    hostId: params.hostId,
    potsHome: params.displayPath,
    displayPath: params.displayPath,
    exists: true,
    gatewayRunning: gw.running,
    botCount: botFolders.length,
  };
}

export async function collectLocalHostSnapshot(params: {
  readonly hostId: string;
  readonly potsHome: string;
  readonly homeDir: string;
  readonly displayHomeDir?: string;
  readonly hostAliasOverride?: string;
  readonly hostnameOverride?: string;
  readonly activeRestartFolderKeys: ReadonlySet<string>;
  readonly allocateBotId: (hostId: string, folderId: string) => string;
  readonly pricingCatalog?: Readonly<Record<string, ModelPriceEntry>>;
  readonly now: number;
}): Promise<LocalHostCollectionResult> {
  recoverOrphanedRestartingFolders(params.potsHome, params.activeRestartFolderKeys);

  const exists = fs.existsSync(params.potsHome);
  const gw = exists ? inspectGatewayProcess(params.potsHome) : { running: false };
  const serviceInfo = detectServiceManagerBinding(params.potsHome, params.homeDir);
  const pageServerPort = exists ? readPageServerPort(params.potsHome) : undefined;
  const folderIds = exists ? listBotFolderIds(params.potsHome) : [];

  const bots: Bot[] = [];
  const botDescriptors: LocalBotDescriptor[] = [];
  const placeFactsByBotId = new Map<string, readonly RawPlaceTrafficFact[]>();
  const collaborationEventsByBotId = new Map<string, readonly RawChannelEventFact[]>();
  const wakeSourcesByBotId = new Map<string, readonly RawWakeSourceFact[]>();

  const liveVersions: string[] = [];
  const sqliteVersions: string[] = [];
  let respondingBotsCount = 0;

  for (const folderId of folderIds) {
    const botId = params.allocateBotId(params.hostId, folderId);
    const botDir = path.join(params.potsHome, 'bots', folderId);
    const dbPath = path.join(botDir, 'bot.sqlite');
    const socketPath = resolveControlSocketPath(botDir);

    const [liveStatus, liveContext, liveChildrenPayload] = await Promise.all([
      probeControlSocketGet<LiveControlStatus>(socketPath, '/status', CONTROL_HTTP_TIMEOUT_MS),
      probeControlSocketGet<LiveControlContext>(socketPath, '/context', CONTROL_HTTP_TIMEOUT_MS),
      probeControlSocketGet<{ readonly children?: readonly LiveControlChild[] }>(
        socketPath,
        '/children',
        CONTROL_HTTP_TIMEOUT_MS,
      ),
    ]);

    if (liveStatus) {
      respondingBotsCount += 1;
      if (liveStatus.version) {
        liveVersions.push(liveStatus.version);
      }
    }

    const parsedDef = parseBotDefinitionFiles({
      potsHome: params.potsHome,
      botDir,
      folderId,
      botId,
      homeDir: params.homeDir,
      displayHomeDir: params.displayHomeDir,
      liveStatus,
    });

    const controlChildrenLoaded = liveChildrenPayload !== undefined;
    const overview = readBotSqliteOverview({
      dbPath,
      botId,
      botModel: parsedDef.model,
      botThinking: parsedDef.thinking,
      liveChildren: liveChildrenPayload?.children,
      controlChildrenLoaded,
      gatewayRunning: gw.running,
      pricingCatalog: params.pricingCatalog,
      now: params.now,
    });

    if (overview.promptVersion) {
      sqliteVersions.push(overview.promptVersion);
    }

    const activeRestartKey = `${safeRealpath(params.potsHome)}::${folderId}`;
    let status: BotRuntimeStatus;
    let statusReason: string | undefined;

    if (params.activeRestartFolderKeys.has(activeRestartKey)) {
      status = 'restarting';
      statusReason = '正在执行平滑重启';
    } else if (parsedDef.hasDefinitionError) {
      status = 'error';
      statusReason = parsedDef.definitionError;
    } else if (liveStatus?.lastError) {
      status = 'error';
      statusReason = redactText(liveStatus.lastError);
    } else if (overview.degradedReason) {
      status = 'error';
      statusReason = overview.degradedReason;
    } else if (!gw.running && !liveStatus) {
      status = 'offline';
      statusReason = 'Gateway 未运行';
    } else if (!liveStatus) {
      status = 'offline';
      statusReason = 'control.sock 未响应，已降级为只读 SQLite 采集';
    } else if (liveStatus.busy || overview.workingActive || (liveStatus.children ?? 0) > 0) {
      status = 'working';
    } else if (liveStatus.holds && liveStatus.holds.length > 0) {
      status = 'waiting';
      statusReason = redactText(liveStatus.holds[0].why ?? liveStatus.holds[0].lastError ?? '模型限流等待中');
    } else if (overview.pendingTimersCount > 0) {
      status = 'waiting';
    } else {
      status = 'idle';
    }

    const bot: Bot = {
      id: botId,
      folderId,
      hostId: params.hostId,
      name: parsedDef.parsedName,
      status,
      ...(statusReason ? { statusReason } : {}),
      model: parsedDef.model,
      thinking: parsedDef.thinking,
      judge: parsedDef.judge,
      context: {
        usedTokens: liveContext?.used ?? overview.estimatedUsedTokens,
        windowTokens: liveContext?.window ?? DEFAULT_CONTEXT_WINDOW_TOKENS,
        compactAtTokens: liveContext?.compactAt ?? DEFAULT_COMPACT_TOKENS,
        pageIndex: overview.pageIndex,
        ...(overview.lastTurnPageAt !== undefined ? { lastTurnPageAt: overview.lastTurnPageAt } : {}),
      },
      activeChildrenCount: controlChildrenLoaded
        ? overview.activeChildrenCount
        : (liveStatus?.children ?? overview.activeChildrenCount),
      totalSubagentsCount: overview.totalSubagentsCount,
      pendingTimersCount: overview.pendingTimersCount,
      tokenSummary24h: overview.tokenSummary24h,
      channels: parsedDef.channels,
      hasDefinitionError: parsedDef.hasDefinitionError,
    };

    bots.push(bot);
    botDescriptors.push({
      botId,
      folderId,
      hostId: params.hostId,
      potsHome: params.potsHome,
      botDir,
      dbPath,
    });
    placeFactsByBotId.set(botId, overview.placeFacts);
    collaborationEventsByBotId.set(botId, overview.collaborationEvents);
    wakeSourcesByBotId.set(botId, overview.wakeSources);
  }

  const version =
    liveVersions[0] ??
    detectPackageVersionFromBin(params.potsHome) ??
    sqliteVersions[0] ??
    'unknown';

  const shortHostname = os.hostname().split('.')[0] || 'local';
  const alias =
    params.hostAliasOverride ??
    (params.hostId === 'local' ? shortHostname : `${shortHostname} (${params.hostId})`);
  const hostname = params.hostnameOverride ?? os.hostname();
  const effectiveDisplayHomeDir = params.displayHomeDir ?? params.homeDir;
  const osDescription = `${os.type()} ${os.release()} (${os.arch()})`;
  const reachability: Host['reachability'] = !exists
    ? 'offline'
    : gw.running || respondingBotsCount > 0
      ? 'online'
      : folderIds.length > 0
        ? 'degraded'
        : 'online';

  const displayPotsHome = formatCollectorDisplayPath(
    params.potsHome,
    effectiveDisplayHomeDir,
    params.homeDir,
  );

  const host: Host = {
    id: params.hostId,
    alias,
    hostname,
    osDescription,
    connectionMode: 'local',
    potsHome: displayPotsHome,
    reachability,
    collectionStatus: exists ? 'ok' : 'error',
    ...(exists
      ? {}
      : {
          collectionError: {
            code: 'ERR_POTS_HOME_MISSING',
            summary: '未找到 POTS_HOME 目录',
            detail: `目录不存在: ${displayPotsHome}`,
            at: params.now,
          },
        }),
    gateway: {
      running: gw.running,
      ...(gw.pid !== undefined ? { pid: gw.pid } : {}),
      version,
      serviceInstalled: serviceInfo.serviceInstalled,
      serviceKind: serviceInfo.serviceKind,
      ...(pageServerPort !== undefined ? { pageServerPort } : {}),
      lastScanAt: params.now,
      ...(gw.running ? { lastAliveAt: params.now } : {}),
    },
  };

  return {
    host,
    bots,
    botDescriptors,
    placeFactsByBotId,
    collaborationEventsByBotId,
    wakeSourcesByBotId,
  };
}

export async function collectLocalBotDetail(params: {
  readonly descriptor: LocalBotDescriptor;
  readonly homeDir: string;
  readonly displayHomeDir?: string;
  readonly pricingCatalog?: Readonly<Record<string, ModelPriceEntry>>;
  readonly now: number;
}): Promise<{
  readonly bundle: Omit<BotDetailBundle, 'interBotMessages'>;
  readonly collaborationEvents: readonly RawChannelEventFact[];
  readonly wakeSources: readonly RawWakeSourceFact[];
}> {
  if (!fs.existsSync(params.descriptor.botDir)) {
    throw createIpcError('ERR_NOT_FOUND', `未找到 Bot 目录: ${params.descriptor.botId}`);
  }

  const gw = inspectGatewayProcess(params.descriptor.potsHome);
  const socketPath = resolveControlSocketPath(params.descriptor.botDir);
  const [liveStatus, liveContext, liveChildrenPayload] = await Promise.all([
    probeControlSocketGet<LiveControlStatus>(socketPath, '/status', CONTROL_HTTP_TIMEOUT_MS),
    probeControlSocketGet<LiveControlContext>(socketPath, '/context', CONTROL_HTTP_TIMEOUT_MS),
    probeControlSocketGet<{ readonly children?: readonly LiveControlChild[] }>(
      socketPath,
      '/children',
      CONTROL_HTTP_TIMEOUT_MS,
    ),
  ]);

  const parsedDef = parseBotDefinitionFiles({
    potsHome: params.descriptor.potsHome,
    botDir: params.descriptor.botDir,
    folderId: params.descriptor.folderId,
    botId: params.descriptor.botId,
    homeDir: params.homeDir,
    displayHomeDir: params.displayHomeDir,
    liveStatus,
  });

  const sqliteData = readBotSqliteDetail({
    dbPath: params.descriptor.dbPath,
    botId: params.descriptor.botId,
    botModel: parsedDef.model,
    botThinking: parsedDef.thinking,
    channelBindings: parsedDef.channels,
    currentNotesMd: parsedDef.configBundle.notesMd,
    liveContext,
    liveChildren: liveChildrenPayload?.children,
    controlChildrenLoaded: liveChildrenPayload !== undefined,
    gatewayRunning: gw.running,
    liveModelHold: extractLiveModelHold(liveStatus),
    pricingCatalog: params.pricingCatalog,
    now: params.now,
  });

  return {
    bundle: {
      liveSession: sqliteData.liveSession,
      history: sqliteData.history,
      traces: sqliteData.traces,
      traceSummary: sqliteData.traceSummary,
      tokenUsage: sqliteData.tokenUsage,
      config: parsedDef.configBundle,
      channelPlaces: sqliteData.channelPlaces,
      channelMessages: sqliteData.channelMessages,
      subagentTree: sqliteData.subagentTree,
      submissions: sqliteData.submissions,
    },
    collaborationEvents: sqliteData.collaborationEvents,
    wakeSources: sqliteData.wakeSources,
  };
}

export async function collectLocalConversationPage(params: {
  readonly descriptor: LocalBotDescriptor;
  readonly query: ConversationPageQuery;
  readonly pricingCatalog?: Readonly<Record<string, ModelPriceEntry>>;
}): Promise<ConversationPageDetail> {
  if (!fs.existsSync(params.descriptor.botDir)) {
    throw createIpcError('ERR_NOT_FOUND', `未找到 Bot 目录: ${params.descriptor.botId}`);
  }
  const socketPath = resolveControlSocketPath(params.descriptor.botDir);
  const liveContext = await probeControlSocketGet<LiveControlContext>(
    socketPath,
    '/context',
    CONTROL_HTTP_TIMEOUT_MS,
  );
  const currentNotesMd = readOptionalTextFile(path.join(params.descriptor.botDir, 'notes.md'));
  return readBotConversationPage({
    dbPath: params.descriptor.dbPath,
    botId: params.descriptor.botId,
    currentNotesMd,
    liveContext,
    query: params.query,
    pricingCatalog: params.pricingCatalog,
  });
}

export function collectLocalBotTracePage(params: {
  readonly descriptor: LocalBotDescriptor;
  readonly query: TracePageQuery;
  readonly pricingCatalog?: Readonly<Record<string, ModelPriceEntry>>;
  readonly now: number;
}): TracePageResult {
  if (!fs.existsSync(params.descriptor.botDir)) {
    throw createIpcError('ERR_NOT_FOUND', `未找到 Bot 目录: ${params.descriptor.botId}`);
  }
  return readBotTracePage({
    dbPath: params.descriptor.dbPath,
    botId: params.descriptor.botId,
    query: params.query,
    now: params.now,
    pricingCatalog: params.pricingCatalog,
  });
}

export async function collectLocalSubagentTree(params: {
  readonly descriptor: LocalBotDescriptor;
  readonly homeDir: string;
  readonly displayHomeDir?: string;
  readonly filter: SubagentTreeFilter;
  readonly pricingCatalog?: Readonly<Record<string, ModelPriceEntry>>;
  readonly now: number;
}): Promise<readonly SubagentTaskNode[]> {
  if (!fs.existsSync(params.descriptor.botDir)) {
    throw createIpcError('ERR_NOT_FOUND', `未找到 Bot 目录: ${params.descriptor.botId}`);
  }
  const gw = inspectGatewayProcess(params.descriptor.potsHome);
  const socketPath = resolveControlSocketPath(params.descriptor.botDir);
  const [liveStatus, liveChildrenPayload] = await Promise.all([
    probeControlSocketGet<LiveControlStatus>(socketPath, '/status', CONTROL_HTTP_TIMEOUT_MS),
    probeControlSocketGet<{ readonly children?: readonly LiveControlChild[] }>(
      socketPath,
      '/children',
      CONTROL_HTTP_TIMEOUT_MS,
    ),
  ]);
  const parsedDef = parseBotDefinitionFiles({
    potsHome: params.descriptor.potsHome,
    botDir: params.descriptor.botDir,
    folderId: params.descriptor.folderId,
    botId: params.descriptor.botId,
    homeDir: params.homeDir,
    displayHomeDir: params.displayHomeDir,
    liveStatus,
  });

  return readBotSubagentTree({
    dbPath: params.descriptor.dbPath,
    botModel: parsedDef.model,
    botThinking: parsedDef.thinking,
    liveChildren: liveChildrenPayload?.children,
    controlChildrenLoaded: liveChildrenPayload !== undefined,
    gatewayRunning: gw.running,
    pricingCatalog: params.pricingCatalog,
    filter: params.filter,
    now: params.now,
  });
}

export async function collectLocalSubagentSession(params: {
  readonly descriptor: LocalBotDescriptor;
  readonly childId: string;
  readonly homeDir: string;
  readonly displayHomeDir?: string;
  readonly pricingCatalog?: Readonly<Record<string, ModelPriceEntry>>;
  readonly now: number;
}): Promise<SubagentSessionDetail> {
  if (!fs.existsSync(params.descriptor.botDir)) {
    throw createIpcError('ERR_NOT_FOUND', `未找到 Bot 目录: ${params.descriptor.botId}`);
  }
  const gw = inspectGatewayProcess(params.descriptor.potsHome);
  const socketPath = resolveControlSocketPath(params.descriptor.botDir);
  const [liveStatus, liveChildrenPayload] = await Promise.all([
    probeControlSocketGet<LiveControlStatus>(socketPath, '/status', CONTROL_HTTP_TIMEOUT_MS),
    probeControlSocketGet<{ readonly children?: readonly LiveControlChild[] }>(
      socketPath,
      '/children',
      CONTROL_HTTP_TIMEOUT_MS,
    ),
  ]);
  const parsedDef = parseBotDefinitionFiles({
    potsHome: params.descriptor.potsHome,
    botDir: params.descriptor.botDir,
    folderId: params.descriptor.folderId,
    botId: params.descriptor.botId,
    homeDir: params.homeDir,
    displayHomeDir: params.displayHomeDir,
    liveStatus,
  });

  return readBotSubagentSession({
    dbPath: params.descriptor.dbPath,
    botId: params.descriptor.botId,
    childId: params.childId,
    botModel: parsedDef.model,
    botThinking: parsedDef.thinking,
    liveChildren: liveChildrenPayload?.children,
    controlChildrenLoaded: liveChildrenPayload !== undefined,
    gatewayRunning: gw.running,
    pricingCatalog: params.pricingCatalog,
    now: params.now,
  });
}

export function collectLocalBotTokensMetric(params: {
  readonly descriptor: LocalBotDescriptor;
  readonly pricingCatalog?: Readonly<Record<string, ModelPriceEntry>>;
  readonly now: number;
}): TokenUsageMetric {
  return readBotTokensMetric({
    dbPath: params.descriptor.dbPath,
    botId: params.descriptor.botId,
    now: params.now,
    pricingCatalog: params.pricingCatalog,
  });
}

import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createIpcError } from '../shared/ipcChannels.js';
import { formatDisplayPath } from '../shared/redact.js';
import type {
  AppRuntimeConfig,
  AppRuntimeConfigPatch,
  LocalHomeProbeSummary,
} from '../shared/types/pots.js';
import { expandLocalHome, isProductionProtectionEnabled } from './safetyGuard.js';

const DEFAULT_POLL_INTERVAL_MS = 5000;
const MIN_POLL_INTERVAL_MS = 1000;
const MAX_POLL_INTERVAL_MS = 60_000;
const CONFIG_FILE_NAME = 'pots-ui-config.json';

interface PersistedRuntimeConfig {
  readonly localPotsHomes: readonly string[];
  readonly pollIntervalMs: number;
}

export interface RuntimeConfigStoreOptions {
  readonly userDataDir: string;
  readonly env: NodeJS.ProcessEnv;
  readonly homeDir: string;
}

export interface ResolvedLocalHome {
  readonly hostId: string;
  readonly physicalPath: string;
  readonly displayPath: string;
  readonly hostAliasOverride?: string;
  readonly hostnameOverride?: string;
}

export function resolveLocalHostAliases(env: NodeJS.ProcessEnv): readonly string[] {
  if (env.POTS_UI_TEST_MODE !== '1') {
    return [];
  }
  const raw = env.POTS_UI_LOCAL_HOST_ALIASES;
  if (!raw || raw.trim().length === 0) {
    return [];
  }
  return raw
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

export function resolveDisplayHomeDir(env: NodeJS.ProcessEnv, homeDir: string): string {
  if (env.POTS_UI_TEST_MODE !== '1') {
    return homeDir;
  }
  const raw = env.POTS_UI_DISPLAY_HOME;
  if (!raw || raw.trim().length === 0) {
    return homeDir;
  }
  return path.resolve(raw.trim());
}

function tryFoldHomePrefix(targetPath: string, homePrefix: string): string | undefined {
  if (homePrefix.length === 0) {
    return undefined;
  }
  const folded = formatDisplayPath(targetPath, homePrefix);
  return folded !== targetPath ? folded : undefined;
}

export function formatLocalDisplayPath(
  targetPath: string,
  displayHomeDir: string,
  fallbackHomeDir: string,
): string {
  const candidates: string[] = [];
  const pushCandidate = (dir: string): void => {
    if (dir.length > 0 && !candidates.includes(dir)) {
      candidates.push(dir);
    }
  };

  pushCandidate(displayHomeDir);
  if (displayHomeDir.length > 0) {
    try {
      pushCandidate(fs.realpathSync(displayHomeDir));
    } catch {
      // 展示主目录尚未创建时按原路径前缀匹配
    }
  }
  pushCandidate(fallbackHomeDir);
  if (fallbackHomeDir.length > 0) {
    try {
      pushCandidate(fs.realpathSync(fallbackHomeDir));
    } catch {
      // 回退主目录不存在时忽略 realpath
    }
  }

  for (const candidate of candidates) {
    const folded = tryFoldHomePrefix(targetPath, candidate);
    if (folded !== undefined) {
      return folded;
    }
  }

  if (path.isAbsolute(targetPath)) {
    try {
      const realTarget = fs.realpathSync(targetPath);
      if (realTarget !== targetPath) {
        for (const candidate of candidates) {
          const folded = tryFoldHomePrefix(realTarget, candidate);
          if (folded !== undefined) {
            return folded;
          }
        }
      }
    } catch {
      // 目标路径不存在时直接保留原路径
    }
  }

  return targetPath;
}

function parseEnvLocalHomes(raw: string | undefined, homeDir: string): string[] | undefined {
  if (!raw || raw.trim().length === 0) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (trimmed.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        const paths = parsed
          .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
          .map((item) => expandLocalHome(item, homeDir));
        return deduplicateStrings(paths);
      }
    } catch {
      return undefined;
    }
  }
  const parts = trimmed
    .split(path.delimiter)
    .map((item) => item.trim())
    .filter((item) => item.length > 0)
    .map((item) => expandLocalHome(item, homeDir));
  return parts.length > 0 ? deduplicateStrings(parts) : undefined;
}

function deduplicateStrings(items: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of items) {
    if (!seen.has(item)) {
      seen.add(item);
      result.push(item);
    }
  }
  return result;
}

function clampPollInterval(value: number): number {
  if (!Number.isFinite(value)) {
    return DEFAULT_POLL_INTERVAL_MS;
  }
  return Math.max(MIN_POLL_INTERVAL_MS, Math.min(MAX_POLL_INTERVAL_MS, Math.round(value)));
}

export function atomicWriteJsonFile(filePath: string, payload: unknown, fileMode: number): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tempPath = path.join(
    dir,
    `.${path.basename(filePath)}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`,
  );
  const content = `${JSON.stringify(payload, null, 2)}\n`;
  fs.writeFileSync(tempPath, content, { encoding: 'utf8', mode: fileMode });
  fs.chmodSync(tempPath, fileMode);
  fs.renameSync(tempPath, filePath);
}

export class RuntimeConfigStore {
  private readonly userDataDir: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly homeDir: string;
  private readonly configPath: string;

  constructor(options: RuntimeConfigStoreOptions) {
    this.userDataDir = options.userDataDir;
    this.env = options.env;
    this.homeDir = options.homeDir;
    this.configPath = path.join(options.userDataDir, CONFIG_FILE_NAME);
  }

  getUserDataDir(): string {
    return this.userDataDir;
  }

  private readPersisted(): PersistedRuntimeConfig | undefined {
    if (!fs.existsSync(this.configPath)) {
      return undefined;
    }
    try {
      const raw = fs.readFileSync(this.configPath, 'utf8');
      const parsed: unknown = JSON.parse(raw);
      if (typeof parsed !== 'object' || parsed === null) {
        return undefined;
      }
      const record = parsed as Record<string, unknown>;
      const localPotsHomes = Array.isArray(record.localPotsHomes)
        ? deduplicateStrings(
            record.localPotsHomes.filter(
              (item): item is string => typeof item === 'string' && item.trim().length > 0,
            ),
          )
        : [];
      const pollIntervalMs =
        typeof record.pollIntervalMs === 'number'
          ? clampPollInterval(record.pollIntervalMs)
          : DEFAULT_POLL_INTERVAL_MS;
      return { localPotsHomes, pollIntervalMs };
    } catch {
      return undefined;
    }
  }

  private writePersisted(config: PersistedRuntimeConfig): void {
    atomicWriteJsonFile(this.configPath, config, 0o600);
  }

  resolvePollIntervalMs(): number {
    return this.readPersisted()?.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  }

  resolveDisplayHomeDir(): string {
    return resolveDisplayHomeDir(this.env, this.homeDir);
  }

  resolveLocalHomes(): readonly ResolvedLocalHome[] {
    const envHomes = parseEnvLocalHomes(this.env.POTS_UI_LOCAL_HOMES, this.homeDir);
    const persistedHomes = this.readPersisted()?.localPotsHomes ?? [];
    let physicalPaths: string[];
    if (envHomes && envHomes.length > 0) {
      physicalPaths = envHomes;
    } else if (persistedHomes.length > 0) {
      physicalPaths = deduplicateStrings(
        persistedHomes.map((entry) => expandLocalHome(entry, this.homeDir)),
      );
    } else {
      const defaultHome = this.env.POTS_HOME
        ? expandLocalHome(this.env.POTS_HOME, this.homeDir)
        : path.join(this.homeDir, '.pots');
      physicalPaths = [defaultHome];
    }

    const displayHomeDir = this.resolveDisplayHomeDir();
    const hostAliases = resolveLocalHostAliases(this.env);
    return physicalPaths.map((physicalPath, index) => {
      const hostId = index === 0 ? 'local' : `local-${index + 1}`;
      const matchedAlias = hostAliases[index];
      const fallbackAlias = hostAliases.length > 0 ? hostAliases[0] : undefined;
      const hostAliasOverride =
        matchedAlias ?? (fallbackAlias ? `${fallbackAlias} (${hostId})` : undefined);
      const hostnameOverride = matchedAlias
        ? `${matchedAlias}.local`
        : fallbackAlias
          ? `${fallbackAlias}.local`
          : undefined;
      return {
        hostId,
        physicalPath,
        displayPath: formatLocalDisplayPath(physicalPath, displayHomeDir, this.homeDir),
        ...(hostAliasOverride ? { hostAliasOverride } : {}),
        ...(hostnameOverride ? { hostnameOverride } : {}),
      };
    });
  }

  buildRuntimeConfig(effectiveLocalHomes: readonly LocalHomeProbeSummary[]): AppRuntimeConfig {
    const resolvedHomes = this.resolveLocalHomes();
    return {
      localPotsHomes: resolvedHomes.map((item) => item.displayPath),
      effectiveLocalHomes,
      pollIntervalMs: this.resolvePollIntervalMs(),
      isTestMode: this.env.POTS_UI_TEST_MODE === '1',
      protectedRealHome: isProductionProtectionEnabled(this.env),
    };
  }

  updateConfig(
    patch: AppRuntimeConfigPatch,
    probeHomes: (homes: readonly ResolvedLocalHome[]) => readonly LocalHomeProbeSummary[],
  ): AppRuntimeConfig {
    if (patch.localPotsHomes !== undefined) {
      if (!Array.isArray(patch.localPotsHomes)) {
        throw createIpcError('ERR_INVALID_INPUT', 'localPotsHomes 必须为路径字符串数组');
      }
      for (const entry of patch.localPotsHomes) {
        if (typeof entry !== 'string' || entry.trim().length === 0 || entry.includes('\0')) {
          throw createIpcError('ERR_INVALID_INPUT', 'localPotsHomes 包含无效路径');
        }
      }
    }
    if (
      patch.pollIntervalMs !== undefined &&
      (!Number.isFinite(patch.pollIntervalMs) ||
        patch.pollIntervalMs < MIN_POLL_INTERVAL_MS ||
        patch.pollIntervalMs > MAX_POLL_INTERVAL_MS)
    ) {
      throw createIpcError(
        'ERR_INVALID_INPUT',
        `pollIntervalMs 必须介于 ${MIN_POLL_INTERVAL_MS} 至 ${MAX_POLL_INTERVAL_MS} 毫秒之间`,
      );
    }

    const currentPersisted = this.readPersisted();

    const nextHomes =
      patch.localPotsHomes !== undefined
        ? deduplicateStrings(
            patch.localPotsHomes.map((entry) =>
              formatDisplayPath(expandLocalHome(entry, this.homeDir), this.homeDir),
            ),
          )
        : (currentPersisted?.localPotsHomes ?? []);

    const nextPollIntervalMs =
      patch.pollIntervalMs !== undefined
        ? clampPollInterval(patch.pollIntervalMs)
        : (currentPersisted?.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS);

    this.writePersisted({
      localPotsHomes: nextHomes,
      pollIntervalMs: nextPollIntervalMs,
    });

    const resolvedHomes = this.resolveLocalHomes();
    return this.buildRuntimeConfig(probeHomes(resolvedHomes));
  }
}

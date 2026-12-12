import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createIpcError } from '../shared/ipcChannels.js';
import { formatDisplayPath } from '../shared/redact.js';
import type {
  AppRuntimeConfig,
  AppRuntimeConfigPatch,
  DataSourceMode,
  LocalHomeProbeSummary,
} from '../shared/types/pots.js';
import { expandLocalHome, isProductionProtectionEnabled } from './safetyGuard.js';

const DEFAULT_POLL_INTERVAL_MS = 5000;
const MIN_POLL_INTERVAL_MS = 1000;
const MAX_POLL_INTERVAL_MS = 60_000;
const CONFIG_FILE_NAME = 'pots-ui-config.json';

interface PersistedRuntimeConfig {
  readonly mode: DataSourceMode;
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
}

function isDataSourceMode(value: unknown): value is DataSourceMode {
  return value === 'real' || value === 'demo';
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
  private modeOverriddenByUser = false;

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
      const mode: DataSourceMode = isDataSourceMode(record.mode) ? record.mode : 'real';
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
      return { mode, localPotsHomes, pollIntervalMs };
    } catch {
      return undefined;
    }
  }

  private writePersisted(config: PersistedRuntimeConfig): void {
    atomicWriteJsonFile(this.configPath, config, 0o600);
  }

  resolveMode(): DataSourceMode {
    const persisted = this.readPersisted();
    if (!this.modeOverriddenByUser && isDataSourceMode(this.env.POTS_UI_MODE)) {
      return this.env.POTS_UI_MODE;
    }
    return persisted?.mode ?? 'real';
  }

  resolvePollIntervalMs(): number {
    return this.readPersisted()?.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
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

    return physicalPaths.map((physicalPath, index) => ({
      hostId: index === 0 ? 'local' : `local-${index + 1}`,
      physicalPath,
      displayPath: formatDisplayPath(physicalPath, this.homeDir),
    }));
  }

  buildRuntimeConfig(effectiveLocalHomes: readonly LocalHomeProbeSummary[]): AppRuntimeConfig {
    const resolvedHomes = this.resolveLocalHomes();
    return {
      mode: this.resolveMode(),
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
    if (patch.mode !== undefined && !isDataSourceMode(patch.mode)) {
      throw createIpcError('ERR_INVALID_INPUT', 'mode 仅允许为 real 或 demo');
    }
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

    const currentMode = this.resolveMode();
    const currentPersisted = this.readPersisted();
    const nextMode = patch.mode ?? currentMode;
    if (patch.mode !== undefined) {
      this.modeOverriddenByUser = true;
    }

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
      mode: nextMode,
      localPotsHomes: nextHomes,
      pollIntervalMs: nextPollIntervalMs,
    });

    const resolvedHomes = this.resolveLocalHomes();
    return this.buildRuntimeConfig(probeHomes(resolvedHomes));
  }
}

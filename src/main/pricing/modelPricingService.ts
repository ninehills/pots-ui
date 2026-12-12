import fs from 'node:fs';
import path from 'node:path';
import type { ModelPriceEntry, ModelPriceTier } from '../../shared/modelPricing.js';

const CACHE_FILE_NAME = 'models-dev-cache.json';
const CACHE_SCHEMA_VERSION = 1;
const CACHE_TTL_MS = 86_400_000;
const FETCH_TIMEOUT_MS = 8_000;
const DEFAULT_V1_URL = 'https://models.dev/api.json';
const DEFAULT_V2_URL = 'https://models.dev/experimental/v2.0/api.json?type=decision';
const RETRY_BACKOFF_MS: readonly number[] = [120_000, 240_000, 480_000, 1_800_000];

const OFFICIAL_PROVIDERS: readonly string[] = [
  'anthropic',
  'openai',
  'google',
  'google-vertex',
  'google-decisions',
  'typesafe',
  'deepseek',
  'xai',
  'mistral',
  'alibaba',
  'moonshotai',
  'zhipuai',
  'minimax',
];

const AGGREGATOR_PROVIDERS: readonly string[] = [
  'openrouter',
  'vercel',
  'togetherai',
  'fireworks-ai',
];

interface PersistedPricingCache {
  readonly schemaVersion: number;
  readonly fetchedAt: number;
  readonly entries: Readonly<Record<string, ModelPriceEntry>>;
}

export interface ModelPricingServiceOptions {
  readonly userDataDir: string;
  readonly env: NodeJS.ProcessEnv;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return undefined;
  }
  return value as Record<string, unknown>;
}

function asFiniteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function parseCostObject(
  canonicalId: string,
  rawCost: Record<string, unknown>,
): ModelPriceEntry | undefined {
  const input = asFiniteNumber(rawCost.input);
  const output = asFiniteNumber(rawCost.output) ?? 0;
  if (input === undefined) {
    return undefined;
  }
  const cacheRead = asFiniteNumber(rawCost.cache_read) ?? 0;
  const cacheWrite = asFiniteNumber(rawCost.cache_write) ?? 0;

  const tiers: ModelPriceTier[] = [];
  if (Array.isArray(rawCost.tiers)) {
    for (const rawTier of rawCost.tiers) {
      const tierRec = asRecord(rawTier);
      if (!tierRec) continue;
      if (tierRec.type !== 'context') continue;
      const size = asFiniteNumber(tierRec.size);
      if (size === undefined || size <= 0) continue;
      tiers.push({
        abovePromptTokens: size,
        inputPerMillionUsd: asFiniteNumber(tierRec.input) ?? input,
        outputPerMillionUsd: asFiniteNumber(tierRec.output) ?? output,
        cacheReadPerMillionUsd: asFiniteNumber(tierRec.cache_read) ?? cacheRead,
        cacheWritePerMillionUsd: asFiniteNumber(tierRec.cache_write) ?? cacheWrite,
      });
    }
    tiers.sort((a, b) => a.abovePromptTokens - b.abovePromptTokens);
  }

  return {
    canonicalId,
    inputPerMillionUsd: input,
    outputPerMillionUsd: output,
    cacheReadPerMillionUsd: cacheRead,
    cacheWritePerMillionUsd: cacheWrite,
    ...(tiers.length > 0 ? { tiers } : {}),
    source: 'models_dev',
  };
}

function registerEntryIfAbsent(
  target: Record<string, ModelPriceEntry>,
  keys: readonly string[],
  entry: ModelPriceEntry,
): void {
  for (const rawKey of keys) {
    const key = rawKey.trim().toLowerCase();
    if (key.length > 0 && !target[key]) {
      target[key] = entry;
    }
  }
}

function extractEntriesFromProvider(
  providerId: string,
  providerObj: Record<string, unknown>,
  target: Record<string, ModelPriceEntry>,
): void {
  const modelsRec = asRecord(providerObj.models);
  if (!modelsRec) {
    return;
  }
  const normalizedProvider = providerId.trim().toLowerCase();
  for (const [modelKey, rawModelVal] of Object.entries(modelsRec)) {
    const modelRec = asRecord(rawModelVal);
    if (!modelRec) continue;
    const rawCost = asRecord(modelRec.cost);
    if (!rawCost) continue;

    const modelId =
      typeof modelRec.id === 'string' && modelRec.id.trim().length > 0
        ? modelRec.id.trim()
        : modelKey.trim();
    const canonicalRaw =
      typeof modelRec.canonical_model_id === 'string' && modelRec.canonical_model_id.trim().length > 0
        ? modelRec.canonical_model_id.trim().toLowerCase()
        : `${normalizedProvider}/${modelId.toLowerCase()}`;

    const entry = parseCostObject(canonicalRaw, rawCost);
    if (!entry) continue;

    const keys = [
      canonicalRaw,
      `${normalizedProvider}/${modelKey.toLowerCase()}`,
      `${normalizedProvider}/${modelId.toLowerCase()}`,
      modelKey.toLowerCase(),
      modelId.toLowerCase(),
    ];
    registerEntryIfAbsent(target, keys, entry);
  }
}

export function parseModelsDevPayloads(
  payloads: readonly unknown[],
): Readonly<Record<string, ModelPriceEntry>> {
  const entries: Record<string, ModelPriceEntry> = {};

  for (const payload of payloads) {
    const root = asRecord(payload);
    if (!root) continue;

    for (const providerId of OFFICIAL_PROVIDERS) {
      const providerRec = asRecord(root[providerId]);
      if (providerRec) {
        extractEntriesFromProvider(providerId, providerRec, entries);
      }
    }
  }

  for (const payload of payloads) {
    const root = asRecord(payload);
    if (!root) continue;

    for (const providerId of AGGREGATOR_PROVIDERS) {
      const providerRec = asRecord(root[providerId]);
      if (providerRec) {
        extractEntriesFromProvider(providerId, providerRec, entries);
      }
    }
  }

  return entries;
}

function isValidPriceEntry(value: unknown): value is ModelPriceEntry {
  const rec = asRecord(value);
  if (!rec) return false;
  return (
    typeof rec.canonicalId === 'string' &&
    typeof rec.inputPerMillionUsd === 'number' &&
    Number.isFinite(rec.inputPerMillionUsd) &&
    typeof rec.outputPerMillionUsd === 'number' &&
    Number.isFinite(rec.outputPerMillionUsd) &&
    typeof rec.cacheReadPerMillionUsd === 'number' &&
    Number.isFinite(rec.cacheReadPerMillionUsd) &&
    typeof rec.cacheWritePerMillionUsd === 'number' &&
    Number.isFinite(rec.cacheWritePerMillionUsd) &&
    (rec.source === 'models_dev' || rec.source === 'fallback')
  );
}

export class ModelPricingService {
  private readonly cachePath: string;
  private readonly env: NodeJS.ProcessEnv;
  private catalog: Readonly<Record<string, ModelPriceEntry>> = {};
  private fetchedAt = 0;
  private retryCount = 0;
  private refreshTimer: NodeJS.Timeout | undefined;
  private inFlightPromise: Promise<boolean> | undefined;
  private disposed = false;

  constructor(options: ModelPricingServiceOptions) {
    this.cachePath = path.join(options.userDataDir, CACHE_FILE_NAME);
    this.env = options.env;
    this.loadCacheSync();
    this.scheduleIfStale();
  }

  getDynamicCatalogSnapshot(): Readonly<Record<string, ModelPriceEntry>> {
    return this.catalog;
  }

  getCacheFilePath(): string {
    return this.cachePath;
  }

  getLastFetchedAt(): number {
    return this.fetchedAt;
  }

  isRemoteSyncAllowed(): boolean {
    if (this.env.POTS_UI_DISABLE_REMOTE_PRICING === '1') {
      return false;
    }
    const hasExplicitV1 = Boolean(this.env.POTS_UI_MODELS_DEV_URL?.trim());
    if (this.env.POTS_UI_TEST_MODE === '1' && !hasExplicitV1) {
      return false;
    }
    return true;
  }

  private resolveEndpoints(): readonly string[] {
    const explicitV1 = this.env.POTS_UI_MODELS_DEV_URL?.trim();
    const explicitV2 = this.env.POTS_UI_MODELS_DEV_V2_URL?.trim();
    const endpoints: string[] = [explicitV1 || DEFAULT_V1_URL];
    if (explicitV2) {
      endpoints.push(explicitV2);
    } else if (!explicitV1) {
      endpoints.push(DEFAULT_V2_URL);
    }
    return endpoints;
  }

  private loadCacheSync(): void {
    if (!fs.existsSync(this.cachePath)) {
      return;
    }
    try {
      const raw = fs.readFileSync(this.cachePath, 'utf8');
      const parsed = asRecord(JSON.parse(raw));
      if (!parsed || parsed.schemaVersion !== CACHE_SCHEMA_VERSION) {
        return;
      }
      const fetchedAt = typeof parsed.fetchedAt === 'number' ? parsed.fetchedAt : 0;
      const rawEntries = asRecord(parsed.entries);
      if (!rawEntries) {
        return;
      }
      const validated: Record<string, ModelPriceEntry> = {};
      for (const [key, val] of Object.entries(rawEntries)) {
        if (isValidPriceEntry(val)) {
          validated[key.toLowerCase()] = val;
        }
      }
      this.catalog = validated;
      this.fetchedAt = fetchedAt;
    } catch {
      this.catalog = {};
      this.fetchedAt = 0;
    }
  }

  private persistCacheAtomic(fetchedAt: number, entries: Readonly<Record<string, ModelPriceEntry>>): void {
    const dir = path.dirname(this.cachePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = `${this.cachePath}.tmp.${process.pid}`;
    const payload: PersistedPricingCache = {
      schemaVersion: CACHE_SCHEMA_VERSION,
      fetchedAt,
      entries,
    };
    fs.writeFileSync(tmpPath, `${JSON.stringify(payload)}\n`, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmpPath, this.cachePath);
  }

  private scheduleIfStale(): void {
    if (this.disposed || !this.isRemoteSyncAllowed()) {
      return;
    }
    const now = Date.now();
    const ageMs = this.fetchedAt > 0 ? now - this.fetchedAt : Number.POSITIVE_INFINITY;
    if (ageMs >= CACHE_TTL_MS || Object.keys(this.catalog).length === 0) {
      void this.refreshNow();
    } else {
      const remainingMs = Math.max(1000, CACHE_TTL_MS - ageMs);
      this.scheduleNext(remainingMs);
    }
  }

  private scheduleNext(delayMs: number): void {
    if (this.disposed) {
      return;
    }
    if (this.refreshTimer) {
      clearTimeout(this.refreshTimer);
    }
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = undefined;
      void this.refreshNow();
    }, delayMs);
    this.refreshTimer.unref();
  }

  async refreshNow(): Promise<boolean> {
    if (this.disposed || !this.isRemoteSyncAllowed()) {
      return false;
    }
    if (this.inFlightPromise) {
      return this.inFlightPromise;
    }

    this.inFlightPromise = this.performRefresh().finally(() => {
      this.inFlightPromise = undefined;
    });
    return this.inFlightPromise;
  }

  private async performRefresh(): Promise<boolean> {
    const endpoints = this.resolveEndpoints();
    const payloads: unknown[] = [];

    try {
      const results = await Promise.allSettled(
        endpoints.map(async (url) => {
          const response = await fetch(url, {
            method: 'GET',
            headers: { Accept: 'application/json' },
            signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
          });
          if (!response.ok) {
            throw new Error(`HTTP ${response.status}`);
          }
          return response.json();
        }),
      );

      const primary = results[0];
      if (!primary || primary.status !== 'fulfilled') {
        throw new Error('Primary models.dev fetch failed');
      }
      payloads.push(primary.value);
      for (let i = 1; i < results.length; i += 1) {
        const res = results[i];
        if (res.status === 'fulfilled') {
          payloads.push(res.value);
        }
      }

      const parsed = parseModelsDevPayloads(payloads);
      if (Object.keys(parsed).length === 0) {
        throw new Error('Empty models.dev catalog');
      }

      const now = Date.now();
      this.catalog = parsed;
      this.fetchedAt = now;
      this.retryCount = 0;
      try {
        this.persistCacheAtomic(now, parsed);
      } catch {
        // 缓存落盘失败不影响内存热更新
      }
      this.scheduleNext(CACHE_TTL_MS);
      return true;
    } catch {
      const backoffIdx = Math.min(this.retryCount, RETRY_BACKOFF_MS.length - 1);
      this.retryCount += 1;
      this.scheduleNext(RETRY_BACKOFF_MS[backoffIdx]);
      return false;
    }
  }

  dispose(): void {
    this.disposed = true;
    if (this.refreshTimer) {
      clearTimeout(this.refreshTimer);
      this.refreshTimer = undefined;
    }
  }
}

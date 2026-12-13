import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { BrowserWindow, IpcMain } from 'electron';
import { createIpcError, POTS_IPC_CHANNELS } from '../shared/ipcChannels.js';
import type { ModelPriceEntry } from '../shared/modelPricing.js';
import type {
  AppRuntimeConfig,
  AppRuntimeConfigPatch,
  Bot,
  BotDetailBundle,
  ChannelMessage,
  ChannelOverviewBundle,
  ChannelPlaceItem,
  ClusterUpdatedEvent,
  ConversationPageDetail,
  ConversationPageQuery,
  GlobalClusterSnapshot,
  Host,
  InterBotMessage,
  PotsHostAdapter,
  SshCandidateHost,
  SshConnectionInput,
  SshTestResult,
  SubagentSessionDetail,
  SubagentTaskNode,
  SubagentTreeFilter,
  TokenUsageMetric,
  TopologyEdge,
  TracePageQuery,
  TracePageResult,
} from '../shared/types/pots.js';
import {
  collectLocalBotDetail,
  collectLocalBotTokensMetric,
  collectLocalBotTracePage,
  collectLocalConversationPage,
  collectLocalHostSnapshot,
  collectLocalSubagentSession,
  collectLocalSubagentTree,
  probeLocalHomeSummary,
  type LocalBotDescriptor,
} from './collectors/localCollector.js';
import {
  mergeTokenUsageMetrics,
  type RawChannelEventFact,
  type RawPlaceTrafficFact,
  type RawWakeSourceFact,
} from './collectors/sqliteReader.js';
import {
  collectSshBotTracePage,
  collectSshHostSnapshot,
  collectSshHostTokensMetric,
  collectSshRemoteBotDetail,
  collectSshRemoteConversationPage,
  collectSshRemoteSubagentSession,
  collectSshRemoteSubagentTree,
  DEFAULT_SSH_COLLECTOR_TIMEOUT_MS,
  restartSshRemoteBot,
  restartSshRemoteGateway,
  testSshConnection as executeSshTestConnection,
  validateSshConnectionInput,
  type SshCollectorContext,
  type SshHostSnapshotResult,
} from './collectors/sshCollector.js';
import {
  parseSshConfigCandidatesWithFiles,
  SshHostStore,
  type PersistedSshHostRecord,
} from './collectors/sshConfigParser.js';
import {
  buildChannelOverviewBundle,
  buildClusterTopology,
} from './collectors/topologyBuilder.js';
import { LocalHostOpsManager } from './ops/hostOps.js';
import { ModelPricingService } from './pricing/modelPricingService.js';
import { RuntimeConfigStore } from './runtimeConfig.js';
import { assertMutablePotsHome } from './safetyGuard.js';

const DEFAULT_EXPLICIT_REFRESH_REUSE_WINDOW_MS = 1_000;

export interface PotsBackendServiceOptions {
  readonly userDataDir: string;
  readonly env: NodeJS.ProcessEnv;
  readonly homeDir: string;
  readonly sshTimeoutMs?: number;
  readonly opsStopWaitMs?: number;
  readonly opsStartWaitMs?: number;
  readonly explicitRefreshReuseWindowMs?: number;
  readonly onClusterEvent?: (event: ClusterUpdatedEvent) => void;
}

interface RemoteBotRef {
  readonly botId: string;
  readonly folderId: string;
  readonly record: PersistedSshHostRecord;
  readonly bot: Bot;
}

interface CachedClusterState {
  readonly snapshot: GlobalClusterSnapshot;
  readonly interBotMessages: readonly InterBotMessage[];
  readonly localHostPathById: ReadonlyMap<string, string>;
  readonly remoteHostById: ReadonlyMap<string, PersistedSshHostRecord>;
  readonly localBotById: ReadonlyMap<string, LocalBotDescriptor>;
  readonly remoteBotById: ReadonlyMap<string, RemoteBotRef>;
  readonly updatedAt: number;
}

interface LocalBotTokensCacheEntry {
  readonly sqliteMtimeMs: number;
  readonly walMtimeMs: number;
  readonly shmMtimeMs: number;
  readonly hourBucket: number;
  readonly pricingCatalogRef: Readonly<Record<string, ModelPriceEntry>> | undefined;
  readonly metric: TokenUsageMetric;
}

interface SshCandidatesCacheEntry {
  readonly sshConfigPath: string;
  readonly defaultUser: string;
  readonly existingAliasesDigest: string;
  readonly watchedPaths: readonly string[];
  readonly mtimesDigest: string;
  readonly candidates: readonly SshCandidateHost[];
}

function readFileMtimeMs(filePath: string): number {
  try {
    return fs.statSync(filePath).mtimeMs;
  } catch {
    return -1;
  }
}

function computePathsMtimeDigest(paths: readonly string[]): string {
  return paths.map((filePath) => `${filePath}:${readFileMtimeMs(filePath)}`).join('|');
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return undefined;
  }
  return value as Record<string, unknown>;
}

function requireNonEmptyString(value: unknown, fieldName: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw createIpcError('ERR_INVALID_INPUT', `${fieldName} 必须为非空字符串`);
  }
  return value.trim();
}

function parseOptionalString(value: unknown, fieldName: string): string | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== 'string') {
    throw createIpcError('ERR_INVALID_INPUT', `${fieldName} 必须为字符串`);
  }
  return value;
}

function parseRuntimeConfigPatch(raw: unknown): AppRuntimeConfigPatch {
  const rec = asRecord(raw);
  if (!rec) {
    throw createIpcError('ERR_INVALID_INPUT', '配置更新参数必须为对象');
  }
  const patch: {
    localPotsHomes?: readonly string[];
    pollIntervalMs?: number;
  } = {};

  if (rec.localPotsHomes !== undefined) {
    if (!Array.isArray(rec.localPotsHomes) || rec.localPotsHomes.some((v) => typeof v !== 'string')) {
      throw createIpcError('ERR_INVALID_INPUT', 'localPotsHomes 必须为字符串数组');
    }
    patch.localPotsHomes = rec.localPotsHomes as string[];
  }
  if (rec.pollIntervalMs !== undefined) {
    if (typeof rec.pollIntervalMs !== 'number' || !Number.isFinite(rec.pollIntervalMs)) {
      throw createIpcError('ERR_INVALID_INPUT', 'pollIntervalMs 必须为有效数值');
    }
    patch.pollIntervalMs = rec.pollIntervalMs;
  }
  return patch;
}

function parseSshConnectionInput(raw: unknown): SshConnectionInput {
  const rec = asRecord(raw);
  if (!rec) {
    throw createIpcError('ERR_INVALID_INPUT', 'SSH 连接配置必须为对象');
  }
  const input: SshConnectionInput = {
    alias: typeof rec.alias === 'string' ? rec.alias.trim() : '',
    host: typeof rec.host === 'string' ? rec.host.trim() : '',
    port: typeof rec.port === 'number' ? rec.port : Number.NaN,
    user: typeof rec.user === 'string' ? rec.user.trim() : '',
    authMethod: rec.authMethod === 'identity-file' ? 'identity-file' : 'ssh-agent',
    ...(typeof rec.identityFile === 'string' && rec.identityFile.trim().length > 0
      ? { identityFile: rec.identityFile.trim() }
      : {}),
    potsHome: typeof rec.potsHome === 'string' ? rec.potsHome.trim() : '',
    fromSshConfig: rec.fromSshConfig === true,
  };
  if (rec.authMethod !== 'ssh-agent' && rec.authMethod !== 'identity-file') {
    throw createIpcError('ERR_INVALID_INPUT', 'authMethod 仅允许为 ssh-agent 或 identity-file');
  }
  validateSshConnectionInput(input);
  return input;
}

function parseConversationPageQuery(raw: unknown): ConversationPageQuery {
  if (raw === undefined || raw === null) {
    return {};
  }
  const rec = asRecord(raw);
  if (!rec) {
    throw createIpcError('ERR_INVALID_INPUT', '会话分页查询参数必须为对象');
  }
  const filterKind = rec.filterKind;
  if (
    filterKind !== undefined &&
    filterKind !== 'all' &&
    filterKind !== 'user' &&
    filterKind !== 'thinking' &&
    filterKind !== 'tool' &&
    filterKind !== 'system' &&
    filterKind !== 'error'
  ) {
    throw createIpcError('ERR_INVALID_INPUT', '无效的 filterKind 筛选项');
  }
  return {
    ...(typeof rec.conversationId === 'number' ? { conversationId: rec.conversationId } : {}),
    ...(typeof rec.pageIndex === 'number' ? { pageIndex: rec.pageIndex } : {}),
    ...(filterKind ? { filterKind } : {}),
    ...(typeof rec.searchQuery === 'string' ? { searchQuery: rec.searchQuery } : {}),
    ...(typeof rec.limit === 'number' ? { limit: rec.limit } : {}),
    ...(typeof rec.cursor === 'number' ? { cursor: rec.cursor } : {}),
  };
}

function parseTracePageQuery(raw: unknown): TracePageQuery {
  if (raw === undefined || raw === null) {
    return {};
  }
  const rec = asRecord(raw);
  if (!rec) {
    throw createIpcError('ERR_INVALID_INPUT', '追踪分页查询参数必须为对象');
  }
  const status = rec.status;
  if (status !== undefined && status !== 'all' && status !== 'error') {
    throw createIpcError('ERR_INVALID_INPUT', 'status 仅允许为 all 或 error');
  }
  return {
    ...(typeof rec.page === 'number' && Number.isFinite(rec.page) ? { page: rec.page } : {}),
    ...(typeof rec.pageSize === 'number' && Number.isFinite(rec.pageSize)
      ? { pageSize: rec.pageSize }
      : {}),
    ...(typeof rec.reason === 'string' ? { reason: rec.reason } : {}),
    ...(status ? { status } : {}),
    ...(typeof rec.searchQuery === 'string' ? { searchQuery: rec.searchQuery } : {}),
    ...(typeof rec.focusTraceId === 'string' ? { focusTraceId: rec.focusTraceId } : {}),
  };
}

function parseSubagentTreeFilter(raw: unknown): SubagentTreeFilter {
  if (raw === undefined || raw === null) {
    return {};
  }
  const rec = asRecord(raw);
  if (!rec) {
    throw createIpcError('ERR_INVALID_INPUT', '子 Agent 树筛选参数必须为对象');
  }
  const scope = rec.scope;
  if (scope !== undefined && scope !== 'all' && scope !== 'active' && scope !== 'history') {
    throw createIpcError('ERR_INVALID_INPUT', 'scope 仅允许为 all、active 或 history');
  }
  return {
    ...(scope ? { scope } : {}),
    ...(typeof rec.searchQuery === 'string' ? { searchQuery: rec.searchQuery } : {}),
  };
}

export class PotsBackendService implements PotsHostAdapter {
  private readonly runtimeStore: RuntimeConfigStore;
  private readonly sshStore: SshHostStore;
  private readonly pricingService: ModelPricingService;
  private readonly opsManager = new LocalHostOpsManager();
  private readonly env: NodeJS.ProcessEnv;
  private readonly homeDir: string;
  private readonly sshTimeoutMs: number;
  private readonly opsStopWaitMs?: number;
  private readonly opsStartWaitMs?: number;
  private readonly explicitRefreshReuseWindowMs: number;
  private readonly onClusterEvent?: (event: ClusterUpdatedEvent) => void;

  private readonly sshSnapshotCache = new Map<string, SshHostSnapshotResult>();
  private readonly inflightSshSnapshots = new Map<string, Promise<SshHostSnapshotResult>>();
  private readonly localBotTokensCache = new Map<string, LocalBotTokensCacheEntry>();
  private sshCandidatesCache: SshCandidatesCacheEntry | undefined;
  private cachedCluster: CachedClusterState | undefined;
  private clusterConfigGeneration = 0;
  private lastExplicitRefresh:
    | { readonly generation: number; readonly completedAt: number }
    | undefined;
  private inflightClusterRefresh:
    | { readonly generation: number; readonly promise: Promise<CachedClusterState> }
    | undefined;

  constructor(options: PotsBackendServiceOptions) {
    this.env = options.env;
    this.homeDir = options.homeDir;
    this.sshTimeoutMs = options.sshTimeoutMs ?? DEFAULT_SSH_COLLECTOR_TIMEOUT_MS;
    this.opsStopWaitMs = options.opsStopWaitMs;
    this.opsStartWaitMs = options.opsStartWaitMs;
    this.explicitRefreshReuseWindowMs =
      options.explicitRefreshReuseWindowMs ?? DEFAULT_EXPLICIT_REFRESH_REUSE_WINDOW_MS;
    this.onClusterEvent = options.onClusterEvent;
    this.runtimeStore = new RuntimeConfigStore({
      userDataDir: options.userDataDir,
      env: options.env,
      homeDir: options.homeDir,
    });
    this.sshStore = new SshHostStore(options.userDataDir);
    this.pricingService = new ModelPricingService({
      userDataDir: options.userDataDir,
      env: options.env,
    });
  }

  getPricingService(): ModelPricingService {
    return this.pricingService;
  }

  dispose(): void {
    this.pricingService.dispose();
  }

  private sshContext(): SshCollectorContext {
    return {
      env: this.env,
      homeDir: this.homeDir,
      timeoutMs: this.sshTimeoutMs,
      pricingCatalog: this.pricingService.getDynamicCatalogSnapshot(),
    };
  }

  private emitClusterEvent(reason: ClusterUpdatedEvent['reason']): void {
    this.onClusterEvent?.({ updatedAt: Date.now(), reason });
  }

  private invalidateClusterCache(): void {
    this.clusterConfigGeneration += 1;
    this.cachedCluster = undefined;
    this.lastExplicitRefresh = undefined;
  }

  private markExplicitRefreshCompleted(): void {
    this.lastExplicitRefresh = {
      generation: this.clusterConfigGeneration,
      completedAt: Date.now(),
    };
  }

  private collectSshHostSnapshotDeduplicated(
    record: PersistedSshHostRecord,
    now: number,
  ): Promise<SshHostSnapshotResult> {
    const existing = this.inflightSshSnapshots.get(record.id);
    if (existing) {
      return existing;
    }

    const promise = collectSshHostSnapshot({
      record,
      context: this.sshContext(),
      allocateBotId: (_h, f) => f,
      cachedSnapshot: this.sshSnapshotCache.get(record.id),
      now,
    })
      .then((result) => {
        if (result.host.collectionStatus === 'ok') {
          this.sshSnapshotCache.set(record.id, result);
        }
        return result;
      })
      .finally(() => {
        if (this.inflightSshSnapshots.get(record.id) === promise) {
          this.inflightSshSnapshots.delete(record.id);
        }
      });

    this.inflightSshSnapshots.set(record.id, promise);
    return promise;
  }

  private async ensureClusterState(): Promise<CachedClusterState> {
    if (this.cachedCluster) {
      return this.cachedCluster;
    }
    return this.refreshClusterState();
  }

  async refreshClusterState(options?: { readonly force?: boolean }): Promise<CachedClusterState> {
    const currentGeneration = this.clusterConfigGeneration;
    if (
      !options?.force &&
      this.inflightClusterRefresh &&
      this.inflightClusterRefresh.generation === currentGeneration
    ) {
      return this.inflightClusterRefresh.promise;
    }

    const runGeneration = currentGeneration;
    const promise = this.executeClusterRefresh(runGeneration).finally(() => {
      if (this.inflightClusterRefresh?.promise === promise) {
        this.inflightClusterRefresh = undefined;
      }
    });

    this.inflightClusterRefresh = { generation: runGeneration, promise };
    return promise;
  }

  private async executeClusterRefresh(runGeneration: number): Promise<CachedClusterState> {
    const now = Date.now();
    const localHomes = this.runtimeStore.resolveLocalHomes();
    const sshRecords = this.sshStore.list();

    const usedPlainBotIds = new Set<string>();
    const allocateBotId = (hostId: string, folderId: string): string => {
      if (!usedPlainBotIds.has(folderId)) {
        usedPlainBotIds.add(folderId);
        return folderId;
      }
      return `${hostId}:${folderId}`;
    };

    const pricingCatalog = this.pricingService.getDynamicCatalogSnapshot();
    const displayHomeDir = this.runtimeStore.resolveDisplayHomeDir();
    const localResultsPromise = Promise.all(
      localHomes.map((home) =>
        collectLocalHostSnapshot({
          hostId: home.hostId,
          potsHome: home.physicalPath,
          homeDir: this.homeDir,
          displayHomeDir,
          ...(home.hostAliasOverride ? { hostAliasOverride: home.hostAliasOverride } : {}),
          ...(home.hostnameOverride ? { hostnameOverride: home.hostnameOverride } : {}),
          activeRestartFolderKeys: this.opsManager.getActiveRestartFolderKeys(),
          allocateBotId: (_h, f) => f,
          pricingCatalog,
          now,
        }),
      ),
    );

    const sshResultsPromise = Promise.all(
      sshRecords.map(async (record) => {
        const result = await this.collectSshHostSnapshotDeduplicated(record, now);
        return { record, result };
      }),
    );

    const [localResults, sshResults] = await Promise.all([localResultsPromise, sshResultsPromise]);

    const hosts: Host[] = [];
    const rawBots: Bot[] = [];
    const localHostPathById = new Map<string, string>();
    const remoteHostById = new Map<string, PersistedSshHostRecord>();
    const localBotById = new Map<string, LocalBotDescriptor>();
    const remoteBotById = new Map<string, RemoteBotRef>();
    const placeFactsByBotId = new Map<string, readonly RawPlaceTrafficFact[]>();
    const collaborationEventsByBotId = new Map<string, readonly RawChannelEventFact[]>();
    const wakeSourcesByBotId = new Map<string, readonly RawWakeSourceFact[]>();

    for (let i = 0; i < localResults.length; i += 1) {
      const res = localResults[i];
      const home = localHomes[i];
      hosts.push(res.host);
      localHostPathById.set(res.host.id, home.physicalPath);

      for (let j = 0; j < res.bots.length; j += 1) {
        const bot = res.bots[j];
        const desc = res.botDescriptors[j];
        const finalId = allocateBotId(res.host.id, desc.folderId);
        rawBots.push({ ...bot, id: finalId });
        localBotById.set(finalId, { ...desc, botId: finalId });
        placeFactsByBotId.set(finalId, res.placeFactsByBotId.get(bot.id) ?? []);
        collaborationEventsByBotId.set(finalId, res.collaborationEventsByBotId.get(bot.id) ?? []);
        wakeSourcesByBotId.set(finalId, res.wakeSourcesByBotId.get(bot.id) ?? []);
      }
    }

    for (const { record, result } of sshResults) {
      hosts.push(result.host);
      remoteHostById.set(record.id, record);
      for (const bot of result.bots) {
        const folderId = bot.folderId ?? bot.id;
        const finalId = allocateBotId(record.id, folderId);
        const allocatedBot: Bot = { ...bot, id: finalId, folderId };
        rawBots.push(allocatedBot);
        remoteBotById.set(finalId, { botId: finalId, folderId, record, bot: allocatedBot });
        placeFactsByBotId.set(finalId, result.placeFactsByBotId.get(bot.id) ?? []);
        collaborationEventsByBotId.set(finalId, result.collaborationEventsByBotId.get(bot.id) ?? []);
        wakeSourcesByBotId.set(finalId, result.wakeSourcesByBotId.get(bot.id) ?? []);
      }
    }

    const topology = buildClusterTopology({
      hosts,
      bots: rawBots,
      placeFactsByBotId,
      collaborationEventsByBotId,
      wakeSourcesByBotId,
      now,
    });

    const state: CachedClusterState = {
      snapshot: {
        hosts,
        bots: topology.bots,
        channels: topology.channels,
        edges: topology.edges,
      },
      interBotMessages: topology.interBotMessages,
      localHostPathById,
      remoteHostById,
      localBotById,
      remoteBotById,
      updatedAt: now,
    };
    if (runGeneration === this.clusterConfigGeneration) {
      this.cachedCluster = state;
    }
    return state;
  }

  async getRuntimeConfig(): Promise<AppRuntimeConfig> {
    const resolvedHomes = this.runtimeStore.resolveLocalHomes();
    const summaries = resolvedHomes.map((home) =>
      probeLocalHomeSummary({
        hostId: home.hostId,
        physicalPath: home.physicalPath,
        displayPath: home.displayPath,
      }),
    );
    return this.runtimeStore.buildRuntimeConfig(summaries);
  }

  async updateRuntimeConfig(patch: AppRuntimeConfigPatch): Promise<AppRuntimeConfig> {
    const updated = this.runtimeStore.updateConfig(patch, (homes) =>
      homes.map((home) =>
        probeLocalHomeSummary({
          hostId: home.hostId,
          physicalPath: home.physicalPath,
          displayPath: home.displayPath,
        }),
      ),
    );
    this.invalidateClusterCache();
    this.emitClusterEvent('config');
    return updated;
  }

  async getClusterSnapshot(): Promise<GlobalClusterSnapshot> {
    // 显式操作刚完成强制刷新并广播事件后，渲染层短窗口内的联动拉取直接复用缓存，避免重复全量采集
    if (
      this.cachedCluster &&
      this.lastExplicitRefresh &&
      this.explicitRefreshReuseWindowMs > 0 &&
      this.lastExplicitRefresh.generation === this.clusterConfigGeneration &&
      Date.now() - this.lastExplicitRefresh.completedAt <= this.explicitRefreshReuseWindowMs
    ) {
      return this.cachedCluster.snapshot;
    }
    const state = await this.refreshClusterState();
    return state.snapshot;
  }

  async getBotDetail(botId: string): Promise<BotDetailBundle> {
    const state = await this.ensureClusterState();
    const pricingCatalog = this.pricingService.getDynamicCatalogSnapshot();
    const localDesc = state.localBotById.get(botId);
    if (localDesc) {
      const detail = await collectLocalBotDetail({
        descriptor: localDesc,
        homeDir: this.homeDir,
        displayHomeDir: this.runtimeStore.resolveDisplayHomeDir(),
        pricingCatalog,
        now: Date.now(),
      });
      const interBotMessages = state.interBotMessages.filter(
        (msg) => msg.fromBotId === botId || msg.toBotId === botId,
      );
      return {
        ...detail.bundle,
        interBotMessages,
      };
    }

    const remoteRef = state.remoteBotById.get(botId);
    if (remoteRef) {
      const bundle = await collectSshRemoteBotDetail({
        record: remoteRef.record,
        folderId: remoteRef.folderId,
        botId: remoteRef.botId,
        context: this.sshContext(),
        now: Date.now(),
      });
      const interBotMessages = state.interBotMessages.filter(
        (msg) => msg.fromBotId === botId || msg.toBotId === botId,
      );
      return {
        ...bundle,
        interBotMessages,
      };
    }

    throw createIpcError('ERR_NOT_FOUND', `未找到 Bot: ${botId}`);
  }

  async getConversationPageDetail(
    botId: string,
    query?: ConversationPageQuery,
  ): Promise<ConversationPageDetail> {
    const state = await this.ensureClusterState();
    const pricingCatalog = this.pricingService.getDynamicCatalogSnapshot();
    const localDesc = state.localBotById.get(botId);
    if (localDesc) {
      return collectLocalConversationPage({
        descriptor: localDesc,
        query: query ?? {},
        pricingCatalog,
      });
    }
    const remoteRef = state.remoteBotById.get(botId);
    if (remoteRef) {
      return collectSshRemoteConversationPage({
        record: remoteRef.record,
        folderId: remoteRef.folderId,
        botId: remoteRef.botId,
        query: query ?? {},
        context: this.sshContext(),
      });
    }
    throw createIpcError('ERR_NOT_FOUND', `未找到 Bot 会话: ${botId}`);
  }

  async getBotTracePage(botId: string, query?: TracePageQuery): Promise<TracePageResult> {
    const state = await this.ensureClusterState();
    const pricingCatalog = this.pricingService.getDynamicCatalogSnapshot();
    const localDesc = state.localBotById.get(botId);
    if (localDesc) {
      return collectLocalBotTracePage({
        descriptor: localDesc,
        query: query ?? {},
        pricingCatalog,
        now: Date.now(),
      });
    }
    const remoteRef = state.remoteBotById.get(botId);
    if (remoteRef) {
      return collectSshBotTracePage({
        record: remoteRef.record,
        folderId: remoteRef.folderId,
        botId: remoteRef.botId,
        query: query ?? {},
        context: this.sshContext(),
        now: Date.now(),
      });
    }
    throw createIpcError('ERR_NOT_FOUND', `未找到 Bot 追踪记录: ${botId}`);
  }

  async getSubagentTree(
    botId: string,
    filter?: SubagentTreeFilter,
  ): Promise<readonly SubagentTaskNode[]> {
    const state = await this.ensureClusterState();
    const pricingCatalog = this.pricingService.getDynamicCatalogSnapshot();
    const localDesc = state.localBotById.get(botId);
    if (localDesc) {
      return collectLocalSubagentTree({
        descriptor: localDesc,
        homeDir: this.homeDir,
        displayHomeDir: this.runtimeStore.resolveDisplayHomeDir(),
        filter: filter ?? {},
        pricingCatalog,
        now: Date.now(),
      });
    }
    const remoteRef = state.remoteBotById.get(botId);
    if (remoteRef) {
      return collectSshRemoteSubagentTree({
        record: remoteRef.record,
        folderId: remoteRef.folderId,
        botId: remoteRef.botId,
        filter: filter ?? {},
        context: this.sshContext(),
        now: Date.now(),
      });
    }
    throw createIpcError('ERR_NOT_FOUND', `未找到 Bot: ${botId}`);
  }

  async getSubagentSessionDetail(botId: string, childId: string): Promise<SubagentSessionDetail> {
    const state = await this.ensureClusterState();
    const pricingCatalog = this.pricingService.getDynamicCatalogSnapshot();
    const localDesc = state.localBotById.get(botId);
    if (localDesc) {
      return collectLocalSubagentSession({
        descriptor: localDesc,
        childId,
        homeDir: this.homeDir,
        displayHomeDir: this.runtimeStore.resolveDisplayHomeDir(),
        pricingCatalog,
        now: Date.now(),
      });
    }
    const remoteRef = state.remoteBotById.get(botId);
    if (remoteRef) {
      return collectSshRemoteSubagentSession({
        record: remoteRef.record,
        folderId: remoteRef.folderId,
        botId: remoteRef.botId,
        childId,
        context: this.sshContext(),
        now: Date.now(),
      });
    }
    throw createIpcError('ERR_NOT_FOUND', `未找到 Bot ${botId} 的子 Agent ${childId}`);
  }

  async getAllInterBotMessages(): Promise<readonly InterBotMessage[]> {
    const state = await this.ensureClusterState();
    return state.interBotMessages;
  }

  async getChannelOverview(channelId: string): Promise<ChannelOverviewBundle> {
    const state = await this.ensureClusterState();
    const channel = state.snapshot.channels.find((item) => item.id === channelId);
    if (!channel) {
      throw createIpcError('ERR_NOT_FOUND', `未找到 Channel 端点: ${channelId}`);
    }

    const placesByBotId = new Map<string, readonly ChannelPlaceItem[]>();
    const messagesByBotId = new Map<string, readonly ChannelMessage[]>();

    const pricingCatalog = this.pricingService.getDynamicCatalogSnapshot();
    await Promise.all(
      channel.connectedBotIds.map(async (botId) => {
        const localDesc = state.localBotById.get(botId);
        if (localDesc) {
          try {
            const detail = await collectLocalBotDetail({
              descriptor: localDesc,
              homeDir: this.homeDir,
              displayHomeDir: this.runtimeStore.resolveDisplayHomeDir(),
              pricingCatalog,
              now: Date.now(),
            });
            placesByBotId.set(botId, detail.bundle.channelPlaces);
            messagesByBotId.set(botId, detail.bundle.channelMessages);
          } catch {
            // 单 Bot 读取降级不影响频道总览
          }
          return;
        }
        const remoteRef = state.remoteBotById.get(botId);
        if (!remoteRef) return;
        try {
          const bundle = await collectSshRemoteBotDetail({
            record: remoteRef.record,
            folderId: remoteRef.folderId,
            botId: remoteRef.botId,
            context: this.sshContext(),
            now: Date.now(),
          });
          placesByBotId.set(botId, bundle.channelPlaces);
          messagesByBotId.set(botId, bundle.channelMessages);
        } catch {
          // 远端单 Bot 降级不影响频道总览
        }
      }),
    );

    return buildChannelOverviewBundle({
      channel,
      allChannels: state.snapshot.channels,
      hosts: state.snapshot.hosts,
      bots: state.snapshot.bots,
      placesByBotId,
      messagesByBotId,
    });
  }

  async getGlobalTokensMetric(): Promise<TokenUsageMetric> {
    const state = await this.ensureClusterState();
    const now = Date.now();
    const hourBucket = Math.floor(now / 3_600_000);
    const pricingCatalog = this.pricingService.getDynamicCatalogSnapshot();
    const metrics: TokenUsageMetric[] = [];
    const byBot: Record<string, TokenUsageMetric> = {};

    for (const cachedBotId of this.localBotTokensCache.keys()) {
      if (!state.localBotById.has(cachedBotId)) {
        this.localBotTokensCache.delete(cachedBotId);
      }
    }

    for (const desc of state.localBotById.values()) {
      const sqliteMtimeMs = readFileMtimeMs(desc.dbPath);
      const walMtimeMs = readFileMtimeMs(`${desc.dbPath}-wal`);
      const shmMtimeMs = readFileMtimeMs(`${desc.dbPath}-shm`);
      const cached = this.localBotTokensCache.get(desc.botId);

      let botMetric: TokenUsageMetric;
      if (
        cached &&
        cached.sqliteMtimeMs === sqliteMtimeMs &&
        cached.walMtimeMs === walMtimeMs &&
        cached.shmMtimeMs === shmMtimeMs &&
        cached.hourBucket === hourBucket &&
        cached.pricingCatalogRef === pricingCatalog
      ) {
        botMetric = cached.metric;
      } else {
        botMetric = collectLocalBotTokensMetric({
          descriptor: desc,
          pricingCatalog,
          now,
        });
        // Re-stat after opening WAL DB so first-time -shm creation does not cause an immediate miss on next poll.
        this.localBotTokensCache.set(desc.botId, {
          sqliteMtimeMs: readFileMtimeMs(desc.dbPath),
          walMtimeMs: readFileMtimeMs(`${desc.dbPath}-wal`),
          shmMtimeMs: readFileMtimeMs(`${desc.dbPath}-shm`),
          hourBucket,
          pricingCatalogRef: pricingCatalog,
          metric: botMetric,
        });
      }
      metrics.push(botMetric);
      byBot[desc.botId] = botMetric;
    }
    const remoteMetrics = await Promise.all(
      [...state.remoteHostById.values()].map(async (record) => {
        try {
          const metric = await collectSshHostTokensMetric({
            record,
            context: this.sshContext(),
            now,
          });
          return { record, metric };
        } catch {
          return undefined;
        }
      }),
    );
    for (const entry of remoteMetrics) {
      if (!entry) continue;
      metrics.push(entry.metric);
      if (entry.metric.byBot) {
        for (const [folderId, botMetric] of Object.entries(entry.metric.byBot)) {
          const matchedRemote = [...state.remoteBotById.values()].find(
            (ref) => ref.record.id === entry.record.id && ref.folderId === folderId,
          );
          const mappedBotId = matchedRemote?.botId ?? folderId;
          byBot[mappedBotId] = botMetric;
        }
      }
    }
    return mergeTokenUsageMetrics(metrics, byBot);
  }

  async getSshCandidates(): Promise<readonly SshCandidateHost[]> {
    const sshConfigPath =
      this.env.POTS_UI_SSH_CONFIG_PATH ?? path.join(this.homeDir, '.ssh', 'config');
    const existingAliasesList = this.sshStore
      .list()
      .map((item) => item.alias)
      .sort((a, b) => a.localeCompare(b));
    const existingAliasesDigest = existingAliasesList.join('\0');
    let defaultUser = 'root';
    try {
      defaultUser = os.userInfo().username || 'root';
    } catch {
      defaultUser = this.env.USER || 'root';
    }

    const cached = this.sshCandidatesCache;
    if (
      cached &&
      cached.sshConfigPath === sshConfigPath &&
      cached.defaultUser === defaultUser &&
      cached.existingAliasesDigest === existingAliasesDigest &&
      computePathsMtimeDigest(cached.watchedPaths) === cached.mtimesDigest
    ) {
      return cached.candidates;
    }

    const parsed = parseSshConfigCandidatesWithFiles({
      sshConfigPath,
      homeDir: this.homeDir,
      defaultUser,
      existingAliases: new Set(existingAliasesList),
    });
    this.sshCandidatesCache = {
      sshConfigPath,
      defaultUser,
      existingAliasesDigest,
      watchedPaths: parsed.watchedPaths,
      mtimesDigest: computePathsMtimeDigest(parsed.watchedPaths),
      candidates: parsed.candidates,
    };
    return parsed.candidates;
  }

  async scanLocalPots(
    hostId?: string,
  ): Promise<{ readonly host: Host; readonly scannedBots: number }> {
    const state = await this.refreshClusterState({ force: true });
    const targetId = hostId ?? 'local';
    const host = state.snapshot.hosts.find((item) => item.id === targetId);
    if (!host) {
      throw createIpcError('ERR_NOT_FOUND', `未找到本地主机: ${targetId}`);
    }
    const scannedBots = state.snapshot.bots.filter((bot) => bot.hostId === host.id).length;
    this.markExplicitRefreshCompleted();
    this.emitClusterEvent('scan');
    return { host, scannedBots };
  }

  async testSshConnection(input: SshConnectionInput): Promise<SshTestResult> {
    validateSshConnectionInput(input);
    return executeSshTestConnection({
      input,
      context: this.sshContext(),
    });
  }

  async addSshHost(input: SshConnectionInput): Promise<{
    readonly host: Host;
    readonly addedBots: readonly Bot[];
    readonly addedEdges: readonly TopologyEdge[];
  }> {
    validateSshConnectionInput(input);
    const record = this.sshStore.upsert(input);
    this.invalidateClusterCache();
    const state = await this.refreshClusterState({ force: true });
    const host = state.snapshot.hosts.find((item) => item.id === record.id);
    if (!host) {
      throw createIpcError('ERR_NOT_FOUND', `未能加载新增 SSH 主机: ${record.alias}`);
    }
    const addedBots = state.snapshot.bots.filter((bot) => bot.hostId === host.id);
    const addedBotIds = new Set(addedBots.map((bot) => bot.id));
    const addedEdges = state.snapshot.edges.filter(
      (edge) => addedBotIds.has(edge.targetId) || addedBotIds.has(edge.sourceId),
    );
    this.markExplicitRefreshCompleted();
    this.emitClusterEvent('config');
    return { host, addedBots, addedEdges };
  }

  async removeSshHost(hostId: string): Promise<void> {
    const removed = this.sshStore.remove(hostId);
    if (!removed) {
      throw createIpcError('ERR_NOT_FOUND', `未找到 SSH 主机: ${hostId}`);
    }
    this.sshSnapshotCache.delete(hostId);
    this.inflightSshSnapshots.delete(hostId);
    this.invalidateClusterCache();
    this.emitClusterEvent('config');
  }

  async restartBot(botId: string): Promise<Bot> {
    const state = await this.ensureClusterState();
    const localDesc = state.localBotById.get(botId);
    if (localDesc) {
      const updatedBot = await this.opsManager.restartLocalBot({
        hostId: localDesc.hostId,
        potsHome: localDesc.potsHome,
        folderId: localDesc.folderId,
        botId: localDesc.botId,
        allocateBotId: (_h, f) => (f === localDesc.folderId ? localDesc.botId : f),
        options: {
          env: this.env,
          homeDir: this.homeDir,
          stopWaitMs: this.opsStopWaitMs,
          startWaitMs: this.opsStartWaitMs,
        },
      });
      await this.refreshClusterState({ force: true });
      this.markExplicitRefreshCompleted();
      this.emitClusterEvent('ops');
      return updatedBot;
    }

    const remoteRef = state.remoteBotById.get(botId);
    if (remoteRef) {
      const restartedBot = await restartSshRemoteBot({
        record: remoteRef.record,
        folderId: remoteRef.folderId,
        botId: remoteRef.botId,
        context: this.sshContext(),
        stopWaitMs: this.opsStopWaitMs,
        startWaitMs: this.opsStartWaitMs,
      });
      const nextState = await this.refreshClusterState({ force: true });
      const updated = nextState.snapshot.bots.find((bot) => bot.id === botId) ?? restartedBot;
      this.markExplicitRefreshCompleted();
      this.emitClusterEvent('ops');
      return updated;
    }

    throw createIpcError('ERR_NOT_FOUND', `未找到 Bot: ${botId}`);
  }

  async restartHostGateway(hostId: string): Promise<{
    readonly host: Host;
    readonly updatedBots: readonly Bot[];
  }> {
    const state = await this.ensureClusterState();
    const localPath = state.localHostPathById.get(hostId);
    if (localPath) {
      assertMutablePotsHome({
        connectionMode: 'local',
        potsHome: localPath,
        env: this.env,
        homeDir: this.homeDir,
      });

      const folderToBotId = new Map<string, string>();
      for (const desc of state.localBotById.values()) {
        if (desc.hostId === hostId) {
          folderToBotId.set(desc.folderId, desc.botId);
        }
      }

      const result = await this.opsManager.restartLocalGateway({
        hostId,
        potsHome: localPath,
        allocateBotId: (_h, folderId) => folderToBotId.get(folderId) ?? folderId,
        options: {
          env: this.env,
          homeDir: this.homeDir,
          stopWaitMs: this.opsStopWaitMs,
          startWaitMs: this.opsStartWaitMs,
        },
      });
      const nextState = await this.refreshClusterState({ force: true });
      const refreshedHost = nextState.snapshot.hosts.find((item) => item.id === hostId) ?? result.host;
      const refreshedBots = nextState.snapshot.bots.filter((bot) => bot.hostId === hostId);
      this.markExplicitRefreshCompleted();
      this.emitClusterEvent('ops');
      return {
        host: refreshedHost,
        updatedBots: refreshedBots.length > 0 ? refreshedBots : result.updatedBots,
      };
    }

    const remoteRecord = state.remoteHostById.get(hostId);
    if (remoteRecord) {
      const folderToBotId: Record<string, string> = {};
      for (const ref of state.remoteBotById.values()) {
        if (ref.record.id === hostId) {
          folderToBotId[ref.folderId] = ref.botId;
        }
      }
      const result = await restartSshRemoteGateway({
        record: remoteRecord,
        folderToBotId,
        context: this.sshContext(),
        stopWaitMs: this.opsStopWaitMs,
        startWaitMs: this.opsStartWaitMs,
        now: Date.now(),
      });
      const nextState = await this.refreshClusterState({ force: true });
      const refreshedHost = nextState.snapshot.hosts.find((item) => item.id === hostId) ?? result.host;
      const refreshedBots = nextState.snapshot.bots.filter((bot) => bot.hostId === hostId);
      this.markExplicitRefreshCompleted();
      this.emitClusterEvent('ops');
      return {
        host: refreshedHost,
        updatedBots: refreshedBots.length > 0 ? refreshedBots : result.updatedBots,
      };
    }

    throw createIpcError('ERR_NOT_FOUND', `未找到可重启的主机: ${hostId}`);
  }

  getPollIntervalMs(): number {
    return this.runtimeStore.resolvePollIntervalMs();
  }
}

export function registerPotsIpcHandlers(params: {
  readonly ipcMain: IpcMain;
  readonly service: PotsBackendService;
  readonly getWindows?: () => readonly BrowserWindow[];
}): { readonly dispose: () => void } {
  const { ipcMain, service } = params;

  ipcMain.handle(POTS_IPC_CHANNELS.RUNTIME_GET_CONFIG, async () => service.getRuntimeConfig());

  ipcMain.handle(POTS_IPC_CHANNELS.RUNTIME_UPDATE_CONFIG, async (_event, patch: unknown) =>
    service.updateRuntimeConfig(parseRuntimeConfigPatch(patch)),
  );

  ipcMain.handle(POTS_IPC_CHANNELS.CLUSTER_GET_SNAPSHOT, async () => service.getClusterSnapshot());

  ipcMain.handle(POTS_IPC_CHANNELS.CLUSTER_GET_INTERBOT_MESSAGES, async () =>
    service.getAllInterBotMessages(),
  );

  ipcMain.handle(POTS_IPC_CHANNELS.CLUSTER_GET_GLOBAL_TOKENS, async () =>
    service.getGlobalTokensMetric(),
  );

  ipcMain.handle(POTS_IPC_CHANNELS.CHANNEL_GET_OVERVIEW, async (_event, channelId: unknown) =>
    service.getChannelOverview(requireNonEmptyString(channelId, 'channelId')),
  );

  ipcMain.handle(POTS_IPC_CHANNELS.BOT_GET_DETAIL, async (_event, botId: unknown) =>
    service.getBotDetail(requireNonEmptyString(botId, 'botId')),
  );

  ipcMain.handle(
    POTS_IPC_CHANNELS.BOT_GET_CONVERSATION_PAGE,
    async (_event, botId: unknown, query: unknown) =>
      service.getConversationPageDetail(
        requireNonEmptyString(botId, 'botId'),
        parseConversationPageQuery(query),
      ),
  );

  ipcMain.handle(
    POTS_IPC_CHANNELS.BOT_GET_TRACE_PAGE,
    async (_event, botId: unknown, query: unknown) =>
      service.getBotTracePage(
        requireNonEmptyString(botId, 'botId'),
        parseTracePageQuery(query),
      ),
  );

  ipcMain.handle(
    POTS_IPC_CHANNELS.BOT_GET_SUBAGENT_TREE,
    async (_event, botId: unknown, filter: unknown) =>
      service.getSubagentTree(
        requireNonEmptyString(botId, 'botId'),
        parseSubagentTreeFilter(filter),
      ),
  );

  ipcMain.handle(
    POTS_IPC_CHANNELS.BOT_GET_SUBAGENT_SESSION,
    async (_event, botId: unknown, childId: unknown) =>
      service.getSubagentSessionDetail(
        requireNonEmptyString(botId, 'botId'),
        requireNonEmptyString(childId, 'childId'),
      ),
  );

  ipcMain.handle(POTS_IPC_CHANNELS.HOST_SCAN_LOCAL, async (_event, hostId: unknown) =>
    service.scanLocalPots(parseOptionalString(hostId, 'hostId')),
  );

  ipcMain.handle(POTS_IPC_CHANNELS.SSH_GET_CANDIDATES, async () => service.getSshCandidates());

  ipcMain.handle(POTS_IPC_CHANNELS.SSH_TEST_CONNECTION, async (_event, input: unknown) =>
    service.testSshConnection(parseSshConnectionInput(input)),
  );

  ipcMain.handle(POTS_IPC_CHANNELS.SSH_ADD_HOST, async (_event, input: unknown) =>
    service.addSshHost(parseSshConnectionInput(input)),
  );

  ipcMain.handle(POTS_IPC_CHANNELS.SSH_REMOVE_HOST, async (_event, hostId: unknown) =>
    service.removeSshHost(requireNonEmptyString(hostId, 'hostId')),
  );

  ipcMain.handle(POTS_IPC_CHANNELS.OPS_RESTART_BOT, async (_event, botId: unknown) =>
    service.restartBot(requireNonEmptyString(botId, 'botId')),
  );

  ipcMain.handle(POTS_IPC_CHANNELS.OPS_RESTART_GATEWAY, async (_event, hostId: unknown) =>
    service.restartHostGateway(requireNonEmptyString(hostId, 'hostId')),
  );

  // 轮询完全由渲染层三态窗口状态机单一调度，主进程不再维护独立定时轮询循环
  return {
    dispose: () => {
      for (const channel of Object.values(POTS_IPC_CHANNELS)) {
        if (
          channel !== POTS_IPC_CHANNELS.EVENT_CLUSTER_UPDATED &&
          channel !== POTS_IPC_CHANNELS.EVENT_WINDOW_ACTIVITY &&
          channel !== POTS_IPC_CHANNELS.WINDOW_GET_ACTIVITY
        ) {
          ipcMain.removeHandler(channel);
        }
      }
    },
  };
}

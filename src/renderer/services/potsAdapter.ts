import {
  buildGlobalTokenUsage,
  createBotDetailBundle,
  GLOBAL_INTER_BOT_MESSAGES,
} from '../data/botDetails';
import {
  buildBotDeepDataset,
  countSubagentNodes,
  filterSubagentTree,
  queryConversationPageDetail,
  querySubagentSessionDetail,
  type BotDeepDataset,
} from '../data/deepSessions';
import {
  INITIAL_BOTS,
  INITIAL_CHANNELS,
  INITIAL_EDGES,
  INITIAL_HOSTS,
  SSH_CANDIDATE_HOSTS,
} from '../data/hostsAndBots';
import type {
  AppRuntimeConfig,
  AppRuntimeConfigPatch,
  Bot,
  BotDetailBundle,
  Channel,
  ChannelMessage,
  ChannelOverviewBundle,
  ChannelPlaceItem,
  ClusterUpdatedEvent,
  ConversationPageDetail,
  ConversationPageQuery,
  DataSourceMode,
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
} from '../types/pots';
import { computeTopologyLayout } from '../utils/topologyLayout';

export type { PotsHostAdapter } from '../types/pots';

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });
}

export class MockPotsHostAdapter implements PotsHostAdapter {
  private hosts: Host[];
  private bots: Bot[];
  private channels: Channel[];
  private edges: TopologyEdge[];
  private detailCache: Map<string, BotDetailBundle>;
  private deepDatasetCache: Map<string, BotDeepDataset>;
  private mode: DataSourceMode;
  private localPotsHomes: string[];
  private pollIntervalMs: number;
  private listeners: Set<(event: ClusterUpdatedEvent) => void>;

  constructor() {
    this.hosts = [...INITIAL_HOSTS];
    this.bots = INITIAL_BOTS.map((bot) => ({
      ...bot,
      folderId: bot.folderId ?? bot.id,
    }));
    this.channels = [...INITIAL_CHANNELS];
    this.edges = [...INITIAL_EDGES];
    this.detailCache = new Map<string, BotDetailBundle>();
    this.deepDatasetCache = new Map<string, BotDeepDataset>();
    this.mode = 'demo';
    this.localPotsHomes = ['~/.pots'];
    this.pollIntervalMs = 5_000;
    this.listeners = new Set();
    this.syncChannelBindings();
    this.rebuildDetails();
  }

  private emitUpdated(reason: ClusterUpdatedEvent['reason']): void {
    const event: ClusterUpdatedEvent = { updatedAt: Date.now(), reason };
    for (const listener of this.listeners) {
      listener(event);
    }
  }

  private rebuildDetails(): void {
    const hostMap = new Map(this.hosts.map((h) => [h.id, h]));
    const updatedBots: Bot[] = [];
    for (const bot of this.bots) {
      const host = hostMap.get(bot.hostId);
      if (host) {
        const deep = buildBotDeepDataset(bot, host);
        const totalSubagentsCount = countSubagentNodes(deep.subagentTree);
        const enrichedBot: Bot = {
          ...bot,
          folderId: bot.folderId ?? bot.id,
          totalSubagentsCount,
        };
        updatedBots.push(enrichedBot);
        this.deepDatasetCache.set(enrichedBot.id, deep);
        this.detailCache.set(enrichedBot.id, createBotDetailBundle(enrichedBot, host));
      } else {
        updatedBots.push(bot);
      }
    }
    this.bots = updatedBots;
  }

  private ensureDeepDataset(bot: Bot): BotDeepDataset {
    const existing = this.deepDatasetCache.get(bot.id);
    if (existing) return existing;
    const host = this.hosts.find((h) => h.id === bot.hostId);
    if (!host) {
      throw new Error(`[ERR_NOT_FOUND] Host not found: ${bot.hostId}`);
    }
    const built = buildBotDeepDataset(bot, host);
    this.deepDatasetCache.set(bot.id, built);
    return built;
  }

  private syncChannelBindings(): void {
    this.channels = this.channels.map((ch) => {
      const connectedBots = this.bots.filter(
        (bot) =>
          bot.channels.some((binding) => binding.endpointIds?.includes(ch.id)) ||
          this.edges.some(
            (edge) =>
              edge.kind === 'channel-to-bot' && edge.sourceId === ch.id && edge.targetId === bot.id,
          ),
      );
      const connectedBotIds = connectedBots.map((bot) => bot.id);
      const hasIssue = connectedBots.some((bot) => {
        if (bot.status === 'offline' || bot.status === 'error') return true;
        const matchedBinding =
          bot.channels.find((b) => b.endpointIds?.includes(ch.id)) ??
          bot.channels.find((b) => b.type === ch.platform);
        return Boolean(matchedBinding && !matchedBinding.connected);
      });
      return {
        ...ch,
        connectedBotIds,
        healthy: connectedBotIds.length > 0 && !hasIssue,
      };
    });
  }

  async getRuntimeConfig(): Promise<AppRuntimeConfig> {
    const localHosts = this.hosts.filter((h) => h.connectionMode === 'local');
    return {
      mode: this.mode,
      localPotsHomes: [...this.localPotsHomes],
      effectiveLocalHomes: this.localPotsHomes.map((homePath, index) => {
        const matchedHost = localHosts[index] ?? localHosts[0];
        const botCount = matchedHost
          ? this.bots.filter((b) => b.hostId === matchedHost.id).length
          : 0;
        return {
          hostId: matchedHost?.id ?? (index === 0 ? 'local' : `local-${index + 1}`),
          potsHome: homePath,
          displayPath: homePath,
          exists: true,
          gatewayRunning: matchedHost?.gateway.running ?? false,
          botCount: index === 0 ? botCount : 0,
        };
      }),
      pollIntervalMs: this.pollIntervalMs,
      isTestMode: false,
      protectedRealHome: false,
    };
  }

  async updateRuntimeConfig(patch: AppRuntimeConfigPatch): Promise<AppRuntimeConfig> {
    if (patch.mode) {
      this.mode = patch.mode;
    }
    if (patch.localPotsHomes) {
      const cleaned = patch.localPotsHomes.map((p) => p.trim()).filter((p) => p.length > 0);
      this.localPotsHomes = cleaned.length > 0 ? Array.from(new Set(cleaned)) : ['~/.pots'];
    }
    if (patch.pollIntervalMs && patch.pollIntervalMs >= 1_000) {
      this.pollIntervalMs = patch.pollIntervalMs;
    }
    this.emitUpdated('config');
    return this.getRuntimeConfig();
  }

  async getClusterSnapshot(): Promise<GlobalClusterSnapshot> {
    return {
      hosts: [...this.hosts],
      bots: [...this.bots],
      channels: [...this.channels],
      edges: [...this.edges],
    };
  }

  async getBotDetail(botId: string): Promise<BotDetailBundle> {
    const bot = this.bots.find((b) => b.id === botId);
    if (!bot) {
      throw new Error(`[ERR_NOT_FOUND] Bot not found: ${botId}`);
    }
    const host = this.hosts.find((h) => h.id === bot.hostId);
    if (!host) {
      throw new Error(`[ERR_NOT_FOUND] Host not found: ${bot.hostId}`);
    }
    const bundle = createBotDetailBundle(bot, host);
    this.detailCache.set(bot.id, bundle);
    return bundle;
  }

  async getConversationPageDetail(
    botId: string,
    query?: ConversationPageQuery,
  ): Promise<ConversationPageDetail> {
    const bot = this.bots.find((b) => b.id === botId);
    if (!bot) {
      throw new Error(`[ERR_NOT_FOUND] Bot not found: ${botId}`);
    }
    const dataset = this.ensureDeepDataset(bot);
    return queryConversationPageDetail(bot, dataset, query);
  }

  async getSubagentTree(
    botId: string,
    filter?: SubagentTreeFilter,
  ): Promise<readonly SubagentTaskNode[]> {
    const bot = this.bots.find((b) => b.id === botId);
    if (!bot) {
      throw new Error(`[ERR_NOT_FOUND] Bot not found: ${botId}`);
    }
    const dataset = this.ensureDeepDataset(bot);
    return filterSubagentTree(dataset.subagentTree, filter);
  }

  async getSubagentSessionDetail(botId: string, childId: string): Promise<SubagentSessionDetail> {
    const bot = this.bots.find((b) => b.id === botId);
    if (!bot) {
      throw new Error(`[ERR_NOT_FOUND] Bot not found: ${botId}`);
    }
    const dataset = this.ensureDeepDataset(bot);
    return querySubagentSessionDetail(botId, childId, dataset);
  }

  async getAllInterBotMessages(): Promise<readonly InterBotMessage[]> {
    return GLOBAL_INTER_BOT_MESSAGES;
  }

  async getChannelOverview(channelId: string): Promise<ChannelOverviewBundle> {
    const channel = this.channels.find((c) => c.id === channelId);
    if (!channel) {
      throw new Error(`[ERR_NOT_FOUND] Channel not found: ${channelId}`);
    }
    const hostMap = new Map(this.hosts.map((h) => [h.id, h]));
    const layout = computeTopologyLayout(this.hosts, this.bots, this.channels, this.edges);
    const platformGroup = layout.channelGroups.find((g) => g.platform === channel.platform);
    const channelById = new Map(this.channels.map((c) => [c.id, c]));
    const siblingEndpoints = platformGroup
      ? platformGroup.endpointIds
          .map((id) => channelById.get(id))
          .filter((c): c is Channel => Boolean(c))
      : this.channels.filter((c) => c.platform === channel.platform);

    const boundBotIdSet = new Set(channel.connectedBotIds);
    const bindings: {
      readonly bot: Bot;
      readonly hostAlias: string;
      readonly binding: Bot['channels'][number];
    }[] = [];
    const exactPlacesMap = new Map<string, ChannelPlaceItem>();
    const fallbackPlacesMap = new Map<string, ChannelPlaceItem>();
    const exactMessages: ChannelMessage[] = [];
    const fallbackMessages: ChannelMessage[] = [];

    for (const bot of this.bots) {
      const isBound =
        boundBotIdSet.has(bot.id) ||
        bot.channels.some((c) => c.endpointIds?.includes(channel.id)) ||
        this.edges.some(
          (e) => e.kind === 'channel-to-bot' && e.sourceId === channel.id && e.targetId === bot.id,
        );
      if (!isBound) continue;
      const binding =
        bot.channels.find((c) => c.endpointIds?.includes(channel.id)) ??
        bot.channels.find((c) => c.type === channel.platform);
      if (!binding) continue;
      const host = hostMap.get(bot.hostId);
      bindings.push({
        bot,
        hostAlias: host?.alias ?? bot.hostId,
        binding,
      });
      const detail =
        this.detailCache.get(bot.id) ?? (host ? createBotDetailBundle(bot, host) : undefined);
      if (detail) {
        for (const place of detail.channelPlaces) {
          if (place.address === channel.placeAddress && !exactPlacesMap.has(place.address)) {
            exactPlacesMap.set(place.address, place);
          } else if (place.platform === channel.platform && !fallbackPlacesMap.has(place.address)) {
            fallbackPlacesMap.set(place.address, place);
          }
        }
        for (const msg of detail.channelMessages) {
          if (msg.placeAddress === channel.placeAddress) {
            exactMessages.push(msg);
          } else if (msg.platform === channel.platform) {
            fallbackMessages.push(msg);
          }
        }
      }
    }

    const selectedMessages = exactMessages.length > 0 ? exactMessages : fallbackMessages;
    selectedMessages.sort((a, b) => b.timestamp - a.timestamp);
    const selectedPlaces =
      exactPlacesMap.size > 0
        ? Array.from(exactPlacesMap.values())
        : Array.from(fallbackPlacesMap.values());

    return {
      channel,
      siblingEndpoints,
      bindings,
      places: selectedPlaces,
      recentMessages: selectedMessages.slice(0, 20),
    };
  }

  async getGlobalTokensMetric(): Promise<TokenUsageMetric> {
    return buildGlobalTokenUsage(this.bots);
  }

  async getSshCandidates(): Promise<readonly SshCandidateHost[]> {
    const existingIds = new Set(this.hosts.map((h) => h.id));
    return SSH_CANDIDATE_HOSTS.filter((c) => !existingIds.has(c.alias));
  }

  async scanLocalPots(hostId?: string): Promise<{ readonly host: Host; readonly scannedBots: number }> {
    await delay(650);
    const now = Date.now();
    const resolvedHostId =
      hostId ?? this.hosts.find((h) => h.connectionMode === 'local')?.id ?? this.hosts[0]?.id;
    if (!resolvedHostId) {
      throw new Error('[ERR_NOT_FOUND] No local host configured');
    }
    this.hosts = this.hosts.map((h) =>
      h.id === resolvedHostId
        ? {
            ...h,
            gateway: {
              ...h.gateway,
              lastScanAt: now,
              lastAliveAt: now,
            },
          }
        : h,
    );
    const updated = this.hosts.find((h) => h.id === resolvedHostId);
    if (!updated) {
      throw new Error(`[ERR_NOT_FOUND] Host not found: ${resolvedHostId}`);
    }
    const scannedBots = this.bots.filter((b) => b.hostId === resolvedHostId).length;
    this.emitUpdated('scan');
    return { host: updated, scannedBots };
  }

  async testSshConnection(input: SshConnectionInput): Promise<SshTestResult> {
    await delay(650);
    const matched = SSH_CANDIDATE_HOSTS.find((c) => c.alias === input.alias || c.host === input.host);
    const latencyMs = matched?.latencyMs ?? 28;
    const gatewayPid = matched?.gatewayPid ?? 50211;
    const gatewayVersion = matched?.gatewayVersion ?? '0.9.4';
    const osDescription = matched?.osDescription ?? 'Ubuntu 24.04 LTS (x86_64)';
    const discoveredBotNames = matched?.discoveredBotNames ?? [
      `${input.alias}-monitor`,
      `${input.alias}-relay`,
    ];

    return {
      ok: true,
      latencyMs,
      gatewayPid,
      gatewayVersion,
      osDescription,
      discoveredBotNames,
      steps: [
        {
          step: 1,
          label: 'SSH 握手与密钥认证',
          detail: `通过 (${input.user}@${input.host}:${input.port}, ${latencyMs}ms)`,
          status: 'ok',
        },
        {
          step: 2,
          label: '远端运行环境与 Gateway 状态探测',
          detail: `Node v24 · 运行正常 (PID ${gatewayPid}, Pots v${gatewayVersion}, ${input.potsHome})`,
          status: 'ok',
        },
        {
          step: 3,
          label: '只读扫描远端 Bot 实例',
          detail: `发现 ${discoveredBotNames.length} 个有效 Bot 实例 (${discoveredBotNames.join(', ')})`,
          status: 'ok',
        },
      ],
    };
  }

  async addSshHost(input: SshConnectionInput): Promise<{
    readonly host: Host;
    readonly addedBots: readonly Bot[];
    readonly addedEdges: readonly TopologyEdge[];
  }> {
    const matched = SSH_CANDIDATE_HOSTS.find((c) => c.alias === input.alias || c.host === input.host);
    const now = Date.now();
    const hostId =
      input.alias
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9-_]/g, '-') || `ssh-${this.hosts.length + 1}`;
    const uniqueHostId = this.hosts.some((h) => h.id === hostId)
      ? `${hostId}-${this.hosts.length + 1}`
      : hostId;

    const newHost: Host = {
      id: uniqueHostId,
      alias: input.alias.trim() || uniqueHostId,
      hostname: input.host.trim(),
      osDescription: matched?.osDescription ?? 'Ubuntu 24.04 LTS (x86_64)',
      connectionMode: 'ssh',
      sshConfig: {
        host: input.host.trim(),
        port: input.port,
        user: input.user.trim(),
        authMethod: input.authMethod,
        identityFile: input.authMethod === 'identity-file' ? input.identityFile : undefined,
        fromSshConfig: input.fromSshConfig,
        latencyMs: matched?.latencyMs ?? 28,
      },
      potsHome: input.potsHome.trim() || '~/.pots',
      reachability: 'online',
      gateway: {
        running: true,
        pid: matched?.gatewayPid ?? 50211,
        version: matched?.gatewayVersion ?? '0.9.4',
        serviceInstalled: true,
        serviceKind: 'systemd --user',
        pageServerPort: 19430 + this.hosts.length,
        lastScanAt: now,
        lastAliveAt: now,
      },
    };

    const botNames = matched?.discoveredBotNames ?? [`${uniqueHostId}-monitor`, `${uniqueHostId}-relay`];
    const addedBots: Bot[] = [
      {
        id: botNames[0] ?? `${uniqueHostId}-monitor`,
        hostId: uniqueHostId,
        folderId: botNames[0] ?? `${uniqueHostId}-monitor`,
        name: botNames[0] ?? `${uniqueHostId}-monitor`,
        status: 'working',
        statusReason: `正在巡检 ${newHost.alias} 节点指标与远端服务健康度`,
        model: 'agy/gemini-4-hydrogen',
        thinking: 'high',
        judge: 'typesafe/jev-latest',
        context: {
          usedTokens: 124_000,
          windowTokens: 1_048_576,
          compactAtTokens: 983_040,
          pageIndex: 2,
          lastTurnPageAt: now - 4 * 3_600_000,
        },
        activeChildrenCount: 0,
        totalSubagentsCount: 2,
        pendingTimersCount: 1,
        tokenSummary24h: {
          totalInputTokens: 760_000,
          cacheReadTokens: 676_400,
          cacheWriteTokens: 24_000,
          outputTokens: 31_200,
          costUsd: 0.68,
          requestsCount: 26,
        },
        channels: [
          {
            id: 'slack-ops',
            type: 'slack',
            selfAddress: `slack:@U09_${uniqueHostId.toUpperCase()}_1`,
            connected: true,
            secretsMasked: `secrets/slack-${botNames[0] ?? `${uniqueHostId}-monitor`}.env [secret]`,
            endpointIds: ['ch-slack-ops'],
            wakeFrom: ['slack:#C09OPS02'],
          },
        ],
        hasDefinitionError: false,
      },
      {
        id: botNames[1] ?? `${uniqueHostId}-relay`,
        hostId: uniqueHostId,
        folderId: botNames[1] ?? `${uniqueHostId}-relay`,
        name: botNames[1] ?? `${uniqueHostId}-relay`,
        status: 'idle',
        statusReason: `已接入 ${newHost.alias} Gateway，静默监听归档与事件同步`,
        model: 'agy/claude-sonnet-5-5',
        thinking: 'medium',
        judge: 'off',
        context: {
          usedTokens: 58_400,
          windowTokens: 200_000,
          compactAtTokens: 180_000,
          pageIndex: 1,
        },
        activeChildrenCount: 0,
        totalSubagentsCount: 2,
        pendingTimersCount: 0,
        tokenSummary24h: {
          totalInputTokens: 420_000,
          cacheReadTokens: 369_600,
          cacheWriteTokens: 14_000,
          outputTokens: 18_400,
          costUsd: 0.72,
          requestsCount: 15,
        },
        channels: [
          {
            id: 'telegram-oss',
            type: 'telegram',
            selfAddress: `telegram:@${uniqueHostId}_relay_bot`,
            connected: true,
            secretsMasked: `secrets/telegram-${botNames[1] ?? `${uniqueHostId}-relay`}.env [secret]`,
            endpointIds: ['ch-tg-oss'],
            wakeFrom: ['telegram:-1002900202'],
          },
        ],
        hasDefinitionError: false,
      },
    ];

    const addedEdges: TopologyEdge[] = [
      {
        id: `e-slack-ops-${addedBots[0].id}`,
        kind: 'channel-to-bot',
        sourceId: 'ch-slack-ops',
        targetId: addedBots[0].id,
        channelPlatform: 'slack',
        placeName: '#ops-triage',
        interactionMode: 'external-message',
        messages24h: 48,
        wakes24h: 12,
        lastActiveAt: now - 30_000,
        activeNow: true,
      },
      {
        id: `e-tg-oss-${addedBots[1].id}`,
        kind: 'channel-to-bot',
        sourceId: 'ch-tg-oss',
        targetId: addedBots[1].id,
        channelPlatform: 'telegram',
        placeName: 'Pots OSS Community',
        interactionMode: 'external-message',
        messages24h: 19,
        wakes24h: 5,
        lastActiveAt: now - 900_000,
        activeNow: false,
      },
      {
        id: `e-bot-${addedBots[0].id}-${addedBots[1].id}`,
        kind: 'bot-to-bot',
        sourceId: addedBots[0].id,
        targetId: addedBots[1].id,
        channelPlatform: 'slack',
        placeName: 'pots wake',
        interactionMode: 'pots-wake',
        messages24h: 6,
        wakes24h: 6,
        lastActiveAt: now - 120_000,
        activeNow: true,
      },
    ];

    this.hosts = [...this.hosts, newHost];
    this.bots = [...this.bots, ...addedBots];
    this.edges = [...this.edges, ...addedEdges];
    this.syncChannelBindings();
    this.rebuildDetails();
    this.emitUpdated('ops');

    return { host: newHost, addedBots, addedEdges };
  }

  async removeSshHost(hostId: string): Promise<void> {
    const removedBotIds = new Set(this.bots.filter((b) => b.hostId === hostId).map((b) => b.id));
    this.hosts = this.hosts.filter((h) => h.id !== hostId);
    this.bots = this.bots.filter((b) => b.hostId !== hostId);
    this.edges = this.edges.filter(
      (e) => !removedBotIds.has(e.sourceId) && !removedBotIds.has(e.targetId),
    );
    for (const botId of removedBotIds) {
      this.detailCache.delete(botId);
      this.deepDatasetCache.delete(botId);
    }
    this.syncChannelBindings();
    this.emitUpdated('ops');
  }

  async restartBot(botId: string): Promise<Bot> {
    await delay(1_200);
    const existing = this.bots.find((b) => b.id === botId);
    if (!existing) {
      throw new Error(`[ERR_NOT_FOUND] Bot not found: ${botId}`);
    }

    const nextStatus: Bot['status'] =
      existing.status === 'offline'
        ? 'idle'
        : existing.status === 'error' && !existing.hasDefinitionError
          ? 'idle'
          : existing.status === 'restarting'
            ? 'idle'
            : existing.status;

    const updatedBot: Bot = {
      ...existing,
      status: nextStatus,
      statusReason:
        existing.status === 'offline'
          ? '已完成宿主重启，control.sock 响应正常，当前在线休眠待命'
          : existing.hasDefinitionError
            ? '进程已重启，仍沿用上一份有效定义运行（待修正 bot.json.error）'
            : '已完成重启，网关连接与心跳已刷新',
      channels: existing.channels.map((c) =>
        existing.status === 'offline' ? { ...c, connected: true, statusNote: '已重新连接' } : c,
      ),
    };

    this.bots = this.bots.map((b) => (b.id === botId ? updatedBot : b));
    if (nextStatus === 'idle') {
      this.edges = this.edges.map((e) =>
        e.targetId === botId || e.sourceId === botId ? { ...e, hasError: false } : e,
      );
    }
    this.syncChannelBindings();
    const host = this.hosts.find((h) => h.id === updatedBot.hostId);
    if (host) {
      this.deepDatasetCache.set(updatedBot.id, buildBotDeepDataset(updatedBot, host));
      this.detailCache.set(updatedBot.id, createBotDetailBundle(updatedBot, host));
    }
    this.emitUpdated('ops');
    return updatedBot;
  }

  async restartHostGateway(hostId: string): Promise<{
    readonly host: Host;
    readonly updatedBots: readonly Bot[];
  }> {
    await delay(1_500);
    const now = Date.now();
    const nextPid = 52000 + Math.floor(Math.random() * 18000);
    this.hosts = this.hosts.map((h) =>
      h.id === hostId
        ? {
            ...h,
            reachability: 'online',
            gateway: {
              ...h.gateway,
              running: true,
              pid: nextPid,
              lastAliveAt: now,
              lastScanAt: now,
            },
          }
        : h,
    );

    const updatedBots: Bot[] = [];
    this.bots = this.bots.map((b) => {
      if (b.hostId !== hostId) return b;
      const recovered: Bot = {
        ...b,
        status: b.status === 'offline' ? 'idle' : b.status === 'restarting' ? 'idle' : b.status,
        statusReason:
          b.status === 'offline'
            ? `主机 Gateway (PID ${nextPid}) 重启后已重新拉起，control.sock 响应正常`
            : b.statusReason,
        channels: b.channels.map((c) => (b.status === 'offline' ? { ...c, connected: true } : c)),
      };
      updatedBots.push(recovered);
      return recovered;
    });

    const hostBotIds = new Set(updatedBots.map((b) => b.id));
    this.edges = this.edges.map((e) =>
      hostBotIds.has(e.targetId) &&
      e.hasError &&
      this.bots.find((b) => b.id === e.targetId)?.status === 'idle'
        ? { ...e, hasError: false }
        : e,
    );

    this.syncChannelBindings();
    this.rebuildDetails();
    this.emitUpdated('ops');

    const updatedHost = this.hosts.find((h) => h.id === hostId);
    if (!updatedHost) {
      throw new Error(`[ERR_NOT_FOUND] Host not found: ${hostId}`);
    }
    return { host: updatedHost, updatedBots };
  }

  onClusterUpdated(listener: (event: ClusterUpdatedEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}

export class CompositePotsHostAdapter implements PotsHostAdapter {
  private readonly mock: MockPotsHostAdapter;
  private cachedMode: DataSourceMode | null;

  constructor(mockAdapter = new MockPotsHostAdapter()) {
    this.mock = mockAdapter;
    this.cachedMode = null;
  }

  private getNativeApi(): PotsHostAdapter | undefined {
    return typeof window !== 'undefined' ? window.potsApi : undefined;
  }

  private async resolveMode(): Promise<DataSourceMode> {
    const api = this.getNativeApi();
    if (!api) {
      this.cachedMode = 'demo';
      return 'demo';
    }
    if (this.cachedMode !== null) {
      return this.cachedMode;
    }
    const cfg = await api.getRuntimeConfig();
    this.cachedMode = cfg.mode;
    return cfg.mode;
  }

  private async activeBackend(): Promise<PotsHostAdapter> {
    const api = this.getNativeApi();
    if (!api) return this.mock;
    const mode = await this.resolveMode();
    return mode === 'real' ? api : this.mock;
  }

  async getRuntimeConfig(): Promise<AppRuntimeConfig> {
    const api = this.getNativeApi();
    if (api) {
      const cfg = await api.getRuntimeConfig();
      this.cachedMode = cfg.mode;
      return cfg;
    }
    this.cachedMode = 'demo';
    return this.mock.getRuntimeConfig();
  }

  async updateRuntimeConfig(patch: AppRuntimeConfigPatch): Promise<AppRuntimeConfig> {
    const api = this.getNativeApi();
    if (api) {
      const cfg = await api.updateRuntimeConfig(patch);
      this.cachedMode = cfg.mode;
      return cfg;
    }
    const next = await this.mock.updateRuntimeConfig({ ...patch, mode: 'demo' });
    this.cachedMode = 'demo';
    return next;
  }

  async getClusterSnapshot(): Promise<GlobalClusterSnapshot> {
    return (await this.activeBackend()).getClusterSnapshot();
  }

  async getBotDetail(botId: string): Promise<BotDetailBundle> {
    return (await this.activeBackend()).getBotDetail(botId);
  }

  async getConversationPageDetail(
    botId: string,
    query?: ConversationPageQuery,
  ): Promise<ConversationPageDetail> {
    return (await this.activeBackend()).getConversationPageDetail(botId, query);
  }

  async getSubagentTree(
    botId: string,
    filter?: SubagentTreeFilter,
  ): Promise<readonly SubagentTaskNode[]> {
    return (await this.activeBackend()).getSubagentTree(botId, filter);
  }

  async getSubagentSessionDetail(botId: string, childId: string): Promise<SubagentSessionDetail> {
    return (await this.activeBackend()).getSubagentSessionDetail(botId, childId);
  }

  async getAllInterBotMessages(): Promise<readonly InterBotMessage[]> {
    return (await this.activeBackend()).getAllInterBotMessages();
  }

  async getChannelOverview(channelId: string): Promise<ChannelOverviewBundle> {
    return (await this.activeBackend()).getChannelOverview(channelId);
  }

  async getGlobalTokensMetric(): Promise<TokenUsageMetric> {
    return (await this.activeBackend()).getGlobalTokensMetric();
  }

  async getSshCandidates(): Promise<readonly SshCandidateHost[]> {
    return (await this.activeBackend()).getSshCandidates();
  }

  async scanLocalPots(hostId?: string): Promise<{ readonly host: Host; readonly scannedBots: number }> {
    return (await this.activeBackend()).scanLocalPots(hostId);
  }

  async testSshConnection(input: SshConnectionInput): Promise<SshTestResult> {
    return (await this.activeBackend()).testSshConnection(input);
  }

  async addSshHost(input: SshConnectionInput): Promise<{
    readonly host: Host;
    readonly addedBots: readonly Bot[];
    readonly addedEdges: readonly TopologyEdge[];
  }> {
    return (await this.activeBackend()).addSshHost(input);
  }

  async removeSshHost(hostId: string): Promise<void> {
    return (await this.activeBackend()).removeSshHost(hostId);
  }

  async restartBot(botId: string): Promise<Bot> {
    return (await this.activeBackend()).restartBot(botId);
  }

  async restartHostGateway(hostId: string): Promise<{
    readonly host: Host;
    readonly updatedBots: readonly Bot[];
  }> {
    return (await this.activeBackend()).restartHostGateway(hostId);
  }

  onClusterUpdated(listener: (event: ClusterUpdatedEvent) => void): () => void {
    const unsubs: (() => void)[] = [];
    const api = this.getNativeApi();
    if (api?.onClusterUpdated) {
      unsubs.push(
        api.onClusterUpdated((event) => {
          if (this.cachedMode === 'real' || event.reason === 'config') {
            listener(event);
          }
        }),
      );
    }
    unsubs.push(
      this.mock.onClusterUpdated((event) => {
        if (this.cachedMode === 'demo' || !api) {
          listener(event);
        }
      }),
    );
    return () => {
      for (const unsub of unsubs) {
        unsub();
      }
    };
  }
}

export const potsAdapter: PotsHostAdapter = new CompositePotsHostAdapter();

import { createHash } from 'node:crypto';
import type {
  Bot,
  BotChannelBinding,
  Channel,
  ChannelEndpointKind,
  ChannelMessage,
  ChannelOverviewBundle,
  ChannelPlaceItem,
  ChannelPlatform,
  EdgeRecencyTier,
  Host,
  InterBotMessage,
  TopologyEdge,
} from '../../shared/types/pots.js';
import type {
  RawChannelEventFact,
  RawPlaceTrafficFact,
  RawWakeSourceFact,
} from './sqliteReader.js';

const MS_PER_HOUR = 3_600_000;
const MS_PER_DAY = 86_400_000;
const SEVEN_DAYS_MS = 7 * MS_PER_DAY;
const DISPATCH_TAG_PATTERN = /\[(DISPATCH|DONE|PASS|FAIL|BLOCKED)\]/;

export function resolveEdgeRecencyTier(
  lastMessageAt: number | null,
  nowMs: number,
): EdgeRecencyTier {
  if (lastMessageAt === null || !Number.isFinite(lastMessageAt) || lastMessageAt <= 0) {
    return 'idle';
  }
  const ageMs = nowMs - lastMessageAt;
  if (ageMs <= MS_PER_HOUR) {
    return 'active';
  }
  if (ageMs <= MS_PER_DAY) {
    return 'recent';
  }
  return 'dormant';
}

export interface TopologyBuildInput {
  readonly hosts: readonly Host[];
  readonly bots: readonly Bot[];
  readonly placeFactsByBotId: ReadonlyMap<string, readonly RawPlaceTrafficFact[]>;
  readonly collaborationEventsByBotId: ReadonlyMap<string, readonly RawChannelEventFact[]>;
  readonly wakeSourcesByBotId: ReadonlyMap<string, readonly RawWakeSourceFact[]>;
  readonly now: number;
}

export interface TopologyBuildResult {
  readonly bots: readonly Bot[];
  readonly channels: readonly Channel[];
  readonly edges: readonly TopologyEdge[];
  readonly interBotMessages: readonly InterBotMessage[];
}

function stableChannelId(platform: ChannelPlatform, placeAddress: string): string {
  const hash = createHash('sha256').update(`${platform}::${placeAddress}`).digest('hex').slice(0, 10);
  const slug = placeAddress
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 20)
    .toLowerCase();
  return slug.length > 0 ? `ch-${platform}-${slug}-${hash.slice(0, 6)}` : `ch-${platform}-${hash}`;
}

function inferEndpointKind(
  platform: ChannelPlatform,
  placeKind: 'channel' | 'group' | 'dm' | undefined,
  placeAddress: string,
): ChannelEndpointKind {
  if (platform === 'email') {
    return 'mailbox';
  }
  if (placeKind) {
    return placeKind;
  }
  if (placeAddress.includes(':@')) {
    return 'dm';
  }
  return 'channel';
}

function inferWorkspaceLabel(platform: ChannelPlatform, channelId: string): string {
  const platformLabels: Record<ChannelPlatform, string> = {
    discord: 'Discord',
    slack: 'Slack',
    telegram: 'Telegram',
    feishu: 'Feishu',
    wechat: 'WeChat',
    email: 'Email',
    teams: 'Teams',
    whatsapp: 'WhatsApp',
    terminal: 'Terminal',
  };
  const base = platformLabels[platform];
  return channelId.toLowerCase() === platform ? base : `${base} · ${channelId}`;
}

function extractDispatchTag(text: string): InterBotMessage['dispatchTag'] | undefined {
  const match = DISPATCH_TAG_PATTERN.exec(text);
  if (!match) {
    return undefined;
  }
  const tag = match[1];
  if (
    tag === 'DISPATCH' ||
    tag === 'DONE' ||
    tag === 'PASS' ||
    tag === 'FAIL' ||
    tag === 'BLOCKED'
  ) {
    return tag;
  }
  return undefined;
}

function isExternalChannel(binding: BotChannelBinding): boolean {
  return binding.type !== 'terminal' && binding.id.toLowerCase() !== 'test';
}

export function buildClusterTopology(input: TopologyBuildInput): TopologyBuildResult {
  const channelAccumulators = new Map<
    string,
    {
      id: string;
      platform: ChannelPlatform;
      displayName: string;
      workspaceOrServerName: string;
      endpointKind: ChannelEndpointKind;
      placeAddress: string;
      connectedBotIds: Set<string>;
      healthyVotes: boolean[];
      messagesPerHour: number;
      wakesPerHour: number;
      statusNotes: Set<string>;
    }
  >();

  const channelEdgeStats = new Map<
    string,
    {
      channelId: string;
      botId: string;
      platform: ChannelPlatform;
      placeName: string;
      messages24h: number;
      totalMessageCount: number;
      wakes24h: number;
      lastMessageAt: number | null;
      hasError: boolean;
    }
  >();

  const endpointIdsByBotChannel = new Map<string, Set<string>>();

  const registerEndpoint = (params: {
    readonly bot: Bot;
    readonly binding: BotChannelBinding;
    readonly placeAddress: string;
    readonly displayName: string;
    readonly endpointKind: ChannelEndpointKind;
    readonly messages1h: number;
    readonly wakes1h: number;
    readonly messages24h: number;
    readonly totalMessages: number;
    readonly wakes24h: number;
    readonly lastMessageAt: number | null;
  }): void => {
    const dedupeKey = `${params.binding.type}::${params.placeAddress}`;
    let acc = channelAccumulators.get(dedupeKey);
    if (!acc) {
      acc = {
        id: stableChannelId(params.binding.type, params.placeAddress),
        platform: params.binding.type,
        displayName: params.displayName,
        workspaceOrServerName: inferWorkspaceLabel(params.binding.type, params.binding.id),
        endpointKind: params.endpointKind,
        placeAddress: params.placeAddress,
        connectedBotIds: new Set<string>(),
        healthyVotes: [],
        messagesPerHour: 0,
        wakesPerHour: 0,
        statusNotes: new Set<string>(),
      };
      channelAccumulators.set(dedupeKey, acc);
    } else if (
      acc.displayName === acc.placeAddress &&
      params.displayName !== params.placeAddress
    ) {
      acc.displayName = params.displayName;
    }

    acc.connectedBotIds.add(params.bot.id);
    acc.healthyVotes.push(params.binding.connected && !params.bot.hasDefinitionError);
    acc.messagesPerHour = Math.max(acc.messagesPerHour, params.messages1h);
    acc.wakesPerHour = Math.max(acc.wakesPerHour, params.wakes1h);
    if (params.binding.statusNote) {
      acc.statusNotes.add(params.binding.statusNote);
    }

    const bcKey = `${params.bot.id}::${params.binding.id}`;
    let epSet = endpointIdsByBotChannel.get(bcKey);
    if (!epSet) {
      epSet = new Set<string>();
      endpointIdsByBotChannel.set(bcKey, epSet);
    }
    epSet.add(acc.id);

    const edgeKey = `${acc.id}=>${params.bot.id}`;
    const existingEdge = channelEdgeStats.get(edgeKey);
    const hasError = params.bot.hasDefinitionError || params.bot.status === 'error';
    if (existingEdge) {
      existingEdge.messages24h = Math.max(existingEdge.messages24h, params.messages24h);
      existingEdge.totalMessageCount = Math.max(existingEdge.totalMessageCount, params.totalMessages);
      existingEdge.wakes24h = Math.max(existingEdge.wakes24h, params.wakes24h);
      if (params.lastMessageAt !== null) {
        existingEdge.lastMessageAt =
          existingEdge.lastMessageAt === null
            ? params.lastMessageAt
            : Math.max(existingEdge.lastMessageAt, params.lastMessageAt);
      }
      existingEdge.hasError = existingEdge.hasError || hasError;
    } else {
      channelEdgeStats.set(edgeKey, {
        channelId: acc.id,
        botId: params.bot.id,
        platform: params.binding.type,
        placeName: acc.displayName,
        messages24h: params.messages24h,
        totalMessageCount: params.totalMessages,
        wakes24h: params.wakes24h,
        lastMessageAt: params.lastMessageAt,
        hasError,
      });
    }
  };

  for (const bot of input.bots) {
    const placeFacts = input.placeFactsByBotId.get(bot.id) ?? [];
    for (const binding of bot.channels) {
      if (!isExternalChannel(binding)) {
        continue;
      }
      const wakeFromSet = new Set(binding.wakeFrom ?? []);
      const matchingPlaces = placeFacts.filter((fact) => {
        if (fact.channelId !== binding.id) {
          return false;
        }
        return (
          wakeFromSet.has(fact.placeAddress) ||
          fact.totalMessages > 0 ||
          input.now - fact.updatedAt <= SEVEN_DAYS_MS
        );
      });

      const seenAddresses = new Set<string>();
      for (const fact of matchingPlaces) {
        seenAddresses.add(fact.placeAddress);
        registerEndpoint({
          bot,
          binding,
          placeAddress: fact.placeAddress,
          displayName: fact.placeName,
          endpointKind: inferEndpointKind(binding.type, fact.placeKind, fact.placeAddress),
          messages1h: fact.messages1h,
          wakes1h: fact.wakes1h,
          messages24h: fact.messages24h,
          totalMessages: fact.totalMessages,
          wakes24h: fact.wakes24h,
          lastMessageAt: fact.lastMessageAt,
        });
      }

      for (const addr of binding.wakeFrom ?? []) {
        if (seenAddresses.has(addr)) {
          continue;
        }
        seenAddresses.add(addr);
        registerEndpoint({
          bot,
          binding,
          placeAddress: addr,
          displayName: addr,
          endpointKind: inferEndpointKind(binding.type, undefined, addr),
          messages1h: 0,
          wakes1h: 0,
          messages24h: 0,
          totalMessages: 0,
          wakes24h: 0,
          lastMessageAt: null,
        });
      }

      if (seenAddresses.size === 0) {
        const channelFacts = placeFacts.filter((fact) => fact.channelId === binding.id);
        let fallbackTotal = 0;
        let fallback24h = 0;
        let fallback1h = 0;
        let fallbackWakes24h = 0;
        let fallbackWakes1h = 0;
        let fallbackLastMessageAt: number | null = null;
        for (const fact of channelFacts) {
          fallbackTotal += fact.totalMessages;
          fallback24h += fact.messages24h;
          fallback1h += fact.messages1h;
          fallbackWakes24h += fact.wakes24h;
          fallbackWakes1h += fact.wakes1h;
          if (fact.lastMessageAt !== null) {
            fallbackLastMessageAt =
              fallbackLastMessageAt === null
                ? fact.lastMessageAt
                : Math.max(fallbackLastMessageAt, fact.lastMessageAt);
          }
        }
        const fallbackAddress = `${binding.id}:account`;
        registerEndpoint({
          bot,
          binding,
          placeAddress: fallbackAddress,
          displayName: binding.selfAddress ?? binding.id,
          endpointKind: binding.type === 'email' ? 'mailbox' : 'channel',
          messages1h: fallback1h,
          wakes1h: fallbackWakes1h,
          messages24h: fallback24h,
          totalMessages: fallbackTotal,
          wakes24h: fallbackWakes24h,
          lastMessageAt: fallbackLastMessageAt,
        });
      }
    }
  }

  const updatedBots: Bot[] = input.bots.map((bot) => ({
    ...bot,
    channels: bot.channels.map((binding) => {
      const epIds = endpointIdsByBotChannel.get(`${bot.id}::${binding.id}`);
      if (!epIds || epIds.size === 0) {
        return binding;
      }
      return {
        ...binding,
        endpointIds: [...epIds],
      };
    }),
  }));

  const channels: Channel[] = [...channelAccumulators.values()]
    .map((acc) => ({
      id: acc.id,
      platform: acc.platform,
      displayName: acc.displayName,
      workspaceOrServerName: acc.workspaceOrServerName,
      endpointKind: acc.endpointKind,
      placeAddress: acc.placeAddress,
      connectedBotIds: [...acc.connectedBotIds],
      healthy: acc.healthyVotes.some(Boolean),
      messagesPerHour: acc.messagesPerHour,
      wakesPerHour: acc.wakesPerHour,
      ...(acc.statusNotes.size > 0 ? { statusDetail: [...acc.statusNotes].join('; ') } : {}),
    }))
    .sort((a, b) => a.platform.localeCompare(b.platform) || a.displayName.localeCompare(b.displayName));

  const edges: TopologyEdge[] = [];
  for (const stat of channelEdgeStats.values()) {
    const recencyTier = resolveEdgeRecencyTier(stat.lastMessageAt, input.now);
    const lastActiveAt = stat.lastMessageAt ?? 0;
    edges.push({
      id: `edge-ch-${stat.channelId}-${stat.botId}`,
      kind: 'channel-to-bot',
      sourceId: stat.channelId,
      targetId: stat.botId,
      channelPlatform: stat.platform,
      placeName: stat.placeName,
      interactionMode: 'external-message',
      lastMessageAt: stat.lastMessageAt,
      recencyTier,
      messageCount24h: stat.messages24h,
      totalMessageCount: stat.totalMessageCount,
      messages24h: stat.messages24h,
      wakes24h: stat.wakes24h,
      lastActiveAt,
      activeNow: stat.lastMessageAt !== null && input.now - stat.lastMessageAt <= 10 * 60_000,
      ...(stat.hasError ? { hasError: true } : {}),
    });
  }

  const interBotMessages = buildInterBotCollaboration({
    bots: updatedBots,
    collaborationEventsByBotId: input.collaborationEventsByBotId,
    wakeSourcesByBotId: input.wakeSourcesByBotId,
    now: input.now,
    outEdges: edges,
  });

  return {
    bots: updatedBots,
    channels,
    edges,
    interBotMessages,
  };
}

function buildInterBotCollaboration(params: {
  readonly bots: readonly Bot[];
  readonly collaborationEventsByBotId: ReadonlyMap<string, readonly RawChannelEventFact[]>;
  readonly wakeSourcesByBotId: ReadonlyMap<string, readonly RawWakeSourceFact[]>;
  readonly now: number;
  readonly outEdges: TopologyEdge[];
}): InterBotMessage[] {
  const botIdBySelfAddress = new Map<string, string>();
  const botIdByNameLower = new Map<string, string>();
  const selfAddressesByBotId = new Map<string, Set<string>>();

  for (const bot of params.bots) {
    botIdByNameLower.set(bot.id.toLowerCase(), bot.id);
    botIdByNameLower.set(bot.name.toLowerCase(), bot.id);
    if (bot.folderId) {
      botIdByNameLower.set(bot.folderId.toLowerCase(), bot.id);
    }
    const addrSet = new Set<string>();
    for (const binding of bot.channels) {
      if (binding.selfAddress) {
        botIdBySelfAddress.set(binding.selfAddress, bot.id);
        addrSet.add(binding.selfAddress);
      }
    }
    selfAddressesByBotId.set(bot.id, addrSet);
  }

  const interBotMessages: InterBotMessage[] = [];
  const seenMsgKeys = new Set<string>();
  const botEdgeStats = new Map<
    string,
    {
      fromBotId: string;
      toBotId: string;
      channelPlatform?: ChannelPlatform;
      placeName?: string;
      interactionMode: 'shared-channel-mention' | 'pots-wake';
      messages24h: number;
      totalMessageCount: number;
      wakes24h: number;
      lastMessageAt: number | null;
    }
  >();

  const since24h = params.now - MS_PER_DAY;

  for (const toBot of params.bots) {
    const channelPlatformById = new Map(toBot.channels.map((ch) => [ch.id, ch.type]));
    const toSelfAddrs = selfAddressesByBotId.get(toBot.id) ?? new Set<string>();
    const events = params.collaborationEventsByBotId.get(toBot.id) ?? [];

    for (const evt of events) {
      const fromBotId =
        botIdBySelfAddress.get(evt.senderAddress) ??
        (evt.senderIsBot ? botIdByNameLower.get(evt.senderName.toLowerCase()) : undefined);
      if (!fromBotId || fromBotId === toBot.id) {
        continue;
      }

      const dispatchTag = extractDispatchTag(evt.text);
      const lowerText = evt.text.toLowerCase();
      const mentionsByText =
        lowerText.includes(`@${toBot.id.toLowerCase()}`) ||
        lowerText.includes(`@${toBot.name.toLowerCase()}`) ||
        [...toSelfAddrs].some((addr) => evt.text.includes(`<${addr}>`));

      if (!evt.mentionsMe && !mentionsByText && !dispatchTag) {
        continue;
      }

      const dedupeKey = `ch|${fromBotId}|${toBot.id}|${evt.placeAddress}|${evt.timestamp}`;
      if (seenMsgKeys.has(dedupeKey)) {
        continue;
      }
      seenMsgKeys.add(dedupeKey);

      const platform = channelPlatformById.get(evt.channelId) ?? 'discord';
      interBotMessages.push({
        id: evt.id,
        workflowId: evt.placeAddress,
        workflowTitle: evt.placeName,
        timestamp: evt.timestamp,
        fromBotId,
        toBotId: toBot.id,
        viaChannel: platform,
        placeAddress: evt.placeAddress,
        placeDisplayName: evt.placeName,
        ...(dispatchTag ? { dispatchTag } : {}),
        wakeDecision: evt.wakeDecision,
        contentPreview: evt.text.slice(0, 200),
        ...(evt.traceId ? { traceId: evt.traceId, traceOwnerBotId: toBot.id } : { traceOwnerBotId: toBot.id }),
      });

      const edgeKey = `${fromBotId}->${toBot.id}::shared-channel-mention`;
      const isWithin24h = evt.timestamp >= since24h;
      const isWake =
        evt.wakeDecision === 'mention' ||
        evt.wakeDecision === 'dm' ||
        evt.wakeDecision === 'relevant' ||
        evt.wakeDecision === 'heard' ||
        evt.wakeDecision === 'interaction' ||
        evt.wakeDecision === 'steer';
      const prev = botEdgeStats.get(edgeKey);
      if (prev) {
        prev.totalMessageCount += 1;
        if (isWithin24h) {
          prev.messages24h += 1;
          if (isWake) prev.wakes24h += 1;
        }
        prev.lastMessageAt =
          prev.lastMessageAt === null ? evt.timestamp : Math.max(prev.lastMessageAt, evt.timestamp);
      } else {
        botEdgeStats.set(edgeKey, {
          fromBotId,
          toBotId: toBot.id,
          channelPlatform: platform,
          placeName: evt.placeName,
          interactionMode: 'shared-channel-mention',
          messages24h: isWithin24h ? 1 : 0,
          totalMessageCount: 1,
          wakes24h: isWithin24h && isWake ? 1 : 0,
          lastMessageAt: evt.timestamp,
        });
      }
    }

    const wakeSources = params.wakeSourcesByBotId.get(toBot.id) ?? [];
    for (const wake of wakeSources) {
      const fromBotId = botIdByNameLower.get(wake.source.toLowerCase());
      if (!fromBotId || fromBotId === toBot.id) {
        continue;
      }
      const dedupeKey = `wake|${fromBotId}|${toBot.id}|${wake.id}`;
      if (seenMsgKeys.has(dedupeKey)) {
        continue;
      }
      seenMsgKeys.add(dedupeKey);

      interBotMessages.push({
        id: `wake-${toBot.id}-${wake.id}`,
        workflowId: `pots-wake:${fromBotId}:${toBot.id}`,
        workflowTitle: `pots wake (${fromBotId} -> ${toBot.id})`,
        timestamp: wake.timestamp,
        fromBotId,
        toBotId: toBot.id,
        viaChannel: 'pots-cli',
        placeAddress: 'pots:wake',
        placeDisplayName: 'pots wake',
        dispatchTag: 'WAKE',
        wakeDecision: 'relevant',
        contentPreview: wake.note.slice(0, 200),
        traceOwnerBotId: toBot.id,
      });

      const edgeKey = `${fromBotId}->${toBot.id}::pots-wake`;
      const isWithin24h = wake.timestamp >= since24h;
      const prev = botEdgeStats.get(edgeKey);
      if (prev) {
        prev.totalMessageCount += 1;
        if (isWithin24h) {
          prev.messages24h += 1;
          prev.wakes24h += 1;
        }
        prev.lastMessageAt =
          prev.lastMessageAt === null
            ? wake.timestamp
            : Math.max(prev.lastMessageAt, wake.timestamp);
      } else {
        botEdgeStats.set(edgeKey, {
          fromBotId,
          toBotId: toBot.id,
          interactionMode: 'pots-wake',
          messages24h: isWithin24h ? 1 : 0,
          totalMessageCount: 1,
          wakes24h: isWithin24h ? 1 : 0,
          lastMessageAt: wake.timestamp,
        });
      }
    }
  }

  for (const stat of botEdgeStats.values()) {
    const recencyTier = resolveEdgeRecencyTier(stat.lastMessageAt, params.now);
    const lastActiveAt = stat.lastMessageAt ?? 0;
    params.outEdges.push({
      id: `edge-bot-${stat.fromBotId}-${stat.toBotId}-${stat.interactionMode}`,
      kind: 'bot-to-bot',
      sourceId: stat.fromBotId,
      targetId: stat.toBotId,
      ...(stat.channelPlatform ? { channelPlatform: stat.channelPlatform } : {}),
      ...(stat.placeName ? { placeName: stat.placeName } : {}),
      interactionMode: stat.interactionMode,
      lastMessageAt: stat.lastMessageAt,
      recencyTier,
      messageCount24h: stat.messages24h,
      totalMessageCount: stat.totalMessageCount,
      messages24h: stat.messages24h,
      wakes24h: stat.wakes24h,
      lastActiveAt,
      activeNow: stat.lastMessageAt !== null && params.now - stat.lastMessageAt <= 10 * 60_000,
    });
  }

  interBotMessages.sort((a, b) => b.timestamp - a.timestamp);
  return interBotMessages;
}

export function buildChannelOverviewBundle(params: {
  readonly channel: Channel;
  readonly allChannels: readonly Channel[];
  readonly hosts: readonly Host[];
  readonly bots: readonly Bot[];
  readonly placesByBotId: ReadonlyMap<string, readonly ChannelPlaceItem[]>;
  readonly messagesByBotId: ReadonlyMap<string, readonly ChannelMessage[]>;
}): ChannelOverviewBundle {
  const hostById = new Map(params.hosts.map((host) => [host.id, host]));
  const botById = new Map(params.bots.map((bot) => [bot.id, bot]));

  const siblingEndpoints = params.allChannels.filter(
    (item) => item.platform === params.channel.platform,
  );

  const bindings: {
    readonly bot: Bot;
    readonly hostAlias: string;
    readonly binding: BotChannelBinding;
  }[] = [];

  const placeMap = new Map<string, ChannelPlaceItem>();
  const recentMessages: ChannelMessage[] = [];
  const seenMessageKeys = new Set<string>();

  for (const botId of params.channel.connectedBotIds) {
    const bot = botById.get(botId);
    if (!bot) continue;
    const hostAlias = hostById.get(bot.hostId)?.alias ?? bot.hostId;
    const matchingBinding =
      bot.channels.find((binding) => binding.endpointIds?.includes(params.channel.id)) ??
      bot.channels.find((binding) => binding.type === params.channel.platform);
    if (matchingBinding) {
      bindings.push({ bot, hostAlias, binding: matchingBinding });
    }

    for (const place of params.placesByBotId.get(botId) ?? []) {
      if (place.address === params.channel.placeAddress || place.platform === params.channel.platform) {
        if (!placeMap.has(place.address) || place.address === params.channel.placeAddress) {
          placeMap.set(place.address, place);
        }
      }
    }

    for (const msg of params.messagesByBotId.get(botId) ?? []) {
      if (msg.placeAddress !== params.channel.placeAddress) {
        continue;
      }
      const dedupeKey = msg.messageAddress ?? `${msg.botId}|${msg.id}`;
      if (seenMessageKeys.has(dedupeKey)) {
        continue;
      }
      seenMessageKeys.add(dedupeKey);
      recentMessages.push(msg);
    }
  }

  recentMessages.sort((a, b) => b.timestamp - a.timestamp);

  return {
    channel: params.channel,
    siblingEndpoints,
    bindings,
    places: [...placeMap.values()].sort((a, b) => b.updatedAt - a.updatedAt),
    recentMessages: recentMessages.slice(0, 120),
  };
}

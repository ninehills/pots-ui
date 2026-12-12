import type {
  Bot,
  Channel,
  ChannelPlatform,
  ChannelPlatformGroup,
  Host,
  TopologyEdge,
} from '../types/pots';
import { getPlatformMeta } from './format';

export const CHANNEL_GROUP_X = 24;
export const CHANNEL_GROUP_WIDTH = 236;
export const CHANNEL_GROUP_START_Y = 24;
export const CHANNEL_GROUP_HEADER_HEIGHT = 26;
export const CHANNEL_GROUP_PAD_X = 8;
export const CHANNEL_GROUP_PAD_TOP = 6;
export const CHANNEL_GROUP_PAD_BOTTOM = 8;
export const CHANNEL_CARD_WIDTH = 220;
export const CHANNEL_CARD_HEIGHT = 40;
export const CHANNEL_ITEM_GAP_Y = 6;
export const CHANNEL_GROUP_GAP_Y = 12;

export const HOST_START_X = 388;
export const HOST_START_Y = 24;
export const HOST_COLS = 3;
export const HOST_HEADER_HEIGHT = 48;
export const HOST_PADDING_X = 18;
export const HOST_PADDING_Y = 20;
export const BOT_CARD_WIDTH = 244;
export const BOT_CARD_HEIGHT = 104;
export const BOT_GAP_X = 48;
export const BOT_GAP_Y = 24;
export const HOST_ROW_GAP_Y = 24;
export const HOST_COL_GAP_X = 72;
export const HOST_STACK_MAX_Y = 920;

export interface LayoutRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface ChannelRelativePosition {
  readonly groupId: string;
  readonly platform: ChannelPlatform;
  readonly x: number;
  readonly y: number;
  readonly absCenterY: number;
}

export interface BotLayoutPosition {
  readonly x: number;
  readonly y: number;
  readonly absCenterX: number;
  readonly absCenterY: number;
  readonly hostId: string;
  readonly col: number;
  readonly row: number;
  readonly hostColIndex: number;
  readonly hostRowIndex: number;
}

export interface TopologyLayoutResult {
  readonly channelGroups: readonly ChannelPlatformGroup[];
  readonly channelGroupRects: ReadonlyMap<string, LayoutRect>;
  readonly channelRelativePositions: ReadonlyMap<string, ChannelRelativePosition>;
  readonly hostRects: ReadonlyMap<string, LayoutRect>;
  readonly botRelativePositions: ReadonlyMap<string, BotLayoutPosition>;
}

function getGroupSubtitle(platform: ChannelPlatform, endpoints: readonly Channel[]): string {
  const platformLower = platform.toLowerCase();
  const platformLabelLower = getPlatformMeta(platform).label.toLowerCase();
  const uniqueNames = new Set<string>();

  for (const endpoint of endpoints) {
    const normalized = endpoint.workspaceOrServerName.trim();
    if (normalized.length === 0) continue;
    const normalizedLower = normalized.toLowerCase();
    if (normalizedLower === platformLower || normalizedLower === platformLabelLower) continue;
    uniqueNames.add(normalized);
  }

  if (uniqueNames.size === 1) {
    const [onlyName] = uniqueNames;
    if (onlyName !== undefined) {
      return onlyName;
    }
  }

  return `${endpoints.length} 端点`;
}

export function computeTopologyLayout(
  hosts: readonly Host[],
  bots: readonly Bot[],
  channels: readonly Channel[],
  edges: readonly TopologyEdge[],
): TopologyLayoutResult {
  const botsByHost = new Map<string, Bot[]>();
  for (const host of hosts) {
    botsByHost.set(host.id, []);
  }
  for (const bot of bots) {
    const list = botsByHost.get(bot.hostId);
    if (list) {
      list.push(bot);
    }
  }

  const hostRects = new Map<string, LayoutRect>();
  const botRelativePositions = new Map<string, BotLayoutPosition>();
  const hostWidth = HOST_PADDING_X * 2 + BOT_CARD_WIDTH * HOST_COLS + BOT_GAP_X * (HOST_COLS - 1);

  const columnBottomY: number[] = [];
  const columnHostCount: number[] = [];

  for (const host of hosts) {
    const hostBots = botsByHost.get(host.id) ?? [];
    const rows = Math.max(1, Math.ceil(hostBots.length / HOST_COLS));
    const height =
      HOST_HEADER_HEIGHT +
      HOST_PADDING_Y * 2 +
      rows * BOT_CARD_HEIGHT +
      Math.max(0, rows - 1) * BOT_GAP_Y;

    const col0Bottom = columnBottomY[0];
    const col0CandidateBottom =
      col0Bottom === undefined ? HOST_START_Y + height : col0Bottom + HOST_ROW_GAP_Y + height;

    let colIndex: number;
    if (col0Bottom === undefined || col0CandidateBottom <= HOST_STACK_MAX_Y) {
      colIndex = 0;
    } else {
      const col1Bottom = columnBottomY[1];
      const col2Bottom = columnBottomY[2];
      if (col1Bottom === undefined) {
        colIndex = 1;
      } else if (col1Bottom + HOST_ROW_GAP_Y + height <= HOST_STACK_MAX_Y) {
        colIndex = 1;
      } else if (col2Bottom === undefined || col2Bottom < col1Bottom) {
        colIndex = 2;
      } else {
        colIndex = 1;
      }
    }

    const currentBottom = columnBottomY[colIndex];
    const y = currentBottom === undefined ? HOST_START_Y : currentBottom + HOST_ROW_GAP_Y;
    const x = HOST_START_X + colIndex * (hostWidth + HOST_COL_GAP_X);
    const hostRowIndex = columnHostCount[colIndex] ?? 0;

    hostRects.set(host.id, { x, y, width: hostWidth, height });
    columnBottomY[colIndex] = y + height;
    columnHostCount[colIndex] = hostRowIndex + 1;

    hostBots.forEach((bot, botIdx) => {
      const col = botIdx % HOST_COLS;
      const row = Math.floor(botIdx / HOST_COLS);
      const relX = HOST_PADDING_X + col * (BOT_CARD_WIDTH + BOT_GAP_X);
      const relY = HOST_HEADER_HEIGHT + HOST_PADDING_Y + row * (BOT_CARD_HEIGHT + BOT_GAP_Y);
      botRelativePositions.set(bot.id, {
        hostId: host.id,
        x: relX,
        y: relY,
        absCenterX: x + relX + BOT_CARD_WIDTH / 2,
        absCenterY: y + relY + BOT_CARD_HEIGHT / 2,
        col,
        row,
        hostColIndex: colIndex,
        hostRowIndex,
      });
    });
  }

  const edgeTargetsByChannel = new Map<string, Set<string>>();
  for (const edge of edges) {
    if (edge.kind !== 'channel-to-bot') continue;
    const targets = edgeTargetsByChannel.get(edge.sourceId) ?? new Set<string>();
    targets.add(edge.targetId);
    edgeTargetsByChannel.set(edge.sourceId, targets);
  }

  const externalChannels = channels.filter((ch) => ch.platform !== 'terminal');
  const barycenterByChannelId = new Map<string, number>();

  for (const ch of externalChannels) {
    const edgeTargets = edgeTargetsByChannel.get(ch.id);
    const targetIds =
      edgeTargets && edgeTargets.size > 0 ? Array.from(edgeTargets) : [...ch.connectedBotIds];
    const yValues: number[] = [];
    for (const botId of targetIds) {
      const pos = botRelativePositions.get(botId);
      if (pos) {
        yValues.push(pos.absCenterY);
      }
    }
    const barycenter =
      yValues.length > 0 ? yValues.reduce((sum, v) => sum + v, 0) / yValues.length : 9999;
    barycenterByChannelId.set(ch.id, barycenter);
  }

  const channelsByPlatform = new Map<ChannelPlatform, Channel[]>();
  for (const ch of externalChannels) {
    const list = channelsByPlatform.get(ch.platform) ?? [];
    list.push(ch);
    channelsByPlatform.set(ch.platform, list);
  }

  interface RankedPlatformGroup {
    readonly platform: ChannelPlatform;
    readonly endpoints: readonly Channel[];
    readonly avgBarycenter: number;
  }

  const rankedGroups: RankedPlatformGroup[] = [];
  for (const [platform, list] of channelsByPlatform.entries()) {
    const sortedEndpoints = [...list].sort((a, b) => {
      const ba = barycenterByChannelId.get(a.id) ?? 9999;
      const bb = barycenterByChannelId.get(b.id) ?? 9999;
      if (Math.abs(ba - bb) > 0.001) return ba - bb;
      return a.id.localeCompare(b.id);
    });
    const avgBarycenter =
      sortedEndpoints.reduce((sum, ch) => sum + (barycenterByChannelId.get(ch.id) ?? 9999), 0) /
      Math.max(1, sortedEndpoints.length);
    rankedGroups.push({ platform, endpoints: sortedEndpoints, avgBarycenter });
  }

  rankedGroups.sort((a, b) => {
    if (Math.abs(a.avgBarycenter - b.avgBarycenter) > 0.001) {
      return a.avgBarycenter - b.avgBarycenter;
    }
    return a.platform.localeCompare(b.platform);
  });

  const channelGroups: ChannelPlatformGroup[] = [];
  const channelGroupRects = new Map<string, LayoutRect>();
  const channelRelativePositions = new Map<string, ChannelRelativePosition>();

  let cursorY = CHANNEL_GROUP_START_Y;
  for (const group of rankedGroups) {
    const groupId = `chgroup-${group.platform}`;
    const count = group.endpoints.length;
    const groupHeight =
      CHANNEL_GROUP_HEADER_HEIGHT +
      CHANNEL_GROUP_PAD_TOP +
      CHANNEL_GROUP_PAD_BOTTOM +
      count * CHANNEL_CARD_HEIGHT +
      Math.max(0, count - 1) * CHANNEL_ITEM_GAP_Y;

    const uniqueBotIds = new Set<string>();
    let totalMessagesPerHour = 0;
    let healthy = true;

    group.endpoints.forEach((ch, idx) => {
      for (const botId of ch.connectedBotIds) {
        uniqueBotIds.add(botId);
      }
      totalMessagesPerHour += ch.messagesPerHour;
      if (!ch.healthy) {
        healthy = false;
      }
      const relY =
        CHANNEL_GROUP_HEADER_HEIGHT +
        CHANNEL_GROUP_PAD_TOP +
        idx * (CHANNEL_CARD_HEIGHT + CHANNEL_ITEM_GAP_Y);
      channelRelativePositions.set(ch.id, {
        groupId,
        platform: group.platform,
        x: CHANNEL_GROUP_PAD_X,
        y: relY,
        absCenterY: cursorY + relY + CHANNEL_CARD_HEIGHT / 2,
      });
    });

    channelGroupRects.set(groupId, {
      x: CHANNEL_GROUP_X,
      y: cursorY,
      width: CHANNEL_GROUP_WIDTH,
      height: groupHeight,
    });

    channelGroups.push({
      id: groupId,
      platform: group.platform,
      label: getPlatformMeta(group.platform).label,
      subtitle: getGroupSubtitle(group.platform, group.endpoints),
      endpointIds: group.endpoints.map((ch) => ch.id),
      connectedBotCount: uniqueBotIds.size,
      totalMessagesPerHour,
      healthy,
    });

    cursorY += groupHeight + CHANNEL_GROUP_GAP_Y;
  }

  return {
    channelGroups,
    channelGroupRects,
    channelRelativePositions,
    hostRects,
    botRelativePositions,
  };
}

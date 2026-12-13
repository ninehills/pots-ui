import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Background,
  BackgroundVariant,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  useNodesState,
  useReactFlow,
  useStore,
  type Edge,
  type Node,
} from '@xyflow/react';
import { FilterX, Map as MapIcon, Maximize2, Minus, Plus } from 'lucide-react';
import type {
  Bot,
  BotRuntimeStatus,
  Channel,
  ChannelPlatform,
  EdgeRecencyTier,
  Host,
  ThemeMode,
  TopologyEdge,
  TopologyFilters,
  WindowActivityState,
} from '../../types/pots';
import { computeEdgeBadgePlacements } from '../../utils/edgeBadgeLayout';
import {
  BOT_CARD_HEIGHT,
  BOT_CARD_WIDTH,
  BOT_GAP_Y,
  CHANNEL_CARD_HEIGHT,
  CHANNEL_CARD_WIDTH,
  HOST_HEADER_HEIGHT,
  HOST_PADDING_Y,
  computeTopologyLayout,
  type BotLayoutPosition,
} from '../../utils/topologyLayout';
import { BotCardNode, type BotCardFlowNode } from './BotCardNode';
import { ChannelGroupNode, type ChannelGroupFlowNode } from './ChannelGroupNode';
import { ChannelNode, type ChannelFlowNode } from './ChannelNode';
import { HostGroupNode, type HostGroupFlowNode } from './HostGroupNode';
import {
  TopologyEdgeComponent,
  type ChannelCorridorRoute,
  type TopologyFlowEdge,
} from './TopologyEdgeComponent';

type CanvasNode = ChannelGroupFlowNode | ChannelFlowNode | HostGroupFlowNode | BotCardFlowNode;

const NODE_TYPES = {
  channelGroup: ChannelGroupNode,
  channel: ChannelNode,
  hostGroup: HostGroupNode,
  botCard: BotCardNode,
};

const EDGE_TYPES = {
  topologyEdge: TopologyEdgeComponent,
};

interface TopologyCanvasProps {
  readonly hosts: readonly Host[];
  readonly bots: readonly Bot[];
  readonly channels: readonly Channel[];
  readonly edges: readonly TopologyEdge[];
  readonly theme: ThemeMode;
  readonly windowActivity: WindowActivityState;
  readonly readOnly: boolean;
  readonly hasRightPanel: boolean;
  readonly selectedBotId: string | null;
  readonly selectedChannelId: string | null;
  readonly filters: TopologyFilters;
  readonly scanningHostIds: ReadonlySet<string>;
  readonly restartingGatewayHostIds: ReadonlySet<string>;
  readonly fitTrigger: number;
  readonly onChangeFilters: (next: TopologyFilters) => void;
  readonly onSelectBot: (botId: string) => void;
  readonly onSelectChannel: (channelId: string) => void;
  readonly onSelectEdge: (edge: TopologyEdge) => void;
  readonly onClearSelection: () => void;
  readonly onRequestRestartBot: (botId: string) => void;
  readonly onScanHost: (hostId: string) => void;
  readonly onRequestRestartGateway: (hostId: string) => void;
}

const CHANNEL_FILTER_OPTIONS: readonly { readonly value: ChannelPlatform | 'all'; readonly label: string }[] = [
  { value: 'all', label: '全部频道' },
  { value: 'discord', label: 'Discord' },
  { value: 'slack', label: 'Slack' },
  { value: 'feishu', label: 'Feishu' },
  { value: 'telegram', label: 'Telegram' },
  { value: 'wechat', label: 'WeChat' },
  { value: 'email', label: 'Email' },
];

const STATUS_OPTIONS: readonly { readonly value: BotRuntimeStatus | 'all'; readonly label: string }[] = [
  { value: 'all', label: '全部状态' },
  { value: 'working', label: '运行中' },
  { value: 'waiting', label: '等待中' },
  { value: 'idle', label: '休眠' },
  { value: 'error', label: '异常' },
  { value: 'offline', label: '离线' },
];

const RECENCY_Z_BOOST: Readonly<Record<EdgeRecencyTier, number>> = {
  active: 6,
  recent: 4,
  dormant: 2,
  idle: 0,
};

function isChannelFilterValue(value: string): value is ChannelPlatform | 'all' {
  return CHANNEL_FILTER_OPTIONS.some((opt) => opt.value === value);
}

function isStatusFilterValue(value: string): value is BotRuntimeStatus | 'all' {
  return STATUS_OPTIONS.some((opt) => opt.value === value);
}

function getMiniMapBotColor(status: BotRuntimeStatus, theme: ThemeMode): string {
  switch (status) {
    case 'working':
      return '#10B981';
    case 'waiting':
      return '#F59E0B';
    case 'error':
      return '#EF4444';
    case 'offline':
      return theme === 'dark' ? '#475569' : '#94A3B8';
    case 'restarting':
      return '#38BDF8';
    case 'idle':
      return theme === 'dark' ? '#94A3B8' : '#64748B';
    default: {
      const exhaustive: never = status;
      return exhaustive;
    }
  }
}

interface SafeFitPadding {
  readonly top: `${number}px`;
  readonly right: `${number}px`;
  readonly bottom: `${number}px`;
  readonly left: `${number}px`;
}

function getSafeFitPadding(showMiniMap: boolean, isSplitCanvas: boolean): SafeFitPadding {
  return {
    top: isSplitCanvas ? '88px' : '64px',
    right: '24px',
    bottom: showMiniMap ? '168px' : isSplitCanvas ? '78px' : '62px',
    left: '24px',
  };
}

interface EdgePortRoute {
  readonly sourceHandle: string;
  readonly targetHandle: string;
  readonly stepOffset: number;
  readonly stepPosition: number;
}

function resolveInterBotRouting(
  src: BotLayoutPosition | undefined,
  tgt: BotLayoutPosition | undefined,
  laneOffsetPx: number,
): EdgePortRoute {
  if (!src || !tgt) {
    return {
      sourceHandle: 'source-right',
      targetHandle: 'target-left',
      stepOffset: 16 + laneOffsetPx,
      stepPosition: 0.5,
    };
  }

  if (src.hostId === tgt.hostId) {
    const rowDiff = tgt.row - src.row;
    const absRowDiff = Math.abs(rowDiff);

    if (rowDiff === 0) {
      if (Math.abs(tgt.col - src.col) > 1) {
        return src.row === 0
          ? {
              sourceHandle: 'source-top',
              targetHandle: 'target-top',
              stepOffset: 12 + laneOffsetPx,
              stepPosition: 0.5,
            }
          : {
              sourceHandle: 'source-bottom',
              targetHandle: 'target-bottom',
              stepOffset: 12 + laneOffsetPx,
              stepPosition: 0.5,
            };
      }
      return src.col < tgt.col
        ? {
            sourceHandle: 'source-right',
            targetHandle: 'target-left',
            stepOffset: 14 + laneOffsetPx,
            stepPosition: 0.5,
          }
        : {
            sourceHandle: 'source-left',
            targetHandle: 'target-right',
            stepOffset: 14 + laneOffsetPx,
            stepPosition: 0.5,
          };
    }

    if (src.col === tgt.col) {
      if (absRowDiff === 1) {
        return rowDiff > 0
          ? {
              sourceHandle: 'source-bottom',
              targetHandle: 'target-top',
              stepOffset: 10 + laneOffsetPx,
              stepPosition: 0.5,
            }
          : {
              sourceHandle: 'source-top',
              targetHandle: 'target-bottom',
              stepOffset: 10 + laneOffsetPx,
              stepPosition: 0.5,
            };
      }

      const dualTrackOffset = 16 + Math.min(2, absRowDiff - 2) * 12 + laneOffsetPx;
      return src.col === 0
        ? { sourceHandle: 'source-left', targetHandle: 'target-left', stepOffset: dualTrackOffset, stepPosition: 0.5 }
        : { sourceHandle: 'source-right', targetHandle: 'target-right', stepOffset: dualTrackOffset, stepPosition: 0.5 };
    }

    const corridorStepPos = absRowDiff <= 1 ? 0.74 : 0.26;
    return src.col > tgt.col
      ? {
          sourceHandle: 'source-left',
          targetHandle: 'target-right',
          stepOffset: 14 + laneOffsetPx,
          stepPosition: corridorStepPos,
        }
      : {
          sourceHandle: 'source-right',
          targetHandle: 'target-left',
          stepOffset: 14 + laneOffsetPx,
          stepPosition: corridorStepPos,
        };
  }

  if (src.hostColIndex === tgt.hostColIndex && src.hostRowIndex !== tgt.hostRowIndex) {
    return {
      sourceHandle: 'source-right',
      targetHandle: 'target-right',
      stepOffset: 24 + laneOffsetPx,
      stepPosition: 0.5,
    };
  }

  return src.hostColIndex <= tgt.hostColIndex
    ? {
        sourceHandle: 'source-right',
        targetHandle: 'target-left',
        stepOffset: 20 + laneOffsetPx,
        stepPosition: 0.5,
      }
    : {
        sourceHandle: 'source-left',
        targetHandle: 'target-right',
        stepOffset: 20 + laneOffsetPx,
        stepPosition: 0.5,
      };
}

function resolveEdgeMarkerId(edge: TopologyEdge): string {
  if (edge.hasError) {
    return 'pots-arrow-error';
  }
  if (edge.kind === 'bot-to-bot') {
    if (edge.interactionMode === 'pots-wake' || edge.interactionMode === 'pots-chat-relay') {
      return 'pots-arrow-wake';
    }
    return 'pots-arrow-mention';
  }
  if (edge.recencyTier === 'active') {
    return 'pots-arrow-channel-active';
  }
  if (edge.recencyTier === 'recent') {
    return 'pots-arrow-channel-recent';
  }
  return 'pots-arrow-channel-dormant';
}

function TopologyCanvasInner({
  hosts,
  bots,
  channels,
  edges,
  theme,
  windowActivity,
  readOnly,
  hasRightPanel,
  selectedBotId,
  selectedChannelId,
  filters,
  scanningHostIds,
  restartingGatewayHostIds,
  fitTrigger,
  onChangeFilters,
  onSelectBot,
  onSelectChannel,
  onSelectEdge,
  onClearSelection,
  onRequestRestartBot,
  onScanHost,
  onRequestRestartGateway,
}: TopologyCanvasProps) {
  const reactFlow = useReactFlow<CanvasNode, TopologyFlowEdge>();
  const containerWidth = useStore((s) => Math.round(s.width));
  const containerHeight = useStore((s) => Math.round(s.height));
  const [showMiniMap, setShowMiniMap] = useState(false);
  const [zoomPercent, setZoomPercent] = useState(100);
  const [hoveredEdgeId, setHoveredEdgeId] = useState<string | null>(null);
  const [hoveredNode, setHoveredNode] = useState<{
    readonly kind: 'bot' | 'channel';
    readonly id: string;
  } | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const prevShowMiniMapRef = useRef(showMiniMap);
  const prevWindowActivityRef = useRef<WindowActivityState>(windowActivity);

  useEffect(() => {
    const prev = prevWindowActivityRef.current;
    prevWindowActivityRef.current = windowActivity;
    if (windowActivity === 'active' && prev !== 'active') {
      setNowMs(Date.now());
    }
    if (windowActivity === 'hidden') return;
    const intervalMs = windowActivity === 'active' ? 30_000 : 60_000;
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [windowActivity]);

  const layout = useMemo(
    () => computeTopologyLayout(hosts, bots, channels, edges),
    [hosts, bots, channels, edges],
  );

  const hasFilterActive =
    filters.hostId !== 'all' || filters.channelPlatform !== 'all' || filters.status !== 'all';

  const { matchedBotIds, matchedChannelIds, matchedEdgeIds } = useMemo(() => {
    const botSet = new Set<string>();
    const channelSet = new Set<string>();
    const edgeSet = new Set<string>();

    if (selectedBotId) {
      botSet.add(selectedBotId);
      for (const edge of edges) {
        if (edge.sourceId === selectedBotId || edge.targetId === selectedBotId) {
          edgeSet.add(edge.id);
          if (edge.kind === 'channel-to-bot') {
            channelSet.add(edge.sourceId);
          } else {
            botSet.add(edge.sourceId);
            botSet.add(edge.targetId);
          }
        }
      }
      return { matchedBotIds: botSet, matchedChannelIds: channelSet, matchedEdgeIds: edgeSet };
    }

    if (selectedChannelId) {
      channelSet.add(selectedChannelId);
      for (const edge of edges) {
        if (edge.sourceId === selectedChannelId) {
          edgeSet.add(edge.id);
          botSet.add(edge.targetId);
        }
      }
      return { matchedBotIds: botSet, matchedChannelIds: channelSet, matchedEdgeIds: edgeSet };
    }

    if (!hasFilterActive) {
      for (const b of bots) botSet.add(b.id);
      for (const c of channels) channelSet.add(c.id);
      for (const e of edges) edgeSet.add(e.id);
      return { matchedBotIds: botSet, matchedChannelIds: channelSet, matchedEdgeIds: edgeSet };
    }

    for (const bot of bots) {
      const hostOk = filters.hostId === 'all' || bot.hostId === filters.hostId;
      const statusOk = filters.status === 'all' || bot.status === filters.status;
      const channelOk =
        filters.channelPlatform === 'all' ||
        bot.channels.some((c) => c.type === filters.channelPlatform);
      if (hostOk && statusOk && channelOk) {
        botSet.add(bot.id);
      }
    }

    for (const edge of edges) {
      if (edge.kind === 'channel-to-bot') {
        const platOk =
          filters.channelPlatform === 'all' || edge.channelPlatform === filters.channelPlatform;
        if (platOk && botSet.has(edge.targetId)) {
          edgeSet.add(edge.id);
          channelSet.add(edge.sourceId);
        }
      } else if (botSet.has(edge.sourceId) && botSet.has(edge.targetId)) {
        edgeSet.add(edge.id);
      }
    }

    return { matchedBotIds: botSet, matchedChannelIds: channelSet, matchedEdgeIds: edgeSet };
  }, [bots, channels, edges, filters, hasFilterActive, selectedBotId, selectedChannelId]);

  const isFocusMode = Boolean(selectedBotId || selectedChannelId || hasFilterActive);

  const matchedBotIdsRef = useRef(matchedBotIds);
  matchedBotIdsRef.current = matchedBotIds;
  const matchedChannelIdsRef = useRef(matchedChannelIds);
  matchedChannelIdsRef.current = matchedChannelIds;

  const { previewEdgeIds, previewBotIds, previewChannelIds } = useMemo(() => {
    const edgeSet = new Set<string>();
    const botSet = new Set<string>();
    const channelSet = new Set<string>();

    if (!hoveredNode || isFocusMode) {
      return { previewEdgeIds: edgeSet, previewBotIds: botSet, previewChannelIds: channelSet };
    }

    if (hoveredNode.kind === 'channel') {
      channelSet.add(hoveredNode.id);
      for (const edge of edges) {
        if (edge.kind === 'channel-to-bot' && edge.sourceId === hoveredNode.id) {
          edgeSet.add(edge.id);
          botSet.add(edge.targetId);
        }
      }
    } else {
      botSet.add(hoveredNode.id);
      for (const edge of edges) {
        if (edge.sourceId === hoveredNode.id || edge.targetId === hoveredNode.id) {
          edgeSet.add(edge.id);
          if (edge.kind === 'channel-to-bot') {
            channelSet.add(edge.sourceId);
          } else {
            botSet.add(edge.sourceId);
            botSet.add(edge.targetId);
          }
        }
      }
    }

    return { previewEdgeIds: edgeSet, previewBotIds: botSet, previewChannelIds: channelSet };
  }, [edges, hoveredNode, isFocusMode]);

  const focusLinkSummary = useMemo(() => {
    if (!selectedBotId && !selectedChannelId) return null;
    let channelEdges = 0;
    let channelMessages = 0;
    let channelWakes = 0;
    let interBotEdges = 0;
    let interBotMessages = 0;

    for (const edge of edges) {
      if (!matchedEdgeIds.has(edge.id)) continue;
      if (edge.kind === 'channel-to-bot') {
        channelEdges += 1;
        channelMessages += edge.messageCount24h;
        channelWakes += edge.wakes24h;
      } else {
        interBotEdges += 1;
        interBotMessages += edge.messageCount24h;
      }
    }

    return {
      channelEdges,
      channelMessages,
      channelWakes,
      interBotEdges,
      interBotMessages,
    };
  }, [edges, matchedEdgeIds, selectedBotId, selectedChannelId]);

  const derivedNodes = useMemo<CanvasNode[]>(() => {
    const result: CanvasNode[] = [];

    for (const group of layout.channelGroups) {
      const rect = layout.channelGroupRects.get(group.id);
      if (!rect) continue;
      const anyMatched = group.endpointIds.some((id) => matchedChannelIds.has(id));
      result.push({
        id: group.id,
        type: 'channelGroup',
        position: { x: rect.x, y: rect.y },
        width: rect.width,
        height: rect.height,
        initialWidth: rect.width,
        initialHeight: rect.height,
        style: { width: rect.width, height: rect.height },
        draggable: false,
        selectable: false,
        zIndex: -10,
        data: {
          group,
          dimmed: isFocusMode && !anyMatched,
        },
      });
    }

    for (const ch of channels) {
      const rel = layout.channelRelativePositions.get(ch.id);
      if (!rel) continue;
      result.push({
        id: ch.id,
        type: 'channel',
        parentId: rel.groupId,
        extent: 'parent',
        position: { x: rel.x, y: rel.y },
        width: CHANNEL_CARD_WIDTH,
        height: CHANNEL_CARD_HEIGHT,
        initialWidth: CHANNEL_CARD_WIDTH,
        initialHeight: CHANNEL_CARD_HEIGHT,
        draggable: false,
        selectable: true,
        zIndex: 10,
        data: {
          channel: ch,
          selected: selectedChannelId === ch.id,
          previewHighlighted: previewChannelIds.has(ch.id),
          dimmed: isFocusMode && !matchedChannelIds.has(ch.id),
        },
      });
    }

    for (const host of hosts) {
      const rect = layout.hostRects.get(host.id);
      if (!rect) continue;
      const hostBots = bots.filter((b) => b.hostId === host.id);
      const isSelectedErrorOrEmptyHost =
        !selectedBotId &&
        !selectedChannelId &&
        filters.hostId === host.id &&
        (host.collectionStatus === 'error' ||
          (hostBots.length === 0 &&
            filters.status === 'all' &&
            filters.channelPlatform === 'all'));
      const anyMatched =
        isSelectedErrorOrEmptyHost || hostBots.some((b) => matchedBotIds.has(b.id));
      result.push({
        id: `host-${host.id}`,
        type: 'hostGroup',
        position: { x: rect.x, y: rect.y },
        width: rect.width,
        height: rect.height,
        initialWidth: rect.width,
        initialHeight: rect.height,
        style: { width: rect.width, height: rect.height },
        draggable: false,
        selectable: false,
        zIndex: -10,
        data: {
          host,
          botCount: hostBots.length,
          dimmed: isFocusMode && !anyMatched,
          readOnly,
          scanning: scanningHostIds.has(host.id),
          restartingGateway: restartingGatewayHostIds.has(host.id),
          onScanHost,
          onRestartGateway: onRequestRestartGateway,
        },
      });
    }

    for (const bot of bots) {
      const rel = layout.botRelativePositions.get(bot.id);
      if (!rel) continue;
      result.push({
        id: bot.id,
        type: 'botCard',
        parentId: `host-${rel.hostId}`,
        extent: 'parent',
        position: { x: rel.x, y: rel.y },
        width: BOT_CARD_WIDTH,
        height: BOT_CARD_HEIGHT,
        initialWidth: BOT_CARD_WIDTH,
        initialHeight: BOT_CARD_HEIGHT,
        draggable: false,
        selectable: true,
        zIndex: 10,
        data: {
          bot,
          selected: selectedBotId === bot.id,
          previewHighlighted: previewBotIds.has(bot.id),
          dimmed: isFocusMode && !matchedBotIds.has(bot.id),
          readOnly,
          onRequestRestartBot,
        },
      });
    }

    return result;
  }, [
    bots,
    channels,
    filters.channelPlatform,
    filters.hostId,
    filters.status,
    hosts,
    isFocusMode,
    layout,
    matchedBotIds,
    matchedChannelIds,
    onRequestRestartBot,
    onRequestRestartGateway,
    onScanHost,
    previewBotIds,
    previewChannelIds,
    readOnly,
    restartingGatewayHostIds,
    scanningHostIds,
    selectedBotId,
    selectedChannelId,
  ]);

  const [flowNodes, setFlowNodes, onNodesChange] = useNodesState<CanvasNode>(derivedNodes);

  useEffect(() => {
    setFlowNodes((prev) => {
      const prevMeasured = new Map(prev.map((node) => [node.id, node.measured]));
      return derivedNodes.map((node) => {
        const measured = prevMeasured.get(node.id);
        return measured ? { ...node, measured } : node;
      });
    });
  }, [derivedNodes, setFlowNodes]);

  const nodeDisplayLabelById = useMemo(() => {
    const map = new Map<string, string>();
    for (const ch of channels) {
      map.set(ch.id, ch.displayName);
    }
    for (const bot of bots) {
      map.set(bot.id, bot.name);
    }
    return map;
  }, [bots, channels]);

  const flowEdges = useMemo<TopologyFlowEdge[]>(() => {
    const visibleEdges = edges.filter((edge) => {
      if (edge.kind === 'channel-to-bot' && !filters.showChannelEdges) return false;
      if (edge.kind === 'bot-to-bot' && !filters.showInterBotEdges) return false;
      if (
        filters.hideZeroTrafficEdges &&
        (edge.recencyTier === 'idle' || (edge.messageCount24h === 0 && edge.messages24h === 0))
      ) {
        return false;
      }
      return true;
    });

    const isBadgeFocusActive = isFocusMode || Boolean(hoveredNode);
    const activeFocusedEdgeIds = isFocusMode ? matchedEdgeIds : previewEdgeIds;
    const badgePlacements = computeEdgeBadgePlacements({
      edges: visibleEdges,
      layout,
      nowMs,
      isFocusActive: isBadgeFocusActive,
      focusedEdgeIds: activeFocusedEdgeIds,
      hoveredEdgeId,
    });

    const channelRankMap = new Map<string, number>();
    let channelRankCursor = 0;
    for (const group of layout.channelGroups) {
      for (const endpointId of group.endpointIds) {
        channelRankMap.set(endpointId, channelRankCursor);
        channelRankCursor += 1;
      }
    }

    const hostRowCountMap = new Map<string, number>();
    for (const botPos of layout.botRelativePositions.values()) {
      const prevRows = hostRowCountMap.get(botPos.hostId) ?? 0;
      hostRowCountMap.set(botPos.hostId, Math.max(prevRows, botPos.row + 1));
    }

    const allHostRects = Array.from(layout.hostRects.values());
    const minHostX = allHostRects.reduce((min, rect) => Math.min(min, rect.x), Number.POSITIVE_INFINITY);
    const col0Hosts = allHostRects
      .filter((rect) => Math.abs(rect.x - minHostX) < 1)
      .sort((a, b) => a.y - b.y);
    const col0InterHostGapY =
      col0Hosts.length >= 2
        ? Math.round((col0Hosts[0].y + col0Hosts[0].height + col0Hosts[1].y) / 2)
        : 12;

    const parallelInterBotCount = new Map<string, number>();
    const parallelInterBotIndex = new Map<string, number>();
    for (const edge of visibleEdges) {
      if (edge.kind !== 'bot-to-bot') continue;
      const pairKey =
        edge.sourceId <= edge.targetId
          ? `${edge.sourceId}|${edge.targetId}`
          : `${edge.targetId}|${edge.sourceId}`;
      const idx = parallelInterBotCount.get(pairKey) ?? 0;
      parallelInterBotIndex.set(edge.id, idx);
      parallelInterBotCount.set(pairKey, idx + 1);
    }

    return visibleEdges.map((edge) => {
      const isHighlighted = isFocusMode && matchedEdgeIds.has(edge.id);
      const isPreviewHighlighted = !isFocusMode && previewEdgeIds.has(edge.id);
      const isDimmed = isFocusMode && !matchedEdgeIds.has(edge.id);
      const isHovered = hoveredEdgeId === edge.id;
      const isInterBot = edge.kind === 'bot-to-bot';

      let parallelOffset = 0;
      if (isInterBot) {
        const pairKey =
          edge.sourceId <= edge.targetId
            ? `${edge.sourceId}|${edge.targetId}`
            : `${edge.targetId}|${edge.sourceId}`;
        const totalOnPair = parallelInterBotCount.get(pairKey) ?? 1;
        const idxOnPair = parallelInterBotIndex.get(edge.id) ?? 0;
        if (totalOnPair > 1) {
          parallelOffset = (idxOnPair - (totalOnPair - 1) / 2) * 6;
        }
      }

      const route: EdgePortRoute = isInterBot
        ? resolveInterBotRouting(
            layout.botRelativePositions.get(edge.sourceId),
            layout.botRelativePositions.get(edge.targetId),
            parallelOffset,
          )
        : {
            sourceHandle: 'right',
            targetHandle: 'target-left',
            stepOffset: 16,
            stepPosition: 0.5,
          };

      let channelCorridor: ChannelCorridorRoute | undefined;
      if (!isInterBot) {
        const botPos = layout.botRelativePositions.get(edge.targetId);
        const hostRect = botPos ? layout.hostRects.get(botPos.hostId) : undefined;
        if (botPos && hostRect && !(botPos.hostColIndex === 0 && botPos.col === 0)) {
          const chRank = channelRankMap.get(edge.sourceId) ?? 0;
          const trunkX = 284 + (chRank % 12) * 7;
          const laneOffset = ((chRank % 3) - 1) * 3;
          const srcCenterY = layout.channelRelativePositions.get(edge.sourceId)?.absCenterY ?? 0;
          const cardTop = hostRect.y + botPos.y;
          const cardBottom = cardTop + BOT_CARD_HEIGHT;
          const targetLeftX = hostRect.x + botPos.x;
          const totalRows = hostRowCountMap.get(botPos.hostId) ?? 1;

          let baseCorridorY: number;
          if (botPos.hostColIndex === 0 && srcCenterY >= cardBottom && botPos.row === totalRows - 1) {
            baseCorridorY = cardBottom + Math.round(HOST_PADDING_Y / 2);
          } else if (botPos.row === 0) {
            baseCorridorY = hostRect.y + HOST_HEADER_HEIGHT + Math.round(HOST_PADDING_Y / 2);
          } else {
            baseCorridorY = cardTop - Math.round(BOT_GAP_Y / 2);
          }
          const corridorY = baseCorridorY + laneOffset;

          if (botPos.hostColIndex === 0) {
            channelCorridor = {
              trunkX,
              corridorY,
              entryX: targetLeftX - 20 + laneOffset,
            };
          } else {
            const stackGapX = hostRect.x - 36 + laneOffset;
            const crossY = (srcCenterY < col0InterHostGapY ? 12 : col0InterHostGapY) + laneOffset;
            const entryX = botPos.col === 0 ? stackGapX : targetLeftX - 20 + laneOffset;
            channelCorridor = {
              trunkX,
              corridorY,
              entryX,
              crossStack: {
                crossY,
                stackGapX,
              },
            };
          }
        }
      }

      const zIndex = isHovered
        ? 40
        : isPreviewHighlighted
          ? 28
          : isHighlighted
            ? 22
            : (edge.hasError ? 12 : 0) + RECENCY_Z_BOOST[edge.recencyTier] + (isInterBot ? 1 : 0);

      const markerId = resolveEdgeMarkerId(edge);

      return {
        id: edge.id,
        type: 'topologyEdge',
        source: edge.sourceId,
        target: edge.targetId,
        sourceHandle: route.sourceHandle,
        targetHandle: route.targetHandle,
        zIndex,
        markerEnd: markerId,
        data: {
          topologyEdge: edge,
          theme,
          nowMs,
          sourceLabel: nodeDisplayLabelById.get(edge.sourceId) ?? edge.sourceId,
          targetLabel: nodeDisplayLabelById.get(edge.targetId) ?? edge.targetId,
          isFocusMode,
          highlighted: isHighlighted,
          previewHighlighted: isPreviewHighlighted,
          hovered: isHovered,
          dimmed: isDimmed,
          stepOffset: route.stepOffset,
          stepPosition: route.stepPosition,
          channelCorridor,
          badgePlacement: badgePlacements.get(edge.id),
          onHoverEdge: setHoveredEdgeId,
          onSelectEdge,
        },
      };
    });
  }, [
    edges,
    filters,
    hoveredEdgeId,
    hoveredNode,
    isFocusMode,
    layout,
    matchedEdgeIds,
    nodeDisplayLabelById,
    nowMs,
    onSelectEdge,
    previewEdgeIds,
    theme,
  ]);

  const initialFitPadding = useMemo(
    () => getSafeFitPadding(showMiniMap, hasRightPanel),
    [showMiniMap, hasRightPanel],
  );

  const handleFitView = useCallback(() => {
    void reactFlow.fitView({
      padding: getSafeFitPadding(showMiniMap, hasRightPanel),
      duration: 220,
    });
  }, [hasRightPanel, reactFlow, showMiniMap]);

  useEffect(() => {
    const miniMapChanged = prevShowMiniMapRef.current !== showMiniMap;
    prevShowMiniMapRef.current = showMiniMap;
    if (miniMapChanged && (selectedBotId || selectedChannelId)) {
      return;
    }

    const timer = window.setTimeout(() => {
      const safePadding = getSafeFitPadding(showMiniMap, hasRightPanel);
      const currentMatchedBots = matchedBotIdsRef.current;
      const currentMatchedChannels = matchedChannelIdsRef.current;

      if (selectedBotId) {
        const botNodes = Array.from(currentMatchedBots).map((id) => ({ id }));
        if (botNodes.length > 0) {
          void reactFlow.fitView({
            nodes: botNodes,
            padding: {
              top: hasRightPanel ? '92px' : '68px',
              right: '36px',
              bottom: showMiniMap ? '172px' : hasRightPanel ? '104px' : '90px',
              left: '36px',
            },
            maxZoom: 0.95,
            duration: 220,
          });
          return;
        }
      }

      if (selectedChannelId) {
        const focusIds = new Set<string>([...currentMatchedChannels, ...currentMatchedBots]);
        const focusNodes = Array.from(focusIds).map((id) => ({ id }));
        if (focusNodes.length > 0) {
          void reactFlow.fitView({
            nodes: focusNodes,
            padding: {
              top: hasRightPanel ? '92px' : '68px',
              right: '36px',
              bottom: showMiniMap ? '172px' : hasRightPanel ? '104px' : '90px',
              left: '36px',
            },
            maxZoom: 0.95,
            duration: 220,
          });
          return;
        }
      }

      if (hasFilterActive) {
        const filteredIds = new Set<string>([...currentMatchedBots, ...currentMatchedChannels]);
        const filteredNodes = Array.from(filteredIds).map((id) => ({ id }));
        if (filteredNodes.length > 0) {
          void reactFlow.fitView({
            nodes: filteredNodes,
            padding: safePadding,
            maxZoom: 1.05,
            duration: 220,
          });
          return;
        }
        if (filters.hostId !== 'all') {
          void reactFlow.fitView({
            nodes: [{ id: `host-${filters.hostId}` }],
            padding: safePadding,
            maxZoom: 1.05,
            duration: 220,
          });
          return;
        }
      }

      void reactFlow.fitView({ padding: safePadding, duration: 220 });
    }, 80);

    return () => window.clearTimeout(timer);
  }, [
    containerHeight,
    containerWidth,
    filters.channelPlatform,
    filters.hostId,
    filters.status,
    fitTrigger,
    hasFilterActive,
    hasRightPanel,
    hosts.length,
    reactFlow,
    selectedBotId,
    selectedChannelId,
    showMiniMap,
  ]);

  const handleNodeClick = useCallback(
    (_event: React.MouseEvent, node: Node) => {
      if (node.type === 'botCard') {
        onSelectBot(node.id);
      } else if (node.type === 'channel') {
        onSelectChannel(node.id);
      }
    },
    [onSelectBot, onSelectChannel],
  );

  const handleEdgeClick = useCallback(
    (_event: React.MouseEvent, edge: Edge) => {
      const found = edges.find((item) => item.id === edge.id);
      if (found) {
        onSelectEdge(found);
      }
    },
    [edges, onSelectEdge],
  );

  const handleEdgeMouseEnter = useCallback((_event: React.MouseEvent, edge: Edge) => {
    setHoveredEdgeId(edge.id);
  }, []);

  const handleEdgeMouseLeave = useCallback(() => {
    setHoveredEdgeId(null);
  }, []);

  const handleNodeMouseEnter = useCallback((_event: React.MouseEvent, node: Node) => {
    if (node.type === 'botCard') {
      setHoveredNode({ kind: 'bot', id: node.id });
    } else if (node.type === 'channel') {
      setHoveredNode({ kind: 'channel', id: node.id });
    }
  }, []);

  const handleNodeMouseLeave = useCallback(() => {
    setHoveredNode(null);
  }, []);

  const resetAllFilters = () => {
    if (hasFilterActive) {
      onChangeFilters({
        ...filters,
        hostId: 'all',
        channelPlatform: 'all',
        status: 'all',
      });
    }
    onClearSelection();
  };

  const botStatusById = useMemo(
    () => new Map(bots.map((b) => [b.id, b.status])),
    [bots],
  );

  const isStackedLegend = hasRightPanel || (containerWidth > 0 && containerWidth < 860);

  const markerColors = theme === 'dark'
    ? {
        channelActive: '#38BDF8',
        channelRecent: '#60A5FA',
        channelDormant: '#64748B',
        mention: '#A78BFA',
        wake: '#2DD4BF',
        error: '#F87171',
      }
    : {
        channelActive: '#0284C7',
        channelRecent: '#2563EB',
        channelDormant: '#64748B',
        mention: '#7C3AED',
        wake: '#0D9488',
        error: '#DC2626',
      };

  return (
    <div className="relative flex-1 h-full min-w-0 overflow-hidden" style={{ backgroundColor: 'var(--bg-app)' }}>
      <div
        className="absolute top-3 left-3 right-3 z-10 flex flex-wrap items-center gap-x-2 gap-y-1.5 rounded-lg px-2.5 py-1.5"
        style={{
          backgroundColor: 'var(--bg-surface)',
          border: '1px solid var(--border-default)',
          boxShadow: 'var(--shadow-sm)',
        }}
      >
        <div
          className="inline-flex items-center gap-0.5 flex-wrap rounded-md p-0.5"
          style={{ backgroundColor: 'var(--bg-surface-subtle)', border: '1px solid var(--border-subtle)' }}
        >
          <button
            type="button"
            onClick={() => onChangeFilters({ ...filters, hostId: 'all' })}
            className="rounded px-2 py-0.5 text-xs font-medium cursor-pointer transition-colors"
            style={{
              backgroundColor: filters.hostId === 'all' ? 'var(--bg-surface)' : 'transparent',
              color: filters.hostId === 'all' ? 'var(--accent-primary)' : 'var(--text-secondary)',
              boxShadow: filters.hostId === 'all' ? 'var(--shadow-sm)' : 'none',
            }}
          >
            全部主机 ({hosts.length})
          </button>
          {hosts.map((host) => {
            const count = bots.filter((b) => b.hostId === host.id).length;
            const active = filters.hostId === host.id;
            return (
              <button
                key={host.id}
                type="button"
                onClick={() => onChangeFilters({ ...filters, hostId: host.id })}
                className="font-mono-tech rounded px-2 py-0.5 text-xs font-medium cursor-pointer transition-colors"
                style={{
                  backgroundColor: active ? 'var(--bg-surface)' : 'transparent',
                  color: active ? 'var(--accent-primary)' : 'var(--text-secondary)',
                  boxShadow: active ? 'var(--shadow-sm)' : 'none',
                }}
              >
                {host.alias} ({count})
              </button>
            );
          })}
        </div>

        <div className="inline-flex items-center gap-1.5">
          <select
            aria-label="按频道筛选"
            value={filters.channelPlatform}
            onChange={(e) => {
              const val = e.target.value;
              if (isChannelFilterValue(val)) {
                onChangeFilters({
                  ...filters,
                  channelPlatform: val,
                });
              }
            }}
            className="rounded-md px-2 py-1 text-xs outline-none cursor-pointer"
            style={{
              backgroundColor: 'var(--bg-surface-subtle)',
              border: '1px solid var(--border-default)',
              color: 'var(--text-primary)',
            }}
          >
            {CHANNEL_FILTER_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>

          <select
            aria-label="按运行状态筛选"
            value={filters.status}
            onChange={(e) => {
              const val = e.target.value;
              if (isStatusFilterValue(val)) {
                onChangeFilters({
                  ...filters,
                  status: val,
                });
              }
            }}
            className="rounded-md px-2 py-1 text-xs outline-none cursor-pointer"
            style={{
              backgroundColor: 'var(--bg-surface-subtle)',
              border: '1px solid var(--border-default)',
              color: 'var(--text-primary)',
            }}
          >
            {STATUS_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-2.5 text-xs flex-wrap" style={{ color: 'var(--text-secondary)' }}>
          <label className="inline-flex items-center gap-1 cursor-pointer select-none whitespace-nowrap">
            <input
              type="checkbox"
              checked={filters.showChannelEdges}
              onChange={(e) => onChangeFilters({ ...filters, showChannelEdges: e.target.checked })}
            />
            外部频道连线
          </label>
          <label className="inline-flex items-center gap-1 cursor-pointer select-none whitespace-nowrap">
            <input
              type="checkbox"
              checked={filters.showInterBotEdges}
              onChange={(e) => onChangeFilters({ ...filters, showInterBotEdges: e.target.checked })}
            />
            跨 Bot 协作连线
          </label>
          <label className="inline-flex items-center gap-1 cursor-pointer select-none whitespace-nowrap">
            <input
              type="checkbox"
              checked={filters.hideZeroTrafficEdges}
              onChange={(e) => onChangeFilters({ ...filters, hideZeroTrafficEdges: e.target.checked })}
            />
            隐藏零流量边
          </label>
        </div>

        {(hasFilterActive || selectedBotId || selectedChannelId) && (
          <button
            type="button"
            onClick={resetAllFilters}
            className="ml-auto inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium cursor-pointer whitespace-nowrap"
            style={{
              backgroundColor: 'var(--accent-subtle)',
              color: 'var(--accent-primary)',
            }}
          >
            <FilterX size={12} />
            {hasFilterActive ? '清除筛选' : '取消聚焦'}
          </button>
        )}
      </div>

      <ReactFlow<CanvasNode, TopologyFlowEdge>
        nodes={flowNodes}
        edges={flowEdges}
        onNodesChange={onNodesChange}
        nodeTypes={NODE_TYPES}
        edgeTypes={EDGE_TYPES}
        onNodeClick={handleNodeClick}
        onNodeMouseEnter={handleNodeMouseEnter}
        onNodeMouseLeave={handleNodeMouseLeave}
        onEdgeClick={handleEdgeClick}
        onEdgeMouseEnter={handleEdgeMouseEnter}
        onEdgeMouseLeave={handleEdgeMouseLeave}
        onPaneClick={onClearSelection}
        onMoveEnd={(_event, viewport) => setZoomPercent(Math.round(viewport.zoom * 100))}
        zIndexMode="manual"
        elevateEdgesOnSelect={false}
        elevateNodesOnSelect={false}
        nodesDraggable={false}
        nodesConnectable={false}
        elementsSelectable
        minZoom={0.35}
        maxZoom={1.65}
        fitView
        fitViewOptions={{ padding: initialFitPadding }}
        proOptions={{ hideAttribution: true }}
      >
        <svg className="absolute w-0 h-0 overflow-hidden pointer-events-none" aria-hidden="true">
          <defs>
            <marker
              id="pots-arrow-channel-active"
              viewBox="0 0 8 8"
              refX="6.5"
              refY="4"
              markerWidth="6"
              markerHeight="6"
              markerUnits="userSpaceOnUse"
              orient="auto-start-reverse"
            >
              <path
                d="M 1.5 1.5 L 6.5 4 L 1.5 6.5"
                fill="none"
                stroke={markerColors.channelActive}
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </marker>
            <marker
              id="pots-arrow-channel-recent"
              viewBox="0 0 8 8"
              refX="6.5"
              refY="4"
              markerWidth="6"
              markerHeight="6"
              markerUnits="userSpaceOnUse"
              orient="auto-start-reverse"
            >
              <path
                d="M 1.5 1.5 L 6.5 4 L 1.5 6.5"
                fill="none"
                stroke={markerColors.channelRecent}
                strokeWidth="1.4"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </marker>
            <marker
              id="pots-arrow-channel-dormant"
              viewBox="0 0 8 8"
              refX="6.5"
              refY="4"
              markerWidth="6"
              markerHeight="6"
              markerUnits="userSpaceOnUse"
              orient="auto-start-reverse"
            >
              <path
                d="M 1.5 1.5 L 6.5 4 L 1.5 6.5"
                fill="none"
                stroke={markerColors.channelDormant}
                strokeWidth="1.25"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </marker>
            <marker
              id="pots-arrow-mention"
              viewBox="0 0 10 10"
              refX="8.5"
              refY="5"
              markerWidth="7"
              markerHeight="7"
              markerUnits="userSpaceOnUse"
              orient="auto-start-reverse"
            >
              <path d="M 1 1.5 L 9 5 L 1 8.5 z" fill={markerColors.mention} />
            </marker>
            <marker
              id="pots-arrow-wake"
              viewBox="0 0 10 10"
              refX="8.5"
              refY="5"
              markerWidth="7"
              markerHeight="7"
              markerUnits="userSpaceOnUse"
              orient="auto-start-reverse"
            >
              <path d="M 1 1.5 L 9 5 L 1 8.5 z" fill={markerColors.wake} />
            </marker>
            <marker
              id="pots-arrow-error"
              viewBox="0 0 10 10"
              refX="8.5"
              refY="5"
              markerWidth="7"
              markerHeight="7"
              markerUnits="userSpaceOnUse"
              orient="auto-start-reverse"
            >
              <path d="M 1 1.5 L 9 5 L 1 8.5 z" fill={markerColors.error} />
            </marker>
          </defs>
        </svg>

        <Background
          variant={BackgroundVariant.Dots}
          gap={20}
          size={1.2}
          color="var(--bg-canvas-grid)"
        />
        {showMiniMap && (
          <MiniMap
            position="bottom-right"
            pannable
            zoomable
            bgColor={theme === 'dark' ? '#131922' : '#FFFFFF'}
            maskColor={theme === 'dark' ? 'rgba(11, 15, 20, 0.72)' : 'rgba(244, 246, 249, 0.72)'}
            maskStrokeColor={theme === 'dark' ? '#3B82F6' : '#2563EB'}
            maskStrokeWidth={1.5}
            nodeStrokeWidth={2}
            nodeColor={(n) => {
              if (n.type === 'channel') return theme === 'dark' ? '#3B82F6' : '#2563EB';
              if (n.type === 'botCard') {
                const status = botStatusById.get(n.id) ?? 'idle';
                return getMiniMapBotColor(status, theme);
              }
              return theme === 'dark' ? '#1E293B' : '#E2E8F0';
            }}
            nodeStrokeColor={(n) => {
              if (n.type === 'hostGroup' || n.type === 'channelGroup') {
                return theme === 'dark' ? '#475569' : '#94A3B8';
              }
              return theme === 'dark' ? '#0B0F14' : '#FFFFFF';
            }}
            style={{
              margin: 0,
              marginBottom: 54,
              marginRight: 12,
              width: 152,
              height: 96,
              border: `1px solid ${theme === 'dark' ? '#2E3C51' : '#CBD5E1'}`,
              borderRadius: 8,
            }}
          />
        )}
      </ReactFlow>

      <div className="pointer-events-none absolute bottom-3 left-3 right-3 z-10 flex flex-col items-start gap-1.5">
        {focusLinkSummary && (
          <div
            className="pointer-events-auto h-[28px] inline-flex items-center gap-2 rounded-lg px-2.5 text-[11px] font-mono-tech ellipsis-line"
            style={{
              maxWidth: showMiniMap ? 'calc(100% - 168px)' : '100%',
              backgroundColor: 'var(--bg-surface)',
              border: '1px solid var(--border-default)',
              color: 'var(--text-secondary)',
              boxShadow: 'var(--shadow-sm)',
            }}
            title="悬停或点击连线查看单边明细"
          >
            <span className="font-sans font-medium shrink-0" style={{ color: 'var(--text-primary)' }}>
              关联链路
            </span>
            <span className="shrink-0">
              {focusLinkSummary.channelEdges} 外部频道 ({focusLinkSummary.channelMessages} msg /{' '}
              {focusLinkSummary.channelWakes} 唤醒)
            </span>
            {focusLinkSummary.interBotEdges > 0 && (
              <>
                <span style={{ color: 'var(--border-default)' }}>·</span>
                <span className="shrink-0" style={{ color: 'var(--edge-mention-active)' }}>
                  {focusLinkSummary.interBotEdges} 跨 Bot 协作 ({focusLinkSummary.interBotMessages} 次)
                </span>
              </>
            )}
            <span className="hidden md:inline font-sans text-[10px] ellipsis-line" style={{ color: 'var(--text-muted)' }}>
              · 悬停或点击连线查看单边明细
            </span>
          </div>
        )}

        <div
          data-topology-legend="true"
          className={`pointer-events-auto hidden sm:flex rounded-lg px-2.5 py-1.5 text-[10px] leading-tight ${
            isStackedLegend
              ? 'flex-col items-start gap-y-1'
              : 'flex-wrap items-center gap-x-2 gap-y-1'
          }`}
          style={{
            maxWidth: 'calc(100% - 224px)',
            backgroundColor: 'var(--bg-surface)',
            border: '1px solid var(--border-subtle)',
            color: 'var(--text-secondary)',
            boxShadow: 'var(--shadow-sm)',
          }}
        >
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="inline-flex items-center gap-1 whitespace-nowrap" title="外部频道消息流">
              <svg width="18" height="10" viewBox="0 0 18 10" aria-hidden="true">
                <line x1="1" y1="5" x2="15" y2="5" stroke="var(--edge-channel-active)" strokeWidth="2" />
                <path d="M 11.5 2.2 L 15.5 5 L 11.5 7.8" fill="none" stroke="var(--edge-channel-active)" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              频道消息
            </span>
            <span className="inline-flex items-center gap-1 whitespace-nowrap" title="跨 Bot 共享频道 @mention 协作">
              <svg width="18" height="10" viewBox="0 0 18 10" aria-hidden="true">
                <line x1="1" y1="5" x2="13" y2="5" stroke="var(--edge-mention-active)" strokeWidth="2" />
                <path d="M 11 2 L 17 5 L 11 8 z" fill="var(--edge-mention-active)" />
              </svg>
              <span className="font-mono-tech font-semibold" style={{ color: 'var(--edge-mention-active)' }}>@</span>
              跨 Bot 提及
            </span>
            <span className="inline-flex items-center gap-1 whitespace-nowrap" title="pots wake / pots chat 跨 Bot 唤醒">
              <svg width="18" height="10" viewBox="0 0 18 10" aria-hidden="true">
                <line x1="1" y1="5" x2="13" y2="5" stroke="var(--edge-wake-active)" strokeWidth="2" />
                <path d="M 11 2 L 17 5 L 11 8 z" fill="var(--edge-wake-active)" />
              </svg>
              pots wake
            </span>
            <span className="inline-flex items-center gap-1 whitespace-nowrap" title="断连或异常告警边">
              <svg width="16" height="10" viewBox="0 0 16 10" aria-hidden="true">
                <line x1="1" y1="5" x2="15" y2="5" stroke="var(--edge-error)" strokeWidth="2" />
              </svg>
              异常
            </span>
          </div>

          {!isStackedLegend && (
            <span className="h-3.5 w-px shrink-0" style={{ backgroundColor: 'var(--border-default)' }} />
          )}

          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="inline-flex items-center gap-1 whitespace-nowrap" title="近 1 小时内有消息，高亮加粗实线（悬停显示流向脉冲）">
              <svg width="18" height="10" viewBox="0 0 18 10" aria-hidden="true">
                <line x1="1" y1="5" x2="17" y2="5" stroke="var(--edge-channel-active)" strokeWidth="2.2" />
                <circle cx="10" cy="5" r="2.2" fill="var(--edge-channel-active)" />
              </svg>
              &le;1h 活跃
            </span>
            <span className="inline-flex items-center gap-1 whitespace-nowrap" title="1~24 小时内有消息，静态连续实线">
              <svg width="16" height="10" viewBox="0 0 16 10" aria-hidden="true">
                <line x1="1" y1="5" x2="15" y2="5" stroke="var(--edge-channel-recent)" strokeWidth="1.5" opacity="0.72" />
              </svg>
              1~24h 近期
            </span>
            <span className="inline-flex items-center gap-1 whitespace-nowrap" title="超过 24 小时沉寂，柔和虚线">
              <svg width="16" height="10" viewBox="0 0 16 10" aria-hidden="true">
                <line x1="1" y1="5" x2="15" y2="5" stroke="var(--edge-channel-dormant)" strokeWidth="1.2" strokeDasharray="4 3" opacity="0.65" />
              </svg>
              &gt;24h 沉寂
            </span>
            <span className="inline-flex items-center gap-1 whitespace-nowrap" title="仅存在配置绑定、暂无历史消息">
              <svg width="16" height="10" viewBox="0 0 16 10" aria-hidden="true">
                <line x1="1" y1="5" x2="15" y2="5" stroke="var(--edge-channel-dormant)" strokeWidth="1.1" strokeDasharray="2 4" opacity="0.5" />
              </svg>
              无消息
            </span>
          </div>
        </div>
      </div>

      <div
        className="absolute bottom-3 right-3 z-10 flex items-center gap-1 rounded-lg p-1"
        style={{
          backgroundColor: 'var(--bg-surface)',
          border: '1px solid var(--border-default)',
          boxShadow: 'var(--shadow-sm)',
        }}
      >
        <button
          type="button"
          onClick={() => void reactFlow.zoomOut({ duration: 180 })}
          className="p-1.5 rounded hover:opacity-80 cursor-pointer"
          style={{ color: 'var(--text-primary)' }}
          title="缩小画布"
          aria-label="缩小画布"
        >
          <Minus size={14} />
        </button>
        <span className="font-mono-tech text-[11px] w-10 text-center" style={{ color: 'var(--text-secondary)' }}>
          {zoomPercent}%
        </span>
        <button
          type="button"
          onClick={() => void reactFlow.zoomIn({ duration: 180 })}
          className="p-1.5 rounded hover:opacity-80 cursor-pointer"
          style={{ color: 'var(--text-primary)' }}
          title="放大画布"
          aria-label="放大画布"
        >
          <Plus size={14} />
        </button>
        <span className="h-4 w-px mx-0.5" style={{ backgroundColor: 'var(--border-subtle)' }} />
        <button
          type="button"
          onClick={handleFitView}
          className="inline-flex items-center gap-1 px-2 py-1 rounded text-xs font-medium cursor-pointer"
          style={{ color: 'var(--text-primary)' }}
          title="适应画布复位 (Fit View)"
        >
          <Maximize2 size={13} />
          复位
        </button>
        <button
          type="button"
          onClick={() => setShowMiniMap((v) => !v)}
          className="p-1.5 rounded cursor-pointer"
          style={{
            backgroundColor: showMiniMap ? 'var(--accent-subtle)' : 'transparent',
            color: showMiniMap ? 'var(--accent-primary)' : 'var(--text-secondary)',
          }}
          title="切换缩略小地图"
          aria-label="切换缩略小地图"
        >
          <MapIcon size={14} />
        </button>
      </div>
    </div>
  );
}

export function TopologyCanvas(props: TopologyCanvasProps) {
  return (
    <ReactFlowProvider>
      <TopologyCanvasInner {...props} />
    </ReactFlowProvider>
  );
}

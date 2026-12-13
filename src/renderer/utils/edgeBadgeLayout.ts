import type {
  EdgeRecencyTier,
  TopologyEdge,
  TopologyEdgeInteractionMode,
} from '../types/pots';
import { formatEdgeAgeShort } from './format';
import {
  BOT_CARD_HEIGHT,
  BOT_CARD_WIDTH,
  BOT_GAP_X,
  BOT_GAP_Y,
  CHANNEL_CARD_HEIGHT,
  CHANNEL_CARD_WIDTH,
  HOST_HEADER_HEIGHT,
  HOST_PADDING_X,
  HOST_PADDING_Y,
  type BotLayoutPosition,
  type LayoutRect,
  type TopologyLayoutResult,
} from './topologyLayout';

export interface RectBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export type EdgeBadgePrefixKind = 'none' | 'mention' | 'wake' | 'error';

export interface EdgeBadgePlacement {
  readonly edgeId: string;
  readonly visible: boolean;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly label: string;
  readonly prefixKind: EdgeBadgePrefixKind;
  readonly recencyTier: EdgeRecencyTier;
  readonly collapsedCount?: number;
  readonly isBidirectionalMerged?: boolean;
  readonly isFocused: boolean;
  readonly isHovered: boolean;
}

interface CorridorSegment {
  readonly axis: 'horizontal' | 'vertical';
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
  readonly length: number;
}

export interface ComputeEdgeBadgePlacementsParams {
  readonly edges: readonly TopologyEdge[];
  readonly layout: TopologyLayoutResult;
  readonly nowMs: number;
  readonly isFocusActive: boolean;
  readonly focusedEdgeIds: ReadonlySet<string>;
  readonly hoveredEdgeId: string | null;
}

const BADGE_HEIGHT = 18;
const BADGE_MARGIN_PX = 2;
const FANOUT_MERGE_THRESHOLD = 3;
const FANOUT_TIME_DIFF_MS = 60_000;
const PRIMARY_CORRIDOR_TRACKS: readonly number[] = [332, 306, 358];

const RECENCY_PRIORITY: Readonly<Record<EdgeRecencyTier, number>> = {
  active: 4,
  recent: 3,
  dormant: 2,
  idle: 1,
};

export function rectsIntersect(a: RectBox, b: RectBox): boolean {
  return (
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  );
}

function makeCenteredBox(cx: number, cy: number, width: number, height: number): RectBox {
  return {
    x: cx - width / 2,
    y: cy - height / 2,
    width,
    height,
  };
}

function expandRect(rect: RectBox, pad: number): RectBox {
  return {
    x: rect.x - pad,
    y: rect.y - pad,
    width: rect.width + pad * 2,
    height: rect.height + pad * 2,
  };
}

export function buildForbiddenRects(layout: TopologyLayoutResult): readonly RectBox[] {
  const rects: RectBox[] = [];

  for (const rect of layout.channelGroupRects.values()) {
    rects.push({
      x: rect.x - 4,
      y: rect.y - 4,
      width: rect.width + 8,
      height: rect.height + 8,
    });
  }

  for (const hostRect of layout.hostRects.values()) {
    rects.push({
      x: hostRect.x,
      y: hostRect.y,
      width: hostRect.width,
      height: HOST_HEADER_HEIGHT + 2,
    });
  }

  for (const botPos of layout.botRelativePositions.values()) {
    const hostRect = layout.hostRects.get(botPos.hostId);
    if (!hostRect) continue;
    rects.push({
      x: hostRect.x + botPos.x - 2,
      y: hostRect.y + botPos.y - 2,
      width: BOT_CARD_WIDTH + 4,
      height: BOT_CARD_HEIGHT + 4,
    });
  }

  return rects;
}

function resolvePrefixKind(edge: TopologyEdge): EdgeBadgePrefixKind {
  if (edge.hasError) return 'error';
  if (edge.kind === 'bot-to-bot') {
    if (edge.interactionMode === 'shared-channel-mention') return 'mention';
    if (edge.interactionMode === 'pots-wake' || edge.interactionMode === 'pots-chat-relay') {
      return 'wake';
    }
  }
  return 'none';
}

function buildBadgeLabel(
  edge: TopologyEdge,
  prefixKind: EdgeBadgePrefixKind,
  nowMs: number,
  collapsedCount?: number,
  isBidirectionalMerged?: boolean,
): { readonly label: string; readonly width: number } {
  const age = formatEdgeAgeShort(edge.lastMessageAt, nowMs);

  let prefix = '';
  if (prefixKind === 'error') {
    prefix = '! ';
  } else if (prefixKind === 'mention') {
    prefix = isBidirectionalMerged ? '@ ⇄ ' : '@ ';
  } else if (prefixKind === 'wake') {
    prefix = isBidirectionalMerged ? 'wake ⇄ ' : 'wake ';
  }

  const suffix =
    collapsedCount !== undefined && collapsedCount > 1 ? ` · ${collapsedCount}` : '';
  const label = `${prefix}${age}${suffix}`;

  const activeDotExtra = edge.recencyTier === 'active' ? 8 : 0;
  const isMerged = Boolean(isBidirectionalMerged) || (collapsedCount !== undefined && collapsedCount > 1);
  const estimatedWidth = isMerged
    ? Math.max(82, Math.min(112, label.length * 6.5 + 16 + activeDotExtra))
    : prefixKind !== 'none'
      ? Math.max(74, Math.min(100, label.length * 6.5 + 14 + activeDotExtra))
      : Math.max(68, Math.min(90, label.length * 6.5 + 14 + activeDotExtra));

  return { label, width: Math.ceil(estimatedWidth) };
}

function subtractIntervals(
  start: number,
  end: number,
  blocked: readonly (readonly [number, number])[],
): readonly (readonly [number, number])[] {
  if (end <= start) return [];
  const sorted = [...blocked]
    .filter(([s, e]) => e > start && s < end)
    .sort((a, b) => a[0] - b[0]);

  const free: (readonly [number, number])[] = [];
  let cursor = start;
  for (const [bStart, bEnd] of sorted) {
    if (bStart > cursor) {
      free.push([cursor, Math.min(end, bStart)]);
    }
    cursor = Math.max(cursor, bEnd);
    if (cursor >= end) break;
  }
  if (cursor < end) {
    free.push([cursor, end]);
  }
  return free;
}

function clipHorizontalLine(
  y: number,
  x1: number,
  x2: number,
  forbiddenRects: readonly RectBox[],
  halfHeight: number,
): readonly CorridorSegment[] {
  const minX = Math.min(x1, x2);
  const maxX = Math.max(x1, x2);
  const blocked: (readonly [number, number])[] = [];
  for (const rect of forbiddenRects) {
    if (y + halfHeight > rect.y && y - halfHeight < rect.y + rect.height) {
      blocked.push([rect.x, rect.x + rect.width]);
    }
  }
  return subtractIntervals(minX, maxX, blocked).map(([s, e]) => ({
    axis: 'horizontal',
    x1: s,
    y1: y,
    x2: e,
    y2: y,
    length: e - s,
  }));
}

function clipVerticalLine(
  x: number,
  y1: number,
  y2: number,
  forbiddenRects: readonly RectBox[],
  halfWidth: number,
): readonly CorridorSegment[] {
  const minY = Math.min(y1, y2);
  const maxY = Math.max(y1, y2);
  const blocked: (readonly [number, number])[] = [];
  for (const rect of forbiddenRects) {
    if (x + halfWidth > rect.x && x - halfWidth < rect.x + rect.width) {
      blocked.push([rect.y, rect.y + rect.height]);
    }
  }
  return subtractIntervals(minY, maxY, blocked).map(([s, e]) => ({
    axis: 'vertical',
    x1: x,
    y1: s,
    x2: x,
    y2: e,
    length: e - s,
  }));
}

function buildBotToBotCorridorCandidates(
  src: BotLayoutPosition,
  tgt: BotLayoutPosition,
  hostRects: ReadonlyMap<string, LayoutRect>,
  forbiddenRects: readonly RectBox[],
  badgeWidth: number,
  badgeHeight: number,
): readonly CorridorSegment[] {
  const srcHost = hostRects.get(src.hostId);
  const tgtHost = hostRects.get(tgt.hostId);
  if (!srcHost || !tgtHost) return [];

  const halfW = badgeWidth / 2;
  const halfH = badgeHeight / 2;
  const rawSegments: CorridorSegment[] = [];

  const srcLeft = srcHost.x + src.x;
  const srcRight = srcLeft + BOT_CARD_WIDTH;
  const srcTop = srcHost.y + src.y;
  const srcBottom = srcTop + BOT_CARD_HEIGHT;

  const tgtLeft = tgtHost.x + tgt.x;
  const tgtRight = tgtLeft + BOT_CARD_WIDTH;
  const tgtTop = tgtHost.y + tgt.y;
  const tgtBottom = tgtTop + BOT_CARD_HEIGHT;

  if (src.hostId === tgt.hostId) {
    const minRow = Math.min(src.row, tgt.row);
    const maxRow = Math.max(src.row, tgt.row);
    const minCol = Math.min(src.col, tgt.col);

    if (src.row === tgt.row) {
      const belowCorridorY = srcBottom + BOT_GAP_Y / 2;
      const xStart = Math.min(srcLeft, tgtLeft);
      const xEnd = Math.max(srcRight, tgtRight);
      rawSegments.push(...clipHorizontalLine(belowCorridorY, xStart, xEnd, forbiddenRects, halfH));

      if (src.row > 0) {
        const aboveCorridorY = srcTop - BOT_GAP_Y / 2;
        rawSegments.push(...clipHorizontalLine(aboveCorridorY, xStart, xEnd, forbiddenRects, halfH));
      }

      const topHostCorridorY = srcHost.y + HOST_HEADER_HEIGHT + HOST_PADDING_Y / 2;
      rawSegments.push(...clipHorizontalLine(topHostCorridorY, xStart, xEnd, forbiddenRects, halfH));
    } else if (src.col === tgt.col) {
      for (let r = minRow; r < maxRow; r += 1) {
        const rowCorridorY =
          srcHost.y +
          HOST_HEADER_HEIGHT +
          HOST_PADDING_Y +
          r * (BOT_CARD_HEIGHT + BOT_GAP_Y) +
          BOT_CARD_HEIGHT +
          BOT_GAP_Y / 2;
        rawSegments.push(
          ...clipHorizontalLine(
            rowCorridorY,
            srcLeft,
            srcRight,
            forbiddenRects,
            halfH,
          ),
        );
      }
      const sideX = src.col === 0 ? srcLeft - HOST_PADDING_X / 2 - 20 : srcRight + BOT_GAP_X / 2;
      rawSegments.push(
        ...clipVerticalLine(
          sideX,
          Math.min(srcTop, tgtTop),
          Math.max(srcBottom, tgtBottom),
          forbiddenRects,
          halfW,
        ),
      );
    } else {
      const midRowY =
        srcHost.y +
        HOST_HEADER_HEIGHT +
        HOST_PADDING_Y +
        minRow * (BOT_CARD_HEIGHT + BOT_GAP_Y) +
        BOT_CARD_HEIGHT +
        BOT_GAP_Y / 2;
      rawSegments.push(
        ...clipHorizontalLine(
          midRowY,
          Math.min(srcLeft, tgtLeft),
          Math.max(srcRight, tgtRight),
          forbiddenRects,
          halfH,
        ),
      );

      const gapMidX =
        srcHost.x +
        HOST_PADDING_X +
        minCol * (BOT_CARD_WIDTH + BOT_GAP_X) +
        BOT_CARD_WIDTH +
        BOT_GAP_X / 2;
      rawSegments.push(
        ...clipVerticalLine(
          gapMidX,
          Math.min(srcTop, tgtTop),
          Math.max(srcBottom, tgtBottom),
          forbiddenRects,
          halfW,
        ),
      );
    }

    const hostBottomY = srcHost.y + srcHost.height - HOST_PADDING_Y / 2;
    rawSegments.push(
      ...clipHorizontalLine(
        hostBottomY,
        srcHost.x + HOST_PADDING_X,
        srcHost.x + srcHost.width - HOST_PADDING_X,
        forbiddenRects,
        halfH,
      ),
    );
  } else if (src.hostColIndex === tgt.hostColIndex) {
    const upperHost = srcHost.y < tgtHost.y ? srcHost : tgtHost;
    const lowerHost = srcHost.y < tgtHost.y ? tgtHost : srcHost;
    const interHostGapY = (upperHost.y + upperHost.height + lowerHost.y) / 2;
    rawSegments.push(
      ...clipHorizontalLine(
        interHostGapY,
        upperHost.x + 24,
        upperHost.x + upperHost.width - 24,
        forbiddenRects,
        halfH,
      ),
    );
    const rightCorridorX = upperHost.x + upperHost.width + 36;
    rawSegments.push(
      ...clipVerticalLine(
        rightCorridorX,
        Math.min(src.absCenterY, tgt.absCenterY),
        Math.max(src.absCenterY, tgt.absCenterY),
        forbiddenRects,
        halfW,
      ),
    );
  } else {
    const leftHost = srcHost.x < tgtHost.x ? srcHost : tgtHost;
    const rightHost = srcHost.x < tgtHost.x ? tgtHost : srcHost;
    const stackCorridorX = (leftHost.x + leftHost.width + rightHost.x) / 2;
    rawSegments.push(
      ...clipVerticalLine(
        stackCorridorX,
        Math.min(src.absCenterY, tgt.absCenterY) - 60,
        Math.max(src.absCenterY, tgt.absCenterY) + 60,
        forbiddenRects,
        halfW,
      ),
    );
  }

  return rawSegments
    .filter((seg) =>
      seg.axis === 'horizontal' ? seg.length >= badgeWidth * 0.6 : seg.length >= badgeHeight,
    )
    .sort((a, b) => b.length - a.length);
}

interface CandidateBadgeTask {
  readonly edge: TopologyEdge;
  readonly priority: number;
  readonly isFocused: boolean;
  readonly isHovered: boolean;
  readonly label: string;
  readonly prefixKind: EdgeBadgePrefixKind;
  readonly width: number;
  readonly height: number;
  readonly collapsedCount?: number;
  readonly isBidirectionalMerged?: boolean;
  readonly preferredX: number;
  readonly preferredY: number;
  readonly kind: 'primary-corridor' | 'secondary-corridor' | 'interbot-corridor';
  readonly corridorTracks?: readonly number[];
  readonly corridorSegments?: readonly CorridorSegment[];
}

function getUndirectedPairKey(edge: TopologyEdge): string {
  const [a, b] =
    edge.sourceId <= edge.targetId
      ? [edge.sourceId, edge.targetId]
      : [edge.targetId, edge.sourceId];
  return `${a}|${b}|${edge.interactionMode}`;
}

function compareEdgeRecencyDesc(a: TopologyEdge, b: TopologyEdge): number {
  const timeA = a.lastMessageAt ?? -1;
  const timeB = b.lastMessageAt ?? -1;
  if (timeA !== timeB) return timeB - timeA;
  if (a.messageCount24h !== b.messageCount24h) return b.messageCount24h - a.messageCount24h;
  return a.id.localeCompare(b.id);
}

function findSafePosition(
  task: CandidateBadgeTask,
  forbiddenRects: readonly RectBox[],
  placedBoxes: readonly RectBox[],
): { readonly x: number; readonly y: number } | null {
  const isPositionSafe = (cx: number, cy: number): boolean => {
    const rawBox = makeCenteredBox(cx, cy, task.width, task.height);
    for (const forbidden of forbiddenRects) {
      if (rectsIntersect(rawBox, forbidden)) return false;
    }
    const paddedBox = expandRect(rawBox, BADGE_MARGIN_PX);
    for (const placed of placedBoxes) {
      if (rectsIntersect(paddedBox, placed)) return false;
    }
    return true;
  };

  if (task.kind === 'primary-corridor' || task.kind === 'secondary-corridor') {
    const tracks = task.corridorTracks ?? [task.preferredX];
    const dyOffsets = [0, 22, -22, 44, -44, 66, -66, 88, -88, 110, -110, 132, -132];
    for (const dy of dyOffsets) {
      for (const tx of tracks) {
        const cy = task.preferredY + dy;
        if (cy < 12) continue;
        if (isPositionSafe(tx, cy)) {
          return { x: tx, y: cy };
        }
      }
    }
    return null;
  }

  const segments = task.corridorSegments ?? [];
  for (const seg of segments) {
    if (seg.axis === 'horizontal') {
      const midX = (seg.x1 + seg.x2) / 2;
      const halfSpan = Math.max(0, (seg.x2 - seg.x1) / 2);
      const dxOffsets = [0, 36, -36, 72, -72, 108, -108, 144, -144];
      for (const dx of dxOffsets) {
        if (Math.abs(dx) > halfSpan + 12) continue;
        const cx = midX + dx;
        if (isPositionSafe(cx, seg.y1)) {
          return { x: cx, y: seg.y1 };
        }
      }
    } else {
      const midY = (seg.y1 + seg.y2) / 2;
      const halfSpan = Math.max(0, (seg.y2 - seg.y1) / 2);
      const dyOffsets = [0, 22, -22, 44, -44, 66, -66, 88, -88];
      for (const dy of dyOffsets) {
        if (Math.abs(dy) > halfSpan + 12) continue;
        const cy = midY + dy;
        if (cy < 12) continue;
        if (isPositionSafe(seg.x1, cy)) {
          return { x: seg.x1, y: cy };
        }
      }
    }
  }

  if (isPositionSafe(task.preferredX, task.preferredY)) {
    return { x: task.preferredX, y: task.preferredY };
  }

  return null;
}

export function computeEdgeBadgePlacements({
  edges,
  layout,
  nowMs,
  isFocusActive,
  focusedEdgeIds,
  hoveredEdgeId,
}: ComputeEdgeBadgePlacementsParams): ReadonlyMap<string, EdgeBadgePlacement> {
  const placements = new Map<string, EdgeBadgePlacement>();
  const forbiddenRects = buildForbiddenRects(layout);

  const fanoutSuppressedIds = new Set<string>();
  const fanoutCountByRepresentative = new Map<string, number>();
  const bidirectionalSuppressedIds = new Set<string>();
  const bidirectionalMergedIds = new Set<string>();

  if (!isFocusActive) {
    const channelEdgesBySource = new Map<string, TopologyEdge[]>();
    for (const edge of edges) {
      if (edge.kind !== 'channel-to-bot' || edge.recencyTier === 'idle') continue;
      const list = channelEdgesBySource.get(edge.sourceId) ?? [];
      list.push(edge);
      channelEdgesBySource.set(edge.sourceId, list);
    }

    for (const sourceEdges of channelEdgesBySource.values()) {
      const byTier = new Map<EdgeRecencyTier, TopologyEdge[]>();
      for (const edge of sourceEdges) {
        const list = byTier.get(edge.recencyTier) ?? [];
        list.push(edge);
        byTier.set(edge.recencyTier, list);
      }

      for (const tierEdges of byTier.values()) {
        if (tierEdges.length <= FANOUT_MERGE_THRESHOLD) continue;
        const sortedByTime = [...tierEdges].sort(
          (a, b) => (a.lastMessageAt ?? 0) - (b.lastMessageAt ?? 0),
        );
        const clusters: TopologyEdge[][] = [];
        for (const edge of sortedByTime) {
          const ts = edge.lastMessageAt ?? 0;
          const lastCluster = clusters[clusters.length - 1];
          const clusterBaseTs = lastCluster?.[0]?.lastMessageAt ?? 0;
          if (lastCluster && Math.abs(ts - clusterBaseTs) <= FANOUT_TIME_DIFF_MS) {
            lastCluster.push(edge);
          } else {
            clusters.push([edge]);
          }
        }

        for (const cluster of clusters) {
          if (cluster.length <= FANOUT_MERGE_THRESHOLD) continue;
          const targetYs = cluster.map(
            (e) => layout.botRelativePositions.get(e.targetId)?.absCenterY ?? 0,
          );
          const avgTargetY =
            targetYs.reduce((sum, val) => sum + val, 0) / Math.max(1, targetYs.length);
          let representative = cluster[0];
          let bestDist = Number.POSITIVE_INFINITY;
          for (const candidate of cluster) {
            const y = layout.botRelativePositions.get(candidate.targetId)?.absCenterY ?? 0;
            const dist = Math.abs(y - avgTargetY);
            if (
              dist < bestDist ||
              (Math.abs(dist - bestDist) < 0.01 && candidate.id < representative.id)
            ) {
              bestDist = dist;
              representative = candidate;
            }
          }
          fanoutCountByRepresentative.set(representative.id, cluster.length);
          for (const member of cluster) {
            if (member.id !== representative.id) {
              fanoutSuppressedIds.add(member.id);
            }
          }
        }
      }
    }

    const pairGroups = new Map<string, TopologyEdge[]>();
    for (const edge of edges) {
      if (edge.kind !== 'bot-to-bot' || edge.recencyTier === 'idle') continue;
      const key = getUndirectedPairKey(edge);
      const list = pairGroups.get(key) ?? [];
      list.push(edge);
      pairGroups.set(key, list);
    }

    for (const group of pairGroups.values()) {
      const hasForwardAndReverse = new Set(group.map((e) => `${e.sourceId}->${e.targetId}`)).size >= 2;
      if (!hasForwardAndReverse) continue;
      const sorted = [...group].sort(compareEdgeRecencyDesc);
      const winner = sorted[0];
      if (!winner) continue;
      bidirectionalMergedIds.add(winner.id);
      for (let i = 1; i < sorted.length; i += 1) {
        bidirectionalSuppressedIds.add(sorted[i].id);
      }
    }
  }

  const tasks: CandidateBadgeTask[] = [];

  for (const edge of edges) {
    const isFocused = isFocusActive && focusedEdgeIds.has(edge.id);
    const isHovered = hoveredEdgeId === edge.id;

    if (isFocusActive && !isFocused && !isHovered) {
      continue;
    }

    if (!isFocusActive && !isHovered) {
      if (edge.recencyTier === 'idle') continue;
      if (fanoutSuppressedIds.has(edge.id) || bidirectionalSuppressedIds.has(edge.id)) {
        continue;
      }
    }

    const prefixKind = resolvePrefixKind(edge);
    const collapsedCount = !isFocusActive ? fanoutCountByRepresentative.get(edge.id) : undefined;
    const isBidirectionalMerged = !isFocusActive && bidirectionalMergedIds.has(edge.id);
    const { label, width } = buildBadgeLabel(
      edge,
      prefixKind,
      nowMs,
      collapsedCount,
      isBidirectionalMerged,
    );

    const priority =
      (isHovered ? 10_000 : 0) +
      (isFocused ? 1_000 : 0) +
      (edge.hasError ? 100 : 0) +
      RECENCY_PRIORITY[edge.recencyTier] * 10;

    if (edge.kind === 'channel-to-bot') {
      const chRel = layout.channelRelativePositions.get(edge.sourceId);
      const botPos = layout.botRelativePositions.get(edge.targetId);
      const hostRect = botPos ? layout.hostRects.get(botPos.hostId) : undefined;
      if (!chRel || !botPos || !hostRect) continue;

      const sourceY = chRel.absCenterY;
      const targetY = botPos.absCenterY;
      const preferredY = Math.round(0.35 * sourceY + 0.65 * targetY);

      if (botPos.hostColIndex === 0) {
        tasks.push({
          edge,
          priority,
          isFocused,
          isHovered,
          label,
          prefixKind,
          width,
          height: BADGE_HEIGHT,
          collapsedCount,
          isBidirectionalMerged,
          preferredX: PRIMARY_CORRIDOR_TRACKS[0],
          preferredY,
          kind: 'primary-corridor',
          corridorTracks: PRIMARY_CORRIDOR_TRACKS,
        });
      } else {
        const corridorX = hostRect.x - 36;
        tasks.push({
          edge,
          priority,
          isFocused,
          isHovered,
          label,
          prefixKind,
          width,
          height: BADGE_HEIGHT,
          collapsedCount,
          isBidirectionalMerged,
          preferredX: corridorX,
          preferredY: Math.round(targetY),
          kind: 'secondary-corridor',
          corridorTracks: [corridorX],
        });
      }
    } else {
      const srcPos = layout.botRelativePositions.get(edge.sourceId);
      const tgtPos = layout.botRelativePositions.get(edge.targetId);
      if (!srcPos || !tgtPos) continue;

      const corridorSegments = buildBotToBotCorridorCandidates(
        srcPos,
        tgtPos,
        layout.hostRects,
        forbiddenRects,
        width,
        BADGE_HEIGHT,
      );
      const bestSeg = corridorSegments[0];
      const preferredX = bestSeg
        ? Math.round((bestSeg.x1 + bestSeg.x2) / 2)
        : Math.round((srcPos.absCenterX + tgtPos.absCenterX) / 2);
      const preferredY = bestSeg
        ? Math.round((bestSeg.y1 + bestSeg.y2) / 2)
        : Math.round((srcPos.absCenterY + tgtPos.absCenterY) / 2);

      tasks.push({
        edge,
        priority,
        isFocused,
        isHovered,
        label,
        prefixKind,
        width,
        height: BADGE_HEIGHT,
        collapsedCount,
        isBidirectionalMerged,
        preferredX,
        preferredY,
        kind: 'interbot-corridor',
        corridorSegments,
      });
    }
  }

  tasks.sort((a, b) => {
    if (a.priority !== b.priority) return b.priority - a.priority;
    if (a.preferredY !== b.preferredY) return a.preferredY - b.preferredY;
    if (a.preferredX !== b.preferredX) return a.preferredX - b.preferredX;
    return a.edge.id.localeCompare(b.edge.id);
  });

  const placedBoxes: RectBox[] = [];

  for (const task of tasks) {
    const pos = findSafePosition(task, forbiddenRects, placedBoxes);
    if (!pos) {
      placements.set(task.edge.id, {
        edgeId: task.edge.id,
        visible: false,
        x: task.preferredX,
        y: task.preferredY,
        width: task.width,
        height: task.height,
        label: task.label,
        prefixKind: task.prefixKind,
        recencyTier: task.edge.recencyTier,
        collapsedCount: task.collapsedCount,
        isBidirectionalMerged: task.isBidirectionalMerged,
        isFocused: task.isFocused,
        isHovered: task.isHovered,
      });
      continue;
    }

    placedBoxes.push(expandRect(makeCenteredBox(pos.x, pos.y, task.width, task.height), BADGE_MARGIN_PX));
    placements.set(task.edge.id, {
      edgeId: task.edge.id,
      visible: true,
      x: Math.round(pos.x),
      y: Math.round(pos.y),
      width: task.width,
      height: task.height,
      label: task.label,
      prefixKind: task.prefixKind,
      recencyTier: task.edge.recencyTier,
      collapsedCount: task.collapsedCount,
      isBidirectionalMerged: task.isBidirectionalMerged,
      isFocused: task.isFocused,
      isHovered: task.isHovered,
    });
  }

  return placements;
}

export function getInteractionModeBadgePrefix(mode: TopologyEdgeInteractionMode): string {
  switch (mode) {
    case 'shared-channel-mention':
      return '@';
    case 'pots-wake':
    case 'pots-chat-relay':
      return 'wake';
    case 'external-message':
      return '';
    default: {
      const exhaustive: never = mode;
      return exhaustive;
    }
  }
}

export const TOPOLOGY_CARD_GEOMETRY_CONSTANTS = {
  CHANNEL_CARD_WIDTH,
  CHANNEL_CARD_HEIGHT,
  BOT_CARD_WIDTH,
  BOT_CARD_HEIGHT,
  HOST_HEADER_HEIGHT,
} as const;

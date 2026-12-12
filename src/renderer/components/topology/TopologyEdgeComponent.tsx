import { memo } from 'react';
import {
  BaseEdge,
  EdgeLabelRenderer,
  getBezierPath,
  getSmoothStepPath,
  type Edge,
  type EdgeProps,
} from '@xyflow/react';
import type { ThemeMode, TopologyEdge } from '../../types/pots';
import { getPlatformMeta } from '../../utils/format';

export interface ChannelCorridorRoute {
  readonly trunkX: number;
  readonly corridorY: number;
  readonly entryX: number;
  readonly crossStack?: {
    readonly crossY: number;
    readonly stackGapX: number;
  };
}

export interface TopologyFlowEdgeData extends Record<string, unknown> {
  readonly topologyEdge: TopologyEdge;
  readonly theme: ThemeMode;
  readonly isFocusMode: boolean;
  readonly highlighted: boolean;
  readonly previewHighlighted: boolean;
  readonly hovered: boolean;
  readonly dimmed: boolean;
  readonly stepOffset: number;
  readonly stepPosition: number;
  readonly channelCorridor?: ChannelCorridorRoute;
}

export type TopologyFlowEdge = Edge<TopologyFlowEdgeData, 'topologyEdge'>;

function getChannelStrokeWidth(messages24h: number): number {
  if (messages24h >= 120) return 2.2;
  if (messages24h >= 40) return 1.6;
  return 1.1;
}

function getInterBotModeLabel(mode: TopologyEdge['interactionMode']): string {
  switch (mode) {
    case 'pots-wake':
      return 'pots wake';
    case 'pots-chat-relay':
      return 'pots chat';
    case 'shared-channel-mention':
      return '@mention';
    case 'external-message':
      return 'external';
    default: {
      const exhaustive: never = mode;
      return exhaustive;
    }
  }
}

export function buildChannelCorridorPoints(
  sourceX: number,
  sourceY: number,
  targetX: number,
  targetY: number,
  corridor: ChannelCorridorRoute,
): readonly (readonly [number, number])[] {
  const { trunkX, corridorY, entryX, crossStack } = corridor;
  if (!crossStack) {
    return [
      [sourceX, sourceY],
      [trunkX, sourceY],
      [trunkX, corridorY],
      [entryX, corridorY],
      [entryX, targetY],
      [targetX, targetY],
    ];
  }
  if (entryX === crossStack.stackGapX) {
    return [
      [sourceX, sourceY],
      [trunkX, sourceY],
      [trunkX, crossStack.crossY],
      [crossStack.stackGapX, crossStack.crossY],
      [crossStack.stackGapX, targetY],
      [targetX, targetY],
    ];
  }
  return [
    [sourceX, sourceY],
    [trunkX, sourceY],
    [trunkX, crossStack.crossY],
    [crossStack.stackGapX, crossStack.crossY],
    [crossStack.stackGapX, corridorY],
    [entryX, corridorY],
    [entryX, targetY],
    [targetX, targetY],
  ];
}

export function buildRoundedOrthogonalPath(
  points: readonly (readonly [number, number])[],
  radius = 8,
): readonly [string, number, number] {
  const deduped: (readonly [number, number])[] = [];
  for (const pt of points) {
    const prev = deduped[deduped.length - 1];
    if (!prev || Math.hypot(pt[0] - prev[0], pt[1] - prev[1]) >= 0.5) {
      deduped.push(pt);
    }
  }

  const clean: (readonly [number, number])[] = [];
  for (const pt of deduped) {
    while (clean.length >= 2) {
      const p0 = clean[clean.length - 2];
      const p1 = clean[clean.length - 1];
      const dx1 = p1[0] - p0[0];
      const dy1 = p1[1] - p0[1];
      const dx2 = pt[0] - p1[0];
      const dy2 = pt[1] - p1[1];
      const cross = Math.abs(dx1 * dy2 - dy1 * dx2);
      const dot = dx1 * dx2 + dy1 * dy2;
      if (cross < 1e-3 && dot > 0) {
        clean.pop();
      } else {
        break;
      }
    }
    clean.push(pt);
  }

  if (clean.length === 0) return ['', 0, 0];
  if (clean.length === 1) return [`M ${clean[0][0]} ${clean[0][1]}`, clean[0][0], clean[0][1]];

  let totalLen = 0;
  const segLens: number[] = [];
  for (let i = 0; i < clean.length - 1; i += 1) {
    const len = Math.hypot(clean[i + 1][0] - clean[i][0], clean[i + 1][1] - clean[i][1]);
    segLens.push(len);
    totalLen += len;
  }

  const halfLen = totalLen / 2;
  let midX = clean[0][0];
  let midY = clean[0][1];
  let acc = 0;
  for (let i = 0; i < segLens.length; i += 1) {
    const len = segLens[i];
    if (acc + len >= halfLen) {
      const ratio = len > 0 ? (halfLen - acc) / len : 0;
      midX = clean[i][0] + (clean[i + 1][0] - clean[i][0]) * ratio;
      midY = clean[i][1] + (clean[i + 1][1] - clean[i][1]) * ratio;
      break;
    }
    acc += len;
  }

  if (clean.length === 2) {
    return [`M ${clean[0][0]} ${clean[0][1]} L ${clean[1][0]} ${clean[1][1]}`, midX, midY];
  }

  const commands: string[] = [`M ${clean[0][0]} ${clean[0][1]}`];
  for (let i = 1; i < clean.length - 1; i += 1) {
    const prev = clean[i - 1];
    const curr = clean[i];
    const next = clean[i + 1];
    const v1x = curr[0] - prev[0];
    const v1y = curr[1] - prev[1];
    const v2x = next[0] - curr[0];
    const v2y = next[1] - curr[1];
    const len1 = Math.hypot(v1x, v1y);
    const len2 = Math.hypot(v2x, v2y);
    const r = Math.min(radius, len1 / 2, len2 / 2);

    if (r <= 0.1 || len1 === 0 || len2 === 0) {
      commands.push(`L ${curr[0]} ${curr[1]}`);
      continue;
    }

    const sx = curr[0] - (v1x / len1) * r;
    const sy = curr[1] - (v1y / len1) * r;
    const ex = curr[0] + (v2x / len2) * r;
    const ey = curr[1] + (v2y / len2) * r;
    commands.push(`L ${sx} ${sy} Q ${curr[0]} ${curr[1]} ${ex} ${ey}`);
  }

  const last = clean[clean.length - 1];
  commands.push(`L ${last[0]} ${last[1]}`);
  return [commands.join(' '), midX, midY];
}

export const TopologyEdgeComponent = memo(function TopologyEdgeComponent({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  markerEnd,
  data,
}: EdgeProps<TopologyFlowEdge>) {
  const edge = data?.topologyEdge;
  const theme = data?.theme ?? 'light';
  const isFocusMode = data?.isFocusMode ?? false;
  const highlighted = data?.highlighted ?? false;
  const previewHighlighted = data?.previewHighlighted ?? false;
  const hovered = data?.hovered ?? false;
  const dimmed = data?.dimmed ?? false;
  const stepOffset = data?.stepOffset ?? 16;
  const stepPosition = data?.stepPosition ?? 0.5;
  const channelCorridor = data?.channelCorridor;

  const isInterBot = edge?.kind === 'bot-to-bot';

  const [edgePath, midX, midY] = isInterBot
    ? getSmoothStepPath({
        sourceX,
        sourceY,
        sourcePosition,
        targetX,
        targetY,
        targetPosition,
        borderRadius: 12,
        offset: stepOffset,
        stepPosition,
      })
    : channelCorridor
      ? buildRoundedOrthogonalPath(
          buildChannelCorridorPoints(sourceX, sourceY, targetX, targetY, channelCorridor),
        )
      : getBezierPath({
          sourceX,
          sourceY,
          sourcePosition,
          targetX,
          targetY,
          targetPosition,
        });

  const hasError = edge?.hasError ?? false;
  const activeNow = edge?.activeNow ?? false;
  const emphasized = highlighted || previewHighlighted || hovered;

  const strokeColor = hasError
    ? 'var(--edge-error)'
    : isInterBot
      ? 'var(--edge-interbot)'
      : emphasized
        ? 'var(--edge-channel-highlight)'
        : 'var(--edge-channel)';

  const baseStrokeWidth = hasError
    ? 2.0
    : isInterBot
      ? highlighted || previewHighlighted
        ? 2.0
        : 1.4
      : previewHighlighted
        ? Math.max(1.8, getChannelStrokeWidth(edge?.messages24h ?? 0))
        : getChannelStrokeWidth(edge?.messages24h ?? 0);

  const strokeWidth = hovered ? baseStrokeWidth + 0.6 : baseStrokeWidth;

  let opacity: number;
  if (hovered) {
    opacity = 1.0;
  } else if (isFocusMode) {
    opacity = highlighted ? 0.95 : 0.08;
  } else if (previewHighlighted) {
    opacity = 0.92;
  } else if (hasError) {
    opacity = 0.88;
  } else if (isInterBot) {
    opacity = theme === 'dark' ? 0.38 : 0.34;
  } else {
    opacity = theme === 'dark' ? 0.28 : 0.24;
  }

  const shouldAnimate = (highlighted || previewHighlighted || hovered) && activeNow && !hasError && !dimmed;

  let hoverLabelText = '';
  if (hovered && edge) {
    if (isInterBot) {
      hoverLabelText = `${edge.sourceId} → ${edge.targetId} · ${getInterBotModeLabel(edge.interactionMode)} · ${edge.messages24h} 次`;
    } else {
      const platformLabel = edge.channelPlatform ? getPlatformMeta(edge.channelPlatform).label : 'Channel';
      const placePart = edge.placeName ? `${platformLabel} ${edge.placeName}` : platformLabel;
      hoverLabelText = `${placePart} · ${edge.messages24h} msg · ${edge.wakes24h} 唤醒`;
    }
  }

  return (
    <>
      <BaseEdge
        id={id}
        path={edgePath}
        markerEnd={markerEnd}
        interactionWidth={16}
        className={shouldAnimate ? 'edge-flow-animated' : undefined}
        style={{
          stroke: strokeColor,
          strokeWidth,
          strokeDasharray: hasError ? '5 4' : isInterBot ? '6 4' : undefined,
          opacity,
          transition: 'opacity 150ms ease, stroke 150ms ease, stroke-width 150ms ease',
        }}
      />
      {hovered && edge && (
        <EdgeLabelRenderer>
          <div
            style={{
              position: 'absolute',
              transform: `translate(-50%, -50%) translate(${midX}px, ${midY - 14}px)`,
              pointerEvents: 'none',
              zIndex: 40,
              backgroundColor: 'var(--bg-surface-elevated)',
              border: `1px solid ${hasError ? 'var(--edge-error)' : isInterBot ? 'var(--edge-interbot)' : 'var(--accent-primary)'}`,
              color: hasError ? 'var(--edge-error)' : 'var(--text-primary)',
              boxShadow: 'var(--shadow-md)',
            }}
            className="font-mono-tech rounded-full px-2.5 py-1 text-[10px] font-medium leading-none whitespace-nowrap"
          >
            {hoverLabelText}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
});

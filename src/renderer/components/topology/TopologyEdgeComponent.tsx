import { memo } from 'react';
import {
  BaseEdge,
  EdgeLabelRenderer,
  getBezierPath,
  getSmoothStepPath,
  type Edge,
  type EdgeProps,
} from '@xyflow/react';
import type { EdgeRecencyTier, ThemeMode, TopologyEdge } from '../../types/pots';
import type { EdgeBadgePlacement } from '../../utils/edgeBadgeLayout';
import { formatEdgeAgeShort, formatTimeHms, getPlatformMeta } from '../../utils/format';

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
  readonly nowMs: number;
  readonly sourceLabel: string;
  readonly targetLabel: string;
  readonly isFocusMode: boolean;
  readonly highlighted: boolean;
  readonly previewHighlighted: boolean;
  readonly hovered: boolean;
  readonly dimmed: boolean;
  readonly stepOffset: number;
  readonly stepPosition: number;
  readonly channelCorridor?: ChannelCorridorRoute;
  readonly badgePlacement?: EdgeBadgePlacement;
  readonly onHoverEdge?: (edgeId: string | null) => void;
  readonly onSelectEdge?: (edge: TopologyEdge) => void;
}

export type TopologyFlowEdge = Edge<TopologyFlowEdgeData, 'topologyEdge'>;

function getInterBotModeLabel(mode: TopologyEdge['interactionMode']): string {
  switch (mode) {
    case 'pots-wake':
      return 'pots wake';
    case 'pots-chat-relay':
      return 'pots chat';
    case 'shared-channel-mention':
      return '@mention';
    case 'external-message':
      return '外部频道';
    default: {
      const exhaustive: never = mode;
      return exhaustive;
    }
  }
}

function getRecencyDashArray(tier: EdgeRecencyTier): string | undefined {
  switch (tier) {
    case 'active':
    case 'recent':
      return undefined;
    case 'dormant':
      return '5 4';
    case 'idle':
      return '2 6';
    default: {
      const exhaustive: never = tier;
      return exhaustive;
    }
  }
}

function getRecencyStrokeWidth(tier: EdgeRecencyTier, emphasized: boolean): number {
  switch (tier) {
    case 'active':
      return emphasized ? 2.8 : 2.1;
    case 'recent':
      return emphasized ? 2.3 : 1.5;
    case 'dormant':
      return emphasized ? 1.9 : 1.15;
    case 'idle':
      return emphasized ? 1.6 : 0.95;
    default: {
      const exhaustive: never = tier;
      return exhaustive;
    }
  }
}

function getRecencyBaseOpacity(tier: EdgeRecencyTier, theme: ThemeMode): number {
  const isDark = theme === 'dark';
  switch (tier) {
    case 'active':
      return isDark ? 0.92 : 0.9;
    case 'recent':
      return isDark ? 0.66 : 0.62;
    case 'dormant':
      return isDark ? 0.34 : 0.3;
    case 'idle':
      return isDark ? 0.18 : 0.15;
    default: {
      const exhaustive: never = tier;
      return exhaustive;
    }
  }
}

function getPathwayColors(
  edge: TopologyEdge,
): { readonly stroke: string; readonly bg: string } {
  if (edge.hasError) {
    return {
      stroke: 'var(--edge-error)',
      bg: 'var(--edge-error-bg)',
    };
  }
  if (edge.kind === 'bot-to-bot') {
    if (edge.interactionMode === 'pots-wake' || edge.interactionMode === 'pots-chat-relay') {
      return {
        stroke: 'var(--edge-wake-active)',
        bg: 'var(--edge-wake-bg)',
      };
    }
    return {
      stroke: 'var(--edge-mention-active)',
      bg: 'var(--edge-mention-bg)',
    };
  }
  if (edge.recencyTier === 'active') {
    return {
      stroke: 'var(--edge-channel-active)',
      bg: 'var(--edge-channel-active-bg)',
    };
  }
  if (edge.recencyTier === 'recent') {
    return {
      stroke: 'var(--edge-channel-recent)',
      bg: 'var(--bg-surface)',
    };
  }
  return {
    stroke: 'var(--edge-channel-dormant)',
    bg: 'var(--bg-surface-subtle)',
  };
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
  const nowMs = data?.nowMs ?? Date.now();
  const sourceLabel = data?.sourceLabel ?? edge?.sourceId ?? '';
  const targetLabel = data?.targetLabel ?? edge?.targetId ?? '';
  const highlighted = data?.highlighted ?? false;
  const previewHighlighted = data?.previewHighlighted ?? false;
  const hovered = data?.hovered ?? false;
  const dimmed = data?.dimmed ?? false;
  const stepOffset = data?.stepOffset ?? 16;
  const stepPosition = data?.stepPosition ?? 0.5;
  const channelCorridor = data?.channelCorridor;
  const badgePlacement = data?.badgePlacement;
  const onHoverEdge = data?.onHoverEdge;
  const onSelectEdge = data?.onSelectEdge;

  if (!edge) return null;

  const isInterBot = edge.kind === 'bot-to-bot';
  const recencyTier = edge.recencyTier;
  const hasError = Boolean(edge.hasError);
  const emphasized = highlighted || previewHighlighted || hovered;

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

  const pathwayColors = getPathwayColors(edge);
  const strokeDasharray = getRecencyDashArray(recencyTier);
  const strokeWidth = getRecencyStrokeWidth(recencyTier, emphasized);

  let opacity: number;
  if (hovered) {
    opacity = 1.0;
  } else if (dimmed) {
    opacity = 0.08;
  } else if (highlighted || previewHighlighted) {
    opacity = recencyTier === 'idle' ? 0.55 : recencyTier === 'dormant' ? 0.72 : 0.96;
  } else if (hasError) {
    opacity = 0.92;
  } else {
    opacity = getRecencyBaseOpacity(recencyTier, theme);
  }

  const showPulseLayer = recencyTier === 'active' && !dimmed;

  const showPermanentBadge = Boolean(badgePlacement?.visible && !hovered && !dimmed);

  const badgeStyle: React.CSSProperties = (() => {
    if (hasError || recencyTier === 'active') {
      return {
        backgroundColor: pathwayColors.bg,
        border: `1px solid ${pathwayColors.stroke}`,
        color: pathwayColors.stroke,
        boxShadow: 'var(--shadow-sm)',
      };
    }
    if (recencyTier === 'recent') {
      return {
        backgroundColor: 'var(--bg-surface)',
        border: '1px solid var(--border-default)',
        color: 'var(--text-secondary)',
      };
    }
    if (recencyTier === 'dormant') {
      return {
        backgroundColor: 'var(--bg-surface-subtle)',
        border: '1px solid var(--border-subtle)',
        color: 'var(--text-muted)',
        opacity: emphasized ? 0.95 : 0.85,
      };
    }
    return {
      backgroundColor: 'var(--bg-surface-subtle)',
      border: '1px dashed var(--border-default)',
      color: 'var(--text-muted)',
    };
  })();

  const hoverAnchorX = badgePlacement ? badgePlacement.x : midX;
  const hoverAnchorY = badgePlacement ? badgePlacement.y : midY;

  const pathwayLabel = isInterBot
    ? getInterBotModeLabel(edge.interactionMode)
    : edge.placeName
      ? `${edge.channelPlatform ? `${getPlatformMeta(edge.channelPlatform).label} ` : ''}${edge.placeName}`
      : edge.channelPlatform
        ? getPlatformMeta(edge.channelPlatform).label
        : 'Channel';

  const lastMessageTimeText =
    edge.lastMessageAt !== null && edge.lastMessageAt > 0
      ? `${formatEdgeAgeShort(edge.lastMessageAt, nowMs)} · ${formatTimeHms(edge.lastMessageAt)}`
      : '暂无消息记录';

  return (
    <>
      <BaseEdge
        id={id}
        path={edgePath}
        markerEnd={markerEnd}
        interactionWidth={16}
        style={{
          stroke: pathwayColors.stroke,
          strokeWidth,
          strokeDasharray,
          opacity,
          transition: 'opacity 150ms ease, stroke 150ms ease, stroke-width 150ms ease',
        }}
      />

      {showPulseLayer && (
        <path
          d={edgePath}
          fill="none"
          stroke={pathwayColors.stroke}
          strokeWidth={strokeWidth + 0.8}
          strokeLinecap="round"
          strokeDasharray="10 86"
          pointerEvents="none"
          opacity={hovered ? 1 : 0.92}
          className={
            hovered || previewHighlighted
              ? 'pots-edge-pulse pots-edge-pulse--interactive'
              : 'pots-edge-pulse'
          }
        />
      )}

      {showPermanentBadge && badgePlacement && (
        <EdgeLabelRenderer>
          <button
            type="button"
            data-edge-badge={id}
            data-recency={recencyTier}
            onMouseEnter={() => onHoverEdge?.(id)}
            onMouseLeave={() => onHoverEdge?.(null)}
            onClick={(e) => {
              e.stopPropagation();
              onSelectEdge?.(edge);
            }}
            style={{
              position: 'absolute',
              transform: `translate(-50%, -50%) translate(${badgePlacement.x}px, ${badgePlacement.y}px)`,
              pointerEvents: 'auto',
              zIndex: emphasized ? 35 : recencyTier === 'active' ? 22 : recencyTier === 'recent' ? 16 : 12,
              height: badgePlacement.height,
              ...badgeStyle,
            }}
            className="font-mono-tech inline-flex items-center justify-center gap-1 rounded-full px-1.5 text-[10px] font-medium leading-none whitespace-nowrap cursor-pointer select-none transition-[color,background-color,border-color,opacity,box-shadow] duration-150"
          >
            {recencyTier === 'active' && (
              <span
                className="w-[4px] h-[4px] rounded-full shrink-0"
                style={{ backgroundColor: pathwayColors.stroke }}
                aria-hidden="true"
              />
            )}
            <span>{badgePlacement.label}</span>
          </button>
        </EdgeLabelRenderer>
      )}

      {hovered && (
        <EdgeLabelRenderer>
          <div
            data-edge-tooltip={id}
            style={{
              position: 'absolute',
              transform: `translate(-50%, -100%) translate(${hoverAnchorX}px, ${hoverAnchorY - 12}px)`,
              pointerEvents: 'none',
              zIndex: 60,
              backgroundColor: 'var(--bg-surface-elevated)',
              border: `1px solid ${pathwayColors.stroke}`,
              color: 'var(--text-primary)',
              boxShadow: 'var(--shadow-lg)',
            }}
            className="rounded-lg px-2.5 py-2 text-[11px] whitespace-nowrap space-y-1"
          >
            <div className="flex items-center gap-1.5 font-mono-tech font-semibold">
              <span>{sourceLabel}</span>
              <span style={{ color: pathwayColors.stroke }}>→</span>
              <span>{targetLabel}</span>
              <span
                className="rounded px-1.5 py-0.5 text-[10px] font-medium"
                style={{
                  backgroundColor: pathwayColors.bg,
                  color: pathwayColors.stroke,
                }}
              >
                {hasError ? `! ${pathwayLabel}` : pathwayLabel}
              </span>
            </div>
            <div className="flex items-center gap-2 font-mono-tech text-[10px]" style={{ color: 'var(--text-secondary)' }}>
              <span>{lastMessageTimeText}</span>
              <span>·</span>
              <span>
                24h: {edge.messageCount24h} msg
                {!isInterBot ? ` / ${edge.wakes24h} 唤醒` : ''}
              </span>
              <span>·</span>
              <span>累计 {edge.totalMessageCount}</span>
            </div>
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
});

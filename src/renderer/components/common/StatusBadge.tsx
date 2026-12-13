import {
  CheckCircle2,
  Clock,
  Loader2,
  Moon,
  OctagonX,
  Square,
  XCircle,
} from 'lucide-react';
import type {
  BotRuntimeStatus,
  ChannelPlatform,
  CostSource,
  SubagentStatus,
} from '../../types/pots';
import {
  getBotStatusMeta,
  getCostSourceMeta,
  getPlatformMeta,
  getSubagentStatusMeta,
} from '../../utils/format';

interface StatusDotProps {
  readonly status: BotRuntimeStatus;
  readonly size?: number;
}

export function StatusDot({ status, size = 8 }: StatusDotProps) {
  const meta = getBotStatusMeta(status);
  if (status === 'restarting') {
    return (
      <Loader2
        size={size + 3}
        className="animate-spin shrink-0"
        style={{ color: meta.colorVar }}
        aria-hidden="true"
      />
    );
  }
  return (
    <span
      className={status === 'working' ? 'animate-pulse-dot shrink-0 rounded-full inline-block' : 'shrink-0 rounded-full inline-block'}
      style={{
        width: size,
        height: size,
        backgroundColor: meta.colorVar,
      }}
      aria-hidden="true"
    />
  );
}

interface StatusPillProps {
  readonly status: BotRuntimeStatus;
  readonly compact?: boolean;
}

export function StatusPill({ status, compact = false }: StatusPillProps) {
  const meta = getBotStatusMeta(status);
  return (
    <span
      className={
        compact
          ? 'group inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[11px] font-medium leading-none shrink-0'
          : 'group inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium leading-4 shrink-0'
      }
      style={{
        color: meta.colorVar,
        backgroundColor: meta.bgVar,
      }}
    >
      <StatusDot status={status} size={compact ? 6 : 7} />
      {meta.label}
    </span>
  );
}

interface SubagentStatusBadgeProps {
  readonly status: SubagentStatus;
  readonly compact?: boolean;
}

export function SubagentStatusBadge({ status, compact = false }: SubagentStatusBadgeProps) {
  const meta = getSubagentStatusMeta(status);
  const iconSize = compact ? 10 : 11;

  let indicator: React.ReactNode;
  switch (status) {
    case 'running':
      indicator = (
        <span
          className="animate-pulse-dot shrink-0 rounded-full inline-block"
          style={{
            width: compact ? 6 : 7,
            height: compact ? 6 : 7,
            backgroundColor: meta.colorVar,
          }}
          aria-hidden="true"
        />
      );
      break;
    case 'waiting':
      indicator = <Clock size={iconSize} className="shrink-0" aria-hidden="true" />;
      break;
    case 'sleeping':
      indicator = <Moon size={iconSize} className="shrink-0" aria-hidden="true" />;
      break;
    case 'completed':
      indicator = <CheckCircle2 size={iconSize} className="shrink-0" aria-hidden="true" />;
      break;
    case 'failed':
      indicator = <XCircle size={iconSize} className="shrink-0" aria-hidden="true" />;
      break;
    case 'aborted':
      indicator = <OctagonX size={iconSize} className="shrink-0" aria-hidden="true" />;
      break;
    case 'stopped':
      indicator = <Square size={iconSize - 1} className="shrink-0" aria-hidden="true" />;
      break;
    default: {
      const exhaustive: never = status;
      indicator = exhaustive;
    }
  }

  return (
    <span
      className={
        compact
          ? 'group inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-semibold leading-none shrink-0'
          : 'group inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold leading-none shrink-0'
      }
      style={{
        color: meta.colorVar,
        backgroundColor: meta.bgVar,
        border: status === 'completed' ? '1px solid var(--status-working)' : undefined,
      }}
      title={`子 Agent 状态：${meta.label} (${status})`}
    >
      {indicator}
      {meta.label}
    </span>
  );
}

interface CostSourceBadgeProps {
  readonly costSource?: CostSource;
}

export function CostSourceBadge({ costSource }: CostSourceBadgeProps) {
  const meta = getCostSourceMeta(costSource);
  if (!meta) return null;

  return (
    <span
      className="font-mono-tech inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-medium leading-none shrink-0"
      style={{
        backgroundColor: meta.bgVar,
        color: meta.colorVar,
        border: '1px solid var(--border-subtle)',
      }}
      title={meta.detail}
    >
      {meta.label}
    </span>
  );
}

interface PlatformBadgeProps {
  readonly platform: ChannelPlatform;
}

export function PlatformBadge({ platform }: PlatformBadgeProps) {
  const meta = getPlatformMeta(platform);
  return (
    <span
      className="font-mono-tech inline-flex items-center justify-center rounded px-1.5 py-0.5 text-[10px] font-semibold tracking-tight shrink-0"
      style={{
        backgroundColor: 'var(--bg-surface-subtle)',
        border: '1px solid var(--border-subtle)',
        color: 'var(--text-secondary)',
      }}
      title={`${meta.label} (${meta.maxCharsHint})`}
    >
      {meta.label}
    </span>
  );
}

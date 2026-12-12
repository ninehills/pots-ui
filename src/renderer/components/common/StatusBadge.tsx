import { Loader2 } from 'lucide-react';
import type { BotRuntimeStatus, ChannelPlatform } from '../../types/pots';
import { getBotStatusMeta, getPlatformMeta } from '../../utils/format';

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
          ? 'inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[11px] font-medium leading-none shrink-0'
          : 'inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium leading-4 shrink-0'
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

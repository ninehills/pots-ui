import { memo } from 'react';
import { Handle, Position, type Node, type NodeProps } from '@xyflow/react';
import { RotateCcw } from 'lucide-react';
import type { Bot } from '../../types/pots';
import {
  formatTokensCompact,
  formatUsd,
  getContextUsageMetrics,
  getCostSourceMeta,
  getJudgeShortLabel,
} from '../../utils/format';
import { StatusDot, StatusPill } from '../common/StatusBadge';

export interface BotCardNodeData extends Record<string, unknown> {
  readonly bot: Bot;
  readonly selected: boolean;
  readonly previewHighlighted?: boolean;
  readonly dimmed: boolean;
  readonly readOnly: boolean;
  readonly onRequestRestartBot: (botId: string) => void;
}

export type BotCardFlowNode = Node<BotCardNodeData, 'botCard'>;

function deriveErrorBadgeText(statusReason?: string): string {
  const lower = (statusReason ?? '').toLowerCase();
  if (lower.includes('配额') || lower.includes('quota')) {
    return '额度受限';
  }
  if (lower.includes('例程') || lower.includes('routine')) {
    return '例程失败';
  }
  return '运行异常';
}

export const BotCardNode = memo(function BotCardNode({ data }: NodeProps<BotCardFlowNode>) {
  const { bot, selected, previewHighlighted = false, dimmed, readOnly, onRequestRestartBot } = data;
  const { ratio: ctxRatio, percentRounded, barColor: ctxBarColor } = getContextUsageMetrics(
    bot.context.usedTokens,
    bot.context.windowTokens,
  );
  const compactRatio = Math.min(0.98, bot.context.compactAtTokens / bot.context.windowTokens);

  const total24hTokens = bot.tokenSummary24h.totalInputTokens + bot.tokenSummary24h.outputTokens;
  const cacheRate =
    bot.tokenSummary24h.totalInputTokens > 0
      ? Math.round((bot.tokenSummary24h.cacheReadTokens / bot.tokenSummary24h.totalInputTokens) * 100)
      : 0;
  const costSourceMeta = getCostSourceMeta(bot.tokenSummary24h.costSource);
  const cost24hText = formatUsd(bot.tokenSummary24h.costUsd);

  const isError = bot.status === 'error';
  const isOffline = bot.status === 'offline';

  let rightMicroBadge: { readonly text: string; readonly color: string; readonly title?: string } | null = null;
  if (bot.hasDefinitionError) {
    rightMicroBadge = {
      text: '配置错误',
      color: 'var(--status-error)',
      title: 'bot.json.error: 配置校验失败，沿用旧定义运行',
    };
  } else if (bot.status === 'error') {
    rightMicroBadge = {
      text: deriveErrorBadgeText(bot.statusReason),
      color: 'var(--status-error)',
      title: bot.statusReason,
    };
  } else if (bot.activeChildrenCount > 0) {
    rightMicroBadge = { text: `${bot.activeChildrenCount} 子任务`, color: 'var(--status-working)' };
  } else if (bot.pendingTimersCount > 0) {
    rightMicroBadge = { text: `${bot.pendingTimersCount} 定时`, color: 'var(--status-waiting)' };
  }

  return (
    <div
      className="group relative w-[244px] h-[104px] rounded-lg px-2.5 py-2 flex flex-col justify-between transition-all duration-150 select-none"
      style={{
        backgroundColor: 'var(--bg-surface)',
        border: selected
          ? '2px solid var(--accent-primary)'
          : previewHighlighted
            ? '1px solid var(--accent-primary)'
            : isOffline
              ? '1px dashed var(--border-strong)'
              : '1px solid var(--border-default)',
        borderLeft: isError && !selected ? '3px solid var(--status-error)' : undefined,
        boxShadow: selected
          ? '0 0 0 3px var(--accent-subtle)'
          : previewHighlighted
            ? '0 0 0 2px var(--accent-subtle)'
            : 'var(--shadow-sm)',
        opacity: dimmed ? 0.2 : isOffline ? 'var(--offline-node-opacity)' : 1,
      }}
    >
      <div className="h-[24px] flex items-center justify-between gap-1 min-w-0">
        <div className="flex items-center gap-1.5 min-w-0">
          <StatusDot status={bot.status} size={8} />
          <span
            className="font-mono-tech text-[13px] font-semibold ellipsis-line"
            style={{ color: 'var(--text-primary)' }}
            title={bot.name}
          >
            {bot.name}
          </span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            disabled={bot.status === 'restarting' || readOnly}
            onClick={(e) => {
              e.stopPropagation();
              if (readOnly) return;
              onRequestRestartBot(bot.id);
            }}
            className="hidden group-hover:inline-flex focus:inline-flex transition-opacity rounded p-1 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            style={{
              backgroundColor: 'var(--bg-surface-subtle)',
              border: '1px solid var(--border-subtle)',
              color: 'var(--text-secondary)',
            }}
            title={
              readOnly
                ? '当前实例处于只读锁定模式（POTS_UI_READ_ONLY=1）'
                : `重启 Bot: ${bot.name}`
            }
            aria-label={`重启 Bot ${bot.name}`}
          >
            <RotateCcw size={11} />
          </button>
          <StatusPill status={bot.status} compact />
        </div>
      </div>

      <div className="h-[20px] flex items-center justify-between gap-1.5 min-w-0">
        <span
          className="font-mono-tech text-[11px] ellipsis-line"
          style={{ color: 'var(--text-secondary)' }}
          title={bot.model}
        >
          {bot.model}
        </span>
        <div className="flex items-center gap-1 shrink-0 font-mono-tech text-[10px]">
          <span
            className="px-1 rounded"
            style={{
              backgroundColor: 'var(--bg-surface-subtle)',
              color: 'var(--text-secondary)',
              border: '1px solid var(--border-subtle)',
            }}
          >
            {bot.thinking}
          </span>
          <span
            className="px-1 rounded"
            style={{
              backgroundColor: 'var(--bg-surface-subtle)',
              color: 'var(--text-muted)',
            }}
            title={`judge: ${bot.judge}`}
          >
            {getJudgeShortLabel(bot.judge)}
          </span>
        </div>
      </div>

      <div className="h-[24px] flex flex-col justify-center gap-1">
        <div className="flex items-center justify-between font-mono-tech text-[10px] leading-none">
          <span style={{ color: 'var(--text-secondary)' }}>
            Ctx: {formatTokensCompact(bot.context.usedTokens)} / {formatTokensCompact(bot.context.windowTokens)}
          </span>
          <span style={{ color: 'var(--text-primary)' }}>{percentRounded.toFixed(1)}%</span>
        </div>
        <div
          className="relative w-full h-[5px] rounded-full overflow-hidden"
          style={{ backgroundColor: 'var(--border-subtle)' }}
          title={`已用 ${bot.context.usedTokens.toLocaleString()} / 窗口 ${bot.context.windowTokens.toLocaleString()}，自动压缩阈值 compactAt: ${bot.context.compactAtTokens.toLocaleString()}`}
        >
          <div
            className="h-full rounded-full transition-all duration-300"
            style={{
              width: `${Math.max(2, ctxRatio * 100)}%`,
              backgroundColor: ctxBarColor,
            }}
          />
          <div
            className="absolute top-0 bottom-0 w-[1.5px]"
            style={{
              left: `${compactRatio * 100}%`,
              backgroundColor: 'var(--text-primary)',
              opacity: 0.7,
            }}
          />
        </div>
      </div>

      <div className="h-[20px] flex items-center justify-between gap-1 font-mono-tech text-[10px] leading-none">
        <span
          className="ellipsis-line"
          style={{ color: 'var(--text-muted)' }}
          title={`近 24h: ${formatTokensCompact(total24hTokens)} tokens · 缓存命中 ${cacheRate}% · 等效费用 ${cost24hText}${costSourceMeta ? ` (${costSourceMeta.label})` : ''}`}
        >
          24h: {formatTokensCompact(total24hTokens)} · {cacheRate}% · {cost24hText}
        </span>
        {rightMicroBadge && (
          <span
            className="shrink-0 font-medium"
            style={{ color: rightMicroBadge.color }}
            title={rightMicroBadge.title}
          >
            {rightMicroBadge.text}
          </span>
        )}
      </div>

      <Handle
        type="target"
        position={Position.Left}
        id="target-left"
        style={{ width: 6, height: 6, background: 'var(--border-strong)', border: 'none' }}
      />
      <Handle
        type="source"
        position={Position.Left}
        id="source-left"
        style={{ width: 6, height: 6, opacity: 0, border: 'none', pointerEvents: 'none' }}
      />
      <Handle
        type="source"
        position={Position.Right}
        id="source-right"
        style={{ width: 6, height: 6, background: 'var(--edge-mention-active)', border: 'none', opacity: 0.7 }}
      />
      <Handle
        type="target"
        position={Position.Right}
        id="target-right"
        style={{ width: 6, height: 6, opacity: 0, border: 'none', pointerEvents: 'none' }}
      />
      <Handle
        type="target"
        position={Position.Top}
        id="target-top"
        style={{ width: 5, height: 5, opacity: 0, border: 'none', pointerEvents: 'none' }}
      />
      <Handle
        type="source"
        position={Position.Top}
        id="source-top"
        style={{ width: 5, height: 5, opacity: 0, border: 'none', pointerEvents: 'none' }}
      />
      <Handle
        type="source"
        position={Position.Bottom}
        id="source-bottom"
        style={{ width: 5, height: 5, opacity: 0, border: 'none', pointerEvents: 'none' }}
      />
      <Handle
        type="target"
        position={Position.Bottom}
        id="target-bottom"
        style={{ width: 5, height: 5, opacity: 0, border: 'none', pointerEvents: 'none' }}
      />
    </div>
  );
});

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  ChevronDown,
  ChevronRight,
  Clock,
  Cpu,
  ExternalLink,
  Radio,
  Terminal,
  Zap,
} from 'lucide-react';
import { countSubagentNodes, filterSubagentTree, flattenSubagentNodes } from '../../utils/subagentTree';
import type { Bot, LiveSession, SubagentTaskNode, WindowActivityState } from '../../types/pots';
import {
  formatCountdown,
  formatDateTimeFull,
  formatDurationMs,
  formatEdgeAgeShort,
  formatNumber,
  formatPercent,
  formatRelativePast,
  formatTimeHms,
  formatTokensCompact,
  formatUsd,
  getContextUsageMetrics,
  getSubagentStatusMeta,
} from '../../utils/format';
import { CostSourceBadge, SubagentStatusBadge } from '../common/StatusBadge';

interface LiveSessionTabProps {
  readonly bot: Bot;
  readonly liveSession: LiveSession;
  readonly subagentTree: readonly SubagentTaskNode[];
  readonly windowActivity: WindowActivityState;
  readonly definitionError?: string;
  readonly onJumpToTrace: (traceId: string) => void;
  readonly onInspectSubagent: (childId: string) => void;
  readonly onOpenConfigTab: () => void;
}

type SubagentScope = 'all' | 'active' | 'history';

function hasActiveDescendant(node: SubagentTaskNode): boolean {
  return node.isActive || node.children.some((child) => hasActiveDescendant(child));
}

function sortSubagentBranches(nodes: readonly SubagentTaskNode[]): readonly SubagentTaskNode[] {
  return [...nodes]
    .sort((a, b) => {
      const aActive = hasActiveDescendant(a) ? 1 : 0;
      const bActive = hasActiveDescendant(b) ? 1 : 0;
      if (aActive !== bActive) return bActive - aActive;
      return b.startedAt - a.startedAt;
    })
    .map((node) => ({
      ...node,
      children: sortSubagentBranches(node.children),
    }));
}

export function LiveSessionTab({
  bot,
  liveSession,
  subagentTree,
  windowActivity,
  definitionError,
  onJumpToTrace,
  onInspectSubagent,
  onOpenConfigTab,
}: LiveSessionTabProps) {
  const [subagentScope, setSubagentScope] = useState<SubagentScope>('all');
  const [expandedBriefIds, setExpandedBriefIds] = useState<ReadonlySet<string>>(new Set());
  const [expandedRoutineNames, setExpandedRoutineNames] = useState<ReadonlySet<string>>(() => {
    const failing = liveSession.routines.filter((r) => r.failing).map((r) => r.name);
    return new Set(failing);
  });
  const [liveNowMs, setLiveNowMs] = useState<number>(() => Date.now());
  const prevWindowActivityRef = useRef<WindowActivityState>(windowActivity);

  const { totalCount, activeCount, historyCount, visibleFlatNodes } = useMemo(() => {
    const sorted = sortSubagentBranches(subagentTree);
    const allFlat = flattenSubagentNodes(sorted);
    const activeCnt = allFlat.filter((n) => n.isActive).length;
    const totalCnt = allFlat.length;
    const filtered = filterSubagentTree(sorted, { scope: subagentScope });
    return {
      totalCount: totalCnt,
      activeCount: activeCnt,
      historyCount: totalCnt - activeCnt,
      visibleFlatNodes: flattenSubagentNodes(filtered),
    };
  }, [subagentScope, subagentTree]);

  const hasLiveSecondCounter =
    Boolean(liveSession.workingTyping) ||
    activeCount > 0 ||
    liveSession.pendingTimers.length > 0;

  useEffect(() => {
    const prev = prevWindowActivityRef.current;
    prevWindowActivityRef.current = windowActivity;
    if (windowActivity === 'active' && prev !== 'active') {
      setLiveNowMs(Date.now());
    }
    if (windowActivity !== 'active') return;
    const intervalMs = hasLiveSecondCounter ? 1_000 : 30_000;
    const timerId = window.setInterval(() => {
      setLiveNowMs(Date.now());
    }, intervalMs);
    return () => {
      window.clearInterval(timerId);
    };
  }, [windowActivity, hasLiveSecondCounter]);

  const referenceNowMs = liveNowMs;

  const { ratio: ctxRatio, percentRounded, barColor: ctxBarColor } = getContextUsageMetrics(
    bot.context.usedTokens,
    bot.context.windowTokens,
  );
  const compactRatio = Math.min(0.98, bot.context.compactAtTokens / bot.context.windowTokens);
  const turnPageRefRatio = Math.min(0.95, 400_000 / bot.context.windowTokens);

  const cacheStats = liveSession.promptCachePageStats;
  const cacheHitRatio =
    cacheStats.totalInputTokens > 0 ? cacheStats.cacheReadTokens / cacheStats.totalInputTokens : 0;
  const missedCostRatio =
    cacheStats.costUsd > 0 ? cacheStats.missedHalfCacheCostUsd / cacheStats.costUsd : 0;

  const toggleBrief = (childId: string) => {
    setExpandedBriefIds((prev) => {
      const next = new Set(prev);
      if (next.has(childId)) next.delete(childId);
      else next.add(childId);
      return next;
    });
  };

  const toggleRoutine = (name: string) => {
    setExpandedRoutineNames((prev) => {
      const next = new Set(prev);
      if (next.has(name)) {
        next.delete(name);
      } else {
        next.add(name);
      }
      return next;
    });
  };

  const scopeItems: readonly { readonly key: SubagentScope; readonly label: string }[] = [
    { key: 'all', label: `全部 (${totalCount})` },
    { key: 'active', label: `活跃中 (${activeCount})` },
    { key: 'history', label: `历史已结束 (${historyCount})` },
  ];

  return (
    <div className="space-y-4">
      {liveSession.workingTyping && (
        <div
          className="rounded-lg px-3.5 py-2.5 flex items-start gap-2.5 text-xs"
          style={{
            backgroundColor: 'var(--status-working-bg)',
            border: '1px solid var(--status-working)',
            color: 'var(--status-working)',
          }}
        >
          <Radio size={15} className="shrink-0 mt-0.5 animate-pulse-dot" />
          <div className="min-w-0">
            <span className="font-semibold">实时输入中（Typing）</span>
            <span className="ml-1.5" style={{ color: 'var(--text-primary)' }}>
              正在向 <code className="font-mono-tech">{liveSession.workingTyping.place}</code>{' '}
              发送输入状态，已持续{' '}
              <strong className="font-mono-tech">
                {formatDurationMs(Math.max(1_000, referenceNowMs - liveSession.workingTyping.since))}
              </strong>{' '}
              （关联提交 <code className="font-mono-tech">{liveSession.workingTyping.submissionId}</code>）
            </span>
          </div>
        </div>
      )}

      {definitionError && (
        <div
          className="rounded-lg px-3.5 py-2.5 flex items-start gap-2.5 text-xs"
          style={{
            backgroundColor: 'var(--status-error-bg)',
            border: '1px solid var(--status-error)',
          }}
        >
          <AlertTriangle
            size={15}
            className="shrink-0 mt-0.5"
            style={{ color: 'var(--status-error)' }}
          />
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-semibold" style={{ color: 'var(--status-error)' }}>
                配置校验失败告警（bot.json.error）
              </div>
              <button
                type="button"
                onClick={onOpenConfigTab}
                className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium cursor-pointer shrink-0"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  border: '1px solid var(--status-error)',
                  color: 'var(--status-error)',
                }}
              >
                查看 bot.json 只读配置
                <ArrowRight size={11} />
              </button>
            </div>
            <div style={{ color: 'var(--text-primary)' }}>
              最新 <code className="font-mono-tech">bot.json</code> 校验未通过，Gateway
              当前保留上一份有效定义运行。
            </div>
            <div
              className="font-mono-tech text-[11px] rounded px-2 py-1 ellipsis-line"
              style={{
                backgroundColor: 'var(--bg-surface)',
                border: '1px solid var(--border-subtle)',
                color: 'var(--status-error)',
              }}
              title={definitionError}
            >
              {definitionError}
            </div>
          </div>
        </div>
      )}

      {liveSession.modelHold && (
        <div
          className="rounded-lg px-3.5 py-2.5 flex items-start gap-2.5 text-xs"
          style={{
            backgroundColor: 'var(--status-error-bg)',
            border: '1px solid var(--status-error)',
          }}
        >
          <AlertTriangle
            size={15}
            className="shrink-0 mt-0.5"
            style={{ color: 'var(--status-error)' }}
          />
          <div className="min-w-0 space-y-1">
            <div className="font-semibold" style={{ color: 'var(--status-error)' }}>
              模型暂停请求告警（holds: {liveSession.modelHold.cause}）
            </div>
            <div style={{ color: 'var(--text-primary)' }}>
              模型 <code className="font-mono-tech">{liveSession.modelHold.model}</code>{' '}
              因配额或鉴权受限暂停调用
              {liveSession.modelHold.nextCheckAt
                ? `，下次探测时间 ${formatTimeHms(liveSession.modelHold.nextCheckAt)}`
                : ''}
              。
            </div>
            <div
              className="font-mono-tech text-[11px] rounded px-2 py-1"
              style={{
                backgroundColor: 'var(--bg-surface)',
                border: '1px solid var(--border-subtle)',
                color: 'var(--status-error)',
              }}
            >
              {liveSession.modelHold.lastError}
            </div>
          </div>
        </div>
      )}

      {bot.status === 'offline' && (
        <div
          className="rounded-lg px-3.5 py-2.5 flex items-start gap-2.5 text-xs"
          style={{
            backgroundColor: 'var(--bg-surface-subtle)',
            border: '1px dashed var(--border-strong)',
            color: 'var(--text-secondary)',
          }}
        >
          <AlertTriangle size={15} className="shrink-0 mt-0.5" />
          <div>
            <strong style={{ color: 'var(--text-primary)' }}>Bot 当前离线：</strong>
            {bot.statusReason ?? 'control.sock 未响应，可点击右上角「重启 Bot」尝试拉起恢复。'}
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <section
          className="rounded-lg p-3.5 space-y-2.5"
          style={{
            backgroundColor: 'var(--bg-surface)',
            border: '1px solid var(--border-subtle)',
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
              上下文窗口水位
            </h3>
            <span
              className="font-mono-tech text-[11px] px-1.5 py-0.5 rounded"
              style={{
                backgroundColor: 'var(--accent-subtle)',
                color: 'var(--accent-primary)',
              }}
            >
              Page #{bot.context.pageIndex}
            </span>
          </div>

          <div
            className="flex items-baseline justify-between gap-2 font-mono-tech"
            title={`已用 ${formatNumber(bot.context.usedTokens)} / 窗口 ${formatNumber(bot.context.windowTokens)} tokens`}
          >
            <div className="flex items-baseline gap-1 min-w-0 whitespace-nowrap">
              <span className="text-base font-semibold" style={{ color: 'var(--text-primary)' }}>
                {formatNumber(bot.context.usedTokens)}
              </span>
              <span className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                / {formatTokensCompact(bot.context.windowTokens)}
              </span>
            </div>
            <span
              className="text-xs font-semibold whitespace-nowrap shrink-0"
              style={{ color: percentRounded >= 75 ? ctxBarColor : 'var(--text-primary)' }}
            >
              {percentRounded.toFixed(1)}%
            </span>
          </div>

          <div
            className="relative h-2.5 w-full rounded-full overflow-hidden"
            style={{ backgroundColor: 'var(--border-subtle)' }}
          >
            <div
              className="h-full rounded-full"
              style={{
                width: `${Math.max(2, ctxRatio * 100)}%`,
                backgroundColor: ctxBarColor,
              }}
            />
            {bot.context.windowTokens >= 500_000 && (
              <div
                className="absolute top-0 bottom-0 w-px border-l border-dashed"
                style={{ left: `${turnPageRefRatio * 100}%`, borderColor: 'var(--status-waiting)' }}
                title="推荐 Turn Page 参考线 (400,000 tokens)"
              />
            )}
            <div
              className="absolute top-0 bottom-0 w-[2px]"
              style={{ left: `${compactRatio * 100}%`, backgroundColor: 'var(--status-error)' }}
              title={`自动压缩阈值 compactAt (${formatNumber(bot.context.compactAtTokens)} tokens)`}
            />
          </div>

          <div
            className="flex flex-wrap items-center justify-between gap-1 text-[11px] font-mono-tech"
            style={{ color: 'var(--text-muted)' }}
          >
            <span>推荐翻页线: 400k</span>
            <span>compactAt: {formatNumber(bot.context.compactAtTokens)}</span>
          </div>
        </section>

        <section
          className="rounded-lg p-3.5 space-y-2.5"
          style={{
            backgroundColor: 'var(--bg-surface)',
            border: '1px solid var(--border-subtle)',
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
              当前页 Prompt Cache 效率
            </h3>
            <span className="font-mono-tech text-[11px]" style={{ color: 'var(--text-muted)' }}>
              {cacheStats.requests} 次请求
            </span>
          </div>

          <div className="flex items-baseline justify-between gap-2 flex-wrap font-mono-tech">
            <span
              className="text-base font-semibold"
              style={{
                color: cacheHitRatio >= 0.8 ? 'var(--status-working)' : 'var(--status-waiting)',
              }}
            >
              {formatPercent(cacheHitRatio)}
            </span>
            <span className="inline-flex items-center gap-1.5 text-xs" style={{ color: 'var(--text-secondary)' }}>
              <span>本页等效成本 {formatUsd(cacheStats.costUsd)}</span>
              <CostSourceBadge costSource={cacheStats.costSource} />
            </span>
          </div>

          <div className="grid grid-cols-2 gap-2 text-[11px] font-mono-tech">
            <div
              className="rounded px-2 py-1.5 min-w-0"
              style={{ backgroundColor: 'var(--bg-surface-subtle)' }}
              title={`Cache Read: ${formatNumber(cacheStats.cacheReadTokens)} tokens`}
            >
              <div className="text-[10px] whitespace-nowrap" style={{ color: 'var(--text-muted)' }}>
                Cache Read
              </div>
              <div
                className="mt-0.5 font-semibold whitespace-nowrap"
                style={{ color: 'var(--text-primary)' }}
              >
                {formatTokensCompact(cacheStats.cacheReadTokens)}
              </div>
            </div>
            <div
              className="rounded px-2 py-1.5 min-w-0"
              style={{ backgroundColor: 'var(--bg-surface-subtle)' }}
              title={`低缓存命中 (<50%): ${cacheStats.missedHalfCacheCount} 次，占本页等效成本 ${formatPercent(missedCostRatio, 1)}`}
            >
              <div className="text-[10px] whitespace-nowrap" style={{ color: 'var(--text-muted)' }}>
                低命中 (&lt;50%)
              </div>
              <div
                className="mt-0.5 font-semibold whitespace-nowrap"
                style={{
                  color:
                    cacheStats.missedHalfCacheCount > 3
                      ? 'var(--status-error)'
                      : 'var(--text-primary)',
                }}
              >
                {cacheStats.missedHalfCacheCount} 次 · {formatPercent(missedCostRatio, 0)} 成本
              </div>
            </div>
          </div>
        </section>
      </div>

      <section
        className="rounded-lg overflow-hidden"
        style={{
          backgroundColor: 'var(--bg-surface)',
          border: '1px solid var(--border-subtle)',
        }}
      >
        <div
          className="px-3.5 py-2 flex items-center justify-between gap-2 flex-wrap"
          style={{
            backgroundColor: 'var(--bg-surface-subtle)',
            borderBottom: '1px solid var(--border-subtle)',
          }}
        >
          <div
            className="flex items-center gap-1.5 text-xs font-semibold"
            style={{ color: 'var(--text-primary)' }}
          >
            <Cpu size={14} style={{ color: 'var(--accent-primary)' }} />
            子 Agent 任务树（活跃 + 历史 · pi_tasks / bot.children）
          </div>

          <div
            className="inline-flex items-center rounded-md p-0.5"
            style={{
              backgroundColor: 'var(--bg-surface)',
              border: '1px solid var(--border-subtle)',
            }}
            role="tablist"
            aria-label="子 Agent 状态范围筛选"
          >
            {scopeItems.map((item) => {
              const active = subagentScope === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setSubagentScope(item.key)}
                  className="rounded px-2 py-0.5 text-[11px] font-medium cursor-pointer transition-colors whitespace-nowrap"
                  style={{
                    backgroundColor: active ? 'var(--accent-subtle)' : 'transparent',
                    color: active ? 'var(--accent-primary)' : 'var(--text-secondary)',
                  }}
                >
                  {item.label}
                </button>
              );
            })}
          </div>
        </div>

        {visibleFlatNodes.length === 0 ? (
          <div className="px-3.5 py-4 text-xs" style={{ color: 'var(--text-muted)' }}>
            {countSubagentNodes(subagentTree) === 0
              ? '当前无活跃或历史子 Agent 记录。'
              : subagentScope === 'active'
                ? '当前无正在运行的活跃子 Agent，可切换「全部」或「历史已结束」排查历史子任务。'
                : '当前筛选条件下无子 Agent 记录。'}
          </div>
        ) : (
          <div className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
            {visibleFlatNodes.map((node) => {
              const statusMeta = getSubagentStatusMeta(node.status);
              const briefExpanded = expandedBriefIds.has(node.childId);
              const indentPx = 14 + node.depth * 18;

              return (
                <div
                  key={node.childId}
                  className="py-2.5 pr-3.5 space-y-2 text-xs"
                  style={{
                    paddingLeft: indentPx,
                    borderColor: 'var(--border-subtle)',
                  }}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="space-y-1 min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        {node.depth > 0 && (
                          <span
                            className="font-mono-tech text-[11px] shrink-0"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            └─
                          </span>
                        )}
                        <span
                          className="font-mono-tech text-[11px] font-semibold px-1.5 py-0.5 rounded shrink-0"
                          style={{
                            backgroundColor: statusMeta.bgVar,
                            color: statusMeta.colorVar,
                          }}
                        >
                          {node.childId}
                        </span>
                        <span
                          className="font-medium break-words"
                          style={{ color: 'var(--text-primary)' }}
                        >
                          {node.title}
                        </span>
                        <SubagentStatusBadge status={node.status} compact />
                        {node.background && (
                          <span
                            className="font-mono-tech text-[10px] px-1 rounded shrink-0"
                            style={{
                              backgroundColor: 'var(--bg-surface-subtle)',
                              border: '1px solid var(--border-subtle)',
                              color: 'var(--text-secondary)',
                            }}
                          >
                            background
                          </span>
                        )}
                        {node.abortRequested && (
                          <span
                            className="font-mono-tech text-[10px] px-1 rounded font-semibold shrink-0"
                            style={{
                              backgroundColor: 'var(--status-waiting-bg)',
                              color: 'var(--status-waiting)',
                            }}
                          >
                            abort_requested
                          </span>
                        )}
                        {node.routine && (
                          <span
                            className="font-mono-tech text-[10px] px-1 rounded shrink-0"
                            style={{
                              backgroundColor: 'var(--accent-subtle)',
                              color: 'var(--accent-primary)',
                            }}
                          >
                            routine:{node.routine}
                          </span>
                        )}
                      </div>

                      <div
                        className="flex items-center gap-2 flex-wrap font-mono-tech text-[10px]"
                        style={{ color: 'var(--text-secondary)' }}
                      >
                        <span>{node.model}</span>
                        <span
                          className="px-1 rounded"
                          style={{
                            backgroundColor: 'var(--bg-surface-subtle)',
                            border: '1px solid var(--border-subtle)',
                          }}
                        >
                          {node.thinking}
                        </span>
                        {node.place && (
                          <span className="ellipsis-line max-w-[190px]" title={node.place}>
                            {node.place}
                          </span>
                        )}
                        <span>
                          耗时{' '}
                          {formatDurationMs(
                            node.isActive
                              ? Math.max(node.durationMs, referenceNowMs - node.startedAt)
                              : node.durationMs,
                          )}
                        </span>
                        {(() => {
                          const activityTimestamp =
                            node.stoppedAt ?? node.endedAt ?? node.lastActivityAt;
                          const activityPrefix = node.isActive
                            ? '最近活动'
                            : node.stoppedAt !== undefined
                              ? '停止于'
                              : '结束于';
                          return (
                            <span
                              style={{ color: 'var(--text-muted)' }}
                              title={`${activityPrefix}：${formatDateTimeFull(activityTimestamp)}`}
                            >
                              {activityPrefix} {formatEdgeAgeShort(activityTimestamp, referenceNowMs)}
                            </span>
                          );
                        })()}
                        <span className="inline-flex items-center gap-1">
                          <span>
                            {formatTokensCompact(node.tokenUsage.totalTokens)} tok ·{' '}
                            {formatUsd(node.tokenUsage.costUsd)}
                          </span>
                          <CostSourceBadge costSource={node.tokenUsage.costSource} />
                        </span>
                        {node.waitingMessagesCount > 0 && (
                          <span style={{ color: 'var(--status-waiting)' }}>
                            待读 {node.waitingMessagesCount}
                          </span>
                        )}
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => onInspectSubagent(node.childId)}
                      className="shrink-0 inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-medium cursor-pointer transition-colors hover:opacity-85"
                      style={{
                        backgroundColor: 'var(--accent-subtle)',
                        border: '1px solid var(--accent-primary)',
                        color: 'var(--accent-primary)',
                      }}
                    >
                      查看独立会话
                      <ArrowRight size={11} />
                    </button>
                  </div>

                  {node.brief && (
                    <div className="space-y-1">
                      <button
                        type="button"
                        onClick={() => toggleBrief(node.childId)}
                        className="w-full text-left flex items-start gap-1 text-[11px] cursor-pointer"
                        style={{ color: 'var(--text-secondary)' }}
                        aria-expanded={briefExpanded}
                      >
                        {briefExpanded ? (
                          <ChevronDown size={12} className="shrink-0 mt-0.5" />
                        ) : (
                          <ChevronRight size={12} className="shrink-0 mt-0.5" />
                        )}
                        <span className={briefExpanded ? 'whitespace-pre-wrap break-words' : 'ellipsis-line'}>
                          <strong style={{ color: 'var(--text-muted)' }}>brief:</strong> {node.brief}
                        </span>
                      </button>
                    </div>
                  )}

                  {node.isActive && node.currentTool && (
                    <div
                      className="rounded-md px-2.5 py-2 space-y-1 font-mono-tech text-[11px]"
                      style={{
                        backgroundColor: 'var(--bg-surface-subtle)',
                        border: '1px solid var(--border-subtle)',
                      }}
                    >
                      <div
                        className="flex items-center justify-between gap-2"
                        style={{ color: 'var(--text-secondary)' }}
                      >
                        <span className="inline-flex items-center gap-1 min-w-0">
                          <Terminal
                            size={12}
                            className="shrink-0"
                            style={{ color: 'var(--accent-primary)' }}
                          />
                          <strong className="shrink-0">{node.currentTool.toolName}</strong>
                          <span className="shrink-0">
                            ({formatDurationMs(Math.max(500, referenceNowMs - node.currentTool.runningSince))}):
                          </span>
                          <span className="ellipsis-line">{node.currentTool.commandPreview}</span>
                        </span>
                      </div>
                      {node.currentTool.lastOutputLine && (
                        <div className="flex items-center justify-between gap-2">
                          <span className="ellipsis-line" style={{ color: 'var(--text-primary)' }}>
                            &gt; {node.currentTool.lastOutputLine}
                          </span>
                          {node.currentTool.lastOutputAt && (
                            <span className="shrink-0 text-[10px]" style={{ color: 'var(--text-muted)' }}>
                              {formatRelativePast(node.currentTool.lastOutputAt, referenceNowMs)}
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  {!node.isActive && node.errorText && (
                    <div
                      className="rounded-md px-2.5 py-1.5 font-mono-tech text-[11px] ellipsis-line"
                      style={{
                        backgroundColor: 'var(--status-error-bg)',
                        border: '1px solid var(--status-error)',
                        color: 'var(--status-error)',
                      }}
                      title={node.errorText}
                    >
                      error: {node.errorText.split('\n')[0]}
                    </div>
                  )}

                  {!node.isActive && !node.errorText && node.resultPreview && (
                    <div
                      className="rounded-md px-2.5 py-1.5 text-[11px] ellipsis-line"
                      style={{
                        backgroundColor: 'var(--bg-surface-subtle)',
                        border: '1px solid var(--border-subtle)',
                        color: 'var(--text-secondary)',
                      }}
                      title={node.resultPreview}
                    >
                      结果：{node.resultPreview}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section
        className="rounded-lg overflow-hidden"
        style={{
          backgroundColor: 'var(--bg-surface)',
          border: '1px solid var(--border-subtle)',
        }}
      >
        <div
          className="px-3.5 py-2 flex items-center justify-between"
          style={{
            backgroundColor: 'var(--bg-surface-subtle)',
            borderBottom: '1px solid var(--border-subtle)',
          }}
        >
          <div
            className="flex items-center gap-1.5 text-xs font-semibold"
            style={{ color: 'var(--text-primary)' }}
          >
            <Clock size={14} style={{ color: 'var(--status-waiting)' }} />
            待触发定时器（bot_timers · pending）
          </div>
          <span className="font-mono-tech text-[11px]" style={{ color: 'var(--text-muted)' }}>
            {liveSession.pendingTimers.length} 项
          </span>
        </div>

        {liveSession.pendingTimers.length === 0 ? (
          <div className="px-3.5 py-3 text-xs" style={{ color: 'var(--text-muted)' }}>
            当前无待触发定时器。
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs border-collapse">
              <thead>
                <tr
                  className="text-left text-[11px]"
                  style={{
                    backgroundColor: 'var(--bg-surface-subtle)',
                    color: 'var(--text-secondary)',
                    borderBottom: '1px solid var(--border-subtle)',
                  }}
                >
                  <th className="py-1.5 px-3 font-medium">ID</th>
                  <th className="py-1.5 px-2 font-medium">触发时间 / 倒计时</th>
                  <th className="py-1.5 px-2 font-medium">来源</th>
                  <th className="py-1.5 px-3 font-medium">唤醒备注</th>
                </tr>
              </thead>
              <tbody className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
                {liveSession.pendingTimers.map((timer) => (
                  <tr key={timer.id} style={{ borderColor: 'var(--border-subtle)' }}>
                    <td className="py-2 px-3 font-mono-tech" style={{ color: 'var(--text-secondary)' }}>
                      #{timer.id}
                    </td>
                    <td className="py-2 px-2 font-mono-tech whitespace-nowrap">
                      <span style={{ color: 'var(--text-primary)' }}>{formatTimeHms(timer.dueAt)}</span>
                      <span className="ml-1.5" style={{ color: 'var(--status-waiting)' }}>
                        ({formatCountdown(timer.dueAt, referenceNowMs)})
                      </span>
                    </td>
                    <td
                      className="py-2 px-2 font-mono-tech whitespace-nowrap"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      {timer.source ? `${timer.setBy}:${timer.source}` : timer.setBy}
                    </td>
                    <td className="py-2 px-3" style={{ color: 'var(--text-primary)' }}>
                      {timer.note}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section
        className="rounded-lg overflow-hidden"
        style={{
          backgroundColor: 'var(--bg-surface)',
          border: '1px solid var(--border-subtle)',
        }}
      >
        <div
          className="px-3.5 py-2 flex items-center justify-between"
          style={{
            backgroundColor: 'var(--bg-surface-subtle)',
            borderBottom: '1px solid var(--border-subtle)',
          }}
        >
          <div
            className="flex items-center gap-1.5 text-xs font-semibold"
            style={{ color: 'var(--text-primary)' }}
          >
            <Zap size={14} style={{ color: 'var(--accent-primary)' }} />
            定时例程与近期执行记录（bot_routines）
          </div>
          <span className="font-mono-tech text-[11px]" style={{ color: 'var(--text-muted)' }}>
            点击行展开最近 3 次运行
          </span>
        </div>

        <div className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
          {liveSession.routines.length === 0 ? (
            <div className="px-3.5 py-3 text-xs" style={{ color: 'var(--text-muted)' }}>
              当前无已配置的定时例程。
            </div>
          ) : (
            liveSession.routines.map((routine) => {
              const expanded = expandedRoutineNames.has(routine.name);
              return (
                <div key={routine.name} style={{ borderColor: 'var(--border-subtle)' }}>
                  <button
                    type="button"
                    onClick={() => toggleRoutine(routine.name)}
                    className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left cursor-pointer hover:opacity-90"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                      <span
                        className="font-mono-tech text-xs font-semibold"
                        style={{ color: 'var(--text-primary)' }}
                      >
                        {routine.name}
                      </span>
                      <span
                        className="font-mono-tech text-[10px] px-1.5 py-0.5 rounded"
                        style={{
                          backgroundColor: 'var(--bg-surface-subtle)',
                          border: '1px solid var(--border-subtle)',
                          color: 'var(--text-secondary)',
                        }}
                      >
                        --{routine.mode}
                      </span>
                      <span
                        className="font-mono-tech text-[11px] ellipsis-line"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        {routine.scheduleExpr}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 shrink-0 text-[11px]">
                      <span className="font-mono-tech" style={{ color: 'var(--text-secondary)' }}>
                        下次 {formatTimeHms(routine.nextAt)}
                      </span>
                      <span
                        className="rounded-full px-2 py-0.5 font-medium"
                        style={{
                          backgroundColor: routine.failing
                            ? 'var(--status-error-bg)'
                            : 'var(--status-working-bg)',
                          color: routine.failing
                            ? 'var(--status-error)'
                            : 'var(--status-working)',
                        }}
                      >
                        {routine.failing ? 'failing=1 告警' : '正常'}
                      </span>
                    </div>
                  </button>

                  {expanded && (
                    <div
                      className="px-4 pb-3 pt-1 space-y-1.5"
                      style={{ backgroundColor: 'var(--bg-surface-subtle)' }}
                    >
                      <div className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                        动作说明：{routine.targetSummary}（超时上限{' '}
                        {formatDurationMs(routine.timeoutMs)}）
                      </div>
                      {routine.recentRuns.map((run) => (
                        <div
                          key={run.id}
                          className="rounded px-2.5 py-1.5 font-mono-tech text-[11px] space-y-0.5"
                          style={{
                            backgroundColor: 'var(--bg-surface)',
                            border: '1px solid var(--border-subtle)',
                          }}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span style={{ color: 'var(--text-secondary)' }}>
                              #{run.id} · {formatTimeHms(run.startedAt)} · 耗时{' '}
                              {run.endedAt ? formatDurationMs(run.endedAt - run.startedAt) : '进行中'}
                            </span>
                            <span
                              style={{
                                color:
                                  run.result === 'error' || run.result === 'timeout'
                                    ? 'var(--status-error)'
                                    : 'var(--status-working)',
                              }}
                            >
                              result={run.result}
                              {run.exitCode !== undefined ? ` (exit ${run.exitCode})` : ''}
                            </span>
                          </div>
                          <div
                            className="ellipsis-line"
                            style={{ color: 'var(--text-primary)' }}
                            title={run.outputTail}
                          >
                            {run.outputTail}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </section>

      <section
        className="rounded-lg overflow-hidden"
        style={{
          backgroundColor: 'var(--bg-surface)',
          border: '1px solid var(--border-subtle)',
        }}
      >
        <div
          className="px-3.5 py-2 flex items-center justify-between"
          style={{
            backgroundColor: 'var(--bg-surface-subtle)',
            borderBottom: '1px solid var(--border-subtle)',
          }}
        >
          <span className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
            近期唤醒队列（gw_pending_wakes + bot_wakes）
          </span>
          <span className="font-mono-tech text-[11px]" style={{ color: 'var(--text-muted)' }}>
            最近 {liveSession.recentWakes.length} 条
          </span>
        </div>

        <div className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
          {liveSession.recentWakes.length === 0 ? (
            <div className="px-3.5 py-3 text-xs" style={{ color: 'var(--text-muted)' }}>
              暂无近期唤醒记录。
            </div>
          ) : (
            liveSession.recentWakes.map((wake) => (
              <div
                key={wake.id}
                className="px-3.5 py-2 flex items-center justify-between gap-2 text-xs"
                style={{
                  backgroundColor: wake.pendingDelivery ? 'var(--status-waiting-bg)' : 'transparent',
                  borderColor: 'var(--border-subtle)',
                }}
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="font-mono-tech text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      {formatTimeHms(wake.at)}
                    </span>
                    {wake.pendingDelivery && (
                      <span
                        className="rounded px-1.5 py-0.5 text-[10px] font-semibold"
                        style={{ backgroundColor: 'var(--status-waiting)', color: '#FFFFFF' }}
                      >
                        待投递
                      </span>
                    )}
                    <span
                      className="font-mono-tech rounded px-1.5 py-0.5 text-[10px]"
                      style={{
                        backgroundColor: 'var(--accent-subtle)',
                        color: 'var(--accent-primary)',
                      }}
                    >
                      {wake.reason}
                    </span>
                    {wake.place && (
                      <span
                        className="font-mono-tech text-[11px] ellipsis-line max-w-[200px]"
                        style={{ color: 'var(--text-secondary)' }}
                      >
                        {wake.place}
                      </span>
                    )}
                  </div>
                  <div
                    className="ellipsis-line"
                    style={{ color: 'var(--text-primary)' }}
                    title={wake.summaryText}
                  >
                    {wake.summaryText}
                  </div>
                </div>

                {wake.traceId && (
                  <button
                    type="button"
                    onClick={() => onJumpToTrace(wake.traceId!)}
                    className="shrink-0 inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-mono-tech cursor-pointer"
                    style={{
                      backgroundColor: 'var(--bg-surface-subtle)',
                      border: '1px solid var(--border-default)',
                      color: 'var(--accent-primary)',
                    }}
                  >
                    Trace
                    <ExternalLink size={11} />
                  </button>
                )}
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  );
}

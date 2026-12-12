import { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  Cpu,
  FileText,
  Loader2,
  MessageSquareText,
  Search,
  X,
} from 'lucide-react';
import { flattenSubagentNodes, matchesConversationEntry } from '../../utils/subagentTree';
import { potsAdapter } from '../../services/potsAdapter';
import type {
  ConversationEntryFilterKind,
  SubagentSessionDetail,
  SubagentTaskNode,
} from '../../types/pots';
import {
  formatDateTimeFull,
  formatDateTimeShort,
  formatDurationMs,
  formatEdgeAgeShort,
  formatErrorMessage,
  formatTokensCompact,
  formatUsd,
  getSubagentStatusMeta,
} from '../../utils/format';
import { CopyButton } from '../common/CopyButton';
import { CostSourceBadge, SubagentStatusBadge } from '../common/StatusBadge';
import { ConversationEntryCard } from './ConversationEntryCard';
import { TraceWaterfallPanel } from './TraceWaterfallPanel';

interface SubagentSessionPanelProps {
  readonly botId: string;
  readonly subagentTree: readonly SubagentTaskNode[];
  readonly selectedChildId: string | null;
  readonly cameFromLiveTab: boolean;
  readonly onSelectChildId: (childId: string) => void;
  readonly onReturnToMainConversation: () => void;
  readonly onReturnToLiveTab: () => void;
}

const FILTER_OPTIONS: readonly {
  readonly key: ConversationEntryFilterKind;
  readonly label: string;
}[] = [
  { key: 'all', label: '全部' },
  { key: 'user', label: '用户输入' },
  { key: 'thinking', label: '思考' },
  { key: 'tool', label: '工具调用' },
  { key: 'system', label: '系统/唤醒' },
  { key: 'error', label: '报错' },
];

export function SubagentSessionPanel({
  botId,
  subagentTree,
  selectedChildId,
  cameFromLiveTab,
  onSelectChildId,
  onReturnToMainConversation,
  onReturnToLiveTab,
}: SubagentSessionPanelProps) {
  const flatNodes = useMemo(() => flattenSubagentNodes(subagentTree), [subagentTree]);
  const effectiveChildId = useMemo(() => {
    if (selectedChildId && flatNodes.some((n) => n.childId === selectedChildId)) {
      return selectedChildId;
    }
    return flatNodes[0]?.childId ?? null;
  }, [flatNodes, selectedChildId]);

  const [detail, setDetail] = useState<SubagentSessionDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [innerMode, setInnerMode] = useState<'entries' | 'traces'>('entries');
  const [filterKind, setFilterKind] = useState<ConversationEntryFilterKind>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [briefExpanded, setBriefExpanded] = useState(true);
  const [expandedThinkingIds, setExpandedThinkingIds] = useState<ReadonlySet<number>>(new Set());
  const [expandedToolOutputKeys, setExpandedToolOutputKeys] = useState<ReadonlySet<string>>(
    new Set(),
  );

  useEffect(() => {
    if (!effectiveChildId) {
      setDetail(null);
      setLoadError(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    void potsAdapter
      .getSubagentSessionDetail(botId, effectiveChildId)
      .then((res) => {
        if (cancelled) return;
        setDetail(res);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setLoadError(formatErrorMessage(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [botId, effectiveChildId]);

  const filterCounts = useMemo(() => {
    const entries = detail?.entries ?? [];
    const counts: Record<ConversationEntryFilterKind, number> = {
      all: entries.length,
      user: 0,
      thinking: 0,
      tool: 0,
      system: 0,
      error: 0,
    };
    for (const entry of entries) {
      for (const cat of entry.filterCategories) {
        counts[cat] += 1;
      }
    }
    return counts;
  }, [detail]);

  const filteredEntries = useMemo(() => {
    const entries = detail?.entries ?? [];
    return entries.filter((entry) => matchesConversationEntry(entry, filterKind, searchQuery));
  }, [detail, filterKind, searchQuery]);

  const toggleThinking = (id: number) => {
    setExpandedThinkingIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleToolOutput = (key: string) => {
    setExpandedToolOutputKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  if (flatNodes.length === 0) {
    return (
      <div
        className="rounded-lg p-6 text-center text-xs space-y-2"
        style={{
          backgroundColor: 'var(--bg-surface)',
          border: '1px solid var(--border-subtle)',
          color: 'var(--text-muted)',
        }}
      >
        <Cpu size={18} className="mx-auto opacity-60" />
        <div>该 Bot 当前暂无活跃或历史子 Agent 记录。</div>
      </div>
    );
  }

  const activeNode = detail?.node;
  const activeStatusMeta = activeNode ? getSubagentStatusMeta(activeNode.status) : null;

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2 flex-wrap min-w-0">
          {cameFromLiveTab && (
            <button
              type="button"
              onClick={onReturnToLiveTab}
              className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium cursor-pointer transition-colors hover:opacity-85 shrink-0"
              style={{
                backgroundColor: 'var(--accent-subtle)',
                border: '1px solid var(--accent-primary)',
                color: 'var(--accent-primary)',
              }}
            >
              <ArrowLeft size={13} />
              返回实时 Session
            </button>
          )}

          {detail && (
            <nav
              aria-label="子 Agent 祖先路径"
              className="flex items-center gap-1 flex-wrap text-xs font-mono-tech min-w-0"
            >
              {detail.ancestryBreadcrumbs.map((crumb, idx) => {
                const isLast = idx === detail.ancestryBreadcrumbs.length - 1;
                return (
                  <span key={`${crumb.conversationId}-${idx}`} className="inline-flex items-center gap-1 min-w-0">
                    {idx > 0 && (
                      <span style={{ color: 'var(--text-muted)' }}>/</span>
                    )}
                    {isLast ? (
                      <span
                        className="font-semibold px-1.5 py-0.5 rounded max-w-[260px] ellipsis-line"
                        style={{
                          backgroundColor: 'var(--bg-surface-subtle)',
                          color: 'var(--text-primary)',
                        }}
                        title={`${crumb.label} (conv #${crumb.conversationId})`}
                      >
                        {crumb.label} (conv #{crumb.conversationId})
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          if (!crumb.childId) {
                            onReturnToMainConversation();
                          } else {
                            onSelectChildId(crumb.childId);
                          }
                        }}
                        className="px-1.5 py-0.5 rounded cursor-pointer hover:underline max-w-[180px] ellipsis-line"
                        style={{ color: 'var(--accent-primary)' }}
                        title={crumb.label}
                      >
                        {crumb.label}
                      </button>
                    )}
                  </span>
                );
              })}
            </nav>
          )}
        </div>

        <label className="inline-flex items-center gap-1.5 text-[11px] shrink-0">
          <span style={{ color: 'var(--text-muted)' }}>切换子 Agent:</span>
          <select
            value={effectiveChildId ?? ''}
            onChange={(e) => onSelectChildId(e.target.value)}
            className="rounded-md px-2 py-1 text-xs font-mono-tech outline-none max-w-[240px]"
            style={{
              backgroundColor: 'var(--bg-surface)',
              border: '1px solid var(--border-default)',
              color: 'var(--text-primary)',
            }}
            aria-label="快速切换子 Agent"
          >
            {flatNodes.map((node) => {
              const indent = node.depth > 0 ? `${'  '.repeat(node.depth)}└─ ` : '';
              const statusLabel = getSubagentStatusMeta(node.status).label;
              return (
                <option key={node.childId} value={node.childId}>
                  {`${indent}${node.childId} [${statusLabel}] ${node.title}`}
                </option>
              );
            })}
          </select>
        </label>
      </div>

      {loading && !detail && (
        <div
          className="rounded-lg p-6 flex items-center justify-center gap-2 text-xs"
          style={{
            backgroundColor: 'var(--bg-surface)',
            border: '1px solid var(--border-subtle)',
            color: 'var(--text-muted)',
          }}
        >
          <Loader2 size={14} className="animate-spin" />
          正在读取子 Agent 独立会话与追踪明细...
        </div>
      )}

      {loadError && (
        <div
          className="rounded-lg p-3 text-xs flex items-center gap-2"
          style={{
            backgroundColor: 'var(--status-error-bg)',
            border: '1px solid var(--status-error)',
            color: 'var(--status-error)',
          }}
        >
          <AlertTriangle size={14} className="shrink-0" />
          <span>加载子 Agent 详情失败：{loadError}</span>
        </div>
      )}

      {detail && activeNode && activeStatusMeta && (
        <>
          <section
            className="rounded-lg p-3.5 space-y-2.5 text-xs"
            style={{
              backgroundColor: 'var(--bg-surface)',
              border: '1px solid var(--border-subtle)',
            }}
          >
            <div className="flex items-start justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-1.5 flex-wrap min-w-0">
                <span
                  className="font-mono-tech text-[11px] font-semibold px-1.5 py-0.5 rounded"
                  style={{
                    backgroundColor: activeStatusMeta.bgVar,
                    color: activeStatusMeta.colorVar,
                  }}
                >
                  {activeNode.childId}
                </span>
                <h3
                  className="m-0 text-xs font-semibold"
                  style={{ color: 'var(--text-primary)' }}
                >
                  {activeNode.title}
                </h3>
                <SubagentStatusBadge status={activeNode.status} />
                {activeNode.background && (
                  <span
                    className="font-mono-tech text-[10px] px-1.5 py-0.5 rounded"
                    style={{
                      backgroundColor: 'var(--bg-surface-subtle)',
                      border: '1px solid var(--border-subtle)',
                      color: 'var(--text-secondary)',
                    }}
                  >
                    background
                  </span>
                )}
                {activeNode.abortRequested && (
                  <span
                    className="font-mono-tech text-[10px] px-1.5 py-0.5 rounded font-semibold"
                    style={{
                      backgroundColor: 'var(--status-waiting-bg)',
                      color: 'var(--status-waiting)',
                    }}
                  >
                    abort_requested
                  </span>
                )}
                {activeNode.routine && (
                  <span
                    className="font-mono-tech text-[10px] px-1.5 py-0.5 rounded"
                    style={{
                      backgroundColor: 'var(--accent-subtle)',
                      color: 'var(--accent-primary)',
                    }}
                  >
                    routine:{activeNode.routine}
                  </span>
                )}
              </div>

              <div
                className="inline-flex items-center gap-1.5 font-mono-tech text-[11px] shrink-0"
                style={{ color: 'var(--text-secondary)' }}
              >
                <span>
                  {formatTokensCompact(activeNode.tokenUsage.totalTokens)} tok ·{' '}
                  {formatUsd(activeNode.tokenUsage.costUsd)}
                </span>
                <CostSourceBadge costSource={activeNode.tokenUsage.costSource} />
              </div>
            </div>

            <div
              className="grid grid-cols-2 md:grid-cols-3 gap-x-3 gap-y-1.5 font-mono-tech text-[11px] pt-1"
              style={{
                color: 'var(--text-secondary)',
                borderTop: '1px solid var(--border-subtle)',
              }}
            >
              <span>conv: #{activeNode.conversationId} (owner #{activeNode.ownerConversationId})</span>
              <span>
                task: #{activeNode.taskId ?? '-'} (owner #{activeNode.ownerTaskId ?? '-'})
              </span>
              <span>kind: {activeNode.kind}</span>
              <span className="ellipsis-line" title={activeNode.model}>
                model: {activeNode.model} ({activeNode.thinking})
              </span>
              <span title={`开始时间：${formatDateTimeFull(activeNode.startedAt)}`}>
                耗时: {formatDurationMs(activeNode.durationMs)} ({formatDateTimeShort(activeNode.startedAt)})
              </span>
              {(() => {
                const activityTs =
                  activeNode.stoppedAt ?? activeNode.endedAt ?? activeNode.lastActivityAt;
                const activityLabel = activeNode.isActive
                  ? '最近活动'
                  : activeNode.stoppedAt !== undefined
                    ? '停止时间'
                    : '结束时间';
                return (
                  <span title={`${activityLabel}：${formatDateTimeFull(activityTs)}`}>
                    {activityLabel}: {formatEdgeAgeShort(activityTs)} ({formatDateTimeShort(activityTs)})
                  </span>
                );
              })()}
              <span className="ellipsis-line" title={activeNode.place ?? '-'}>
                place: {activeNode.place ?? '-'}
              </span>
            </div>

            <div
              className="flex flex-wrap items-center gap-2 font-mono-tech text-[10px] rounded px-2.5 py-1.5"
              style={{
                backgroundColor: 'var(--bg-surface-subtle)',
                color: 'var(--text-secondary)',
              }}
            >
              <span>in {formatTokensCompact(activeNode.tokenUsage.totalInputTokens)}</span>
              <span>·</span>
              <span style={{ color: 'var(--status-working)' }}>
                cacheRead {formatTokensCompact(activeNode.tokenUsage.cacheReadTokens)}
              </span>
              <span>·</span>
              <span>cacheWrite {formatTokensCompact(activeNode.tokenUsage.cacheWriteTokens)}</span>
              <span>·</span>
              <span>out {formatTokensCompact(activeNode.tokenUsage.outputTokens)}</span>
              <span>·</span>
              <span>{activeNode.tokenUsage.requestsCount} 次请求</span>
              <span>·</span>
              <span>{activeNode.tokenUsage.toolCallsCount} 次工具调用</span>
            </div>
          </section>

          <div className="grid grid-cols-1 gap-2.5">
            <section
              className="rounded-lg overflow-hidden"
              style={{
                backgroundColor: 'var(--bg-surface)',
                border: '1px solid var(--border-subtle)',
              }}
            >
              <div
                className="px-3 py-1.5 flex items-center justify-between gap-2"
                style={{
                  backgroundColor: 'var(--bg-surface-subtle)',
                  borderBottom: briefExpanded ? '1px solid var(--border-subtle)' : 'none',
                }}
              >
                <button
                  type="button"
                  onClick={() => setBriefExpanded((prev) => !prev)}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold cursor-pointer"
                  style={{ color: 'var(--text-primary)' }}
                  aria-expanded={briefExpanded}
                >
                  {briefExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                  <FileText size={13} style={{ color: 'var(--accent-primary)' }} />
                  完整任务指令（brief）
                </button>
                <CopyButton text={activeNode.brief} label="复制指令" compact />
              </div>
              {briefExpanded && (
                <pre
                  className="m-0 p-3 font-sans text-xs leading-5 whitespace-pre-wrap break-words"
                  style={{ color: 'var(--text-primary)' }}
                >
                  {activeNode.brief}
                </pre>
              )}
            </section>

            {activeNode.errorText && (
              <section
                className="rounded-lg p-3 space-y-1.5"
                style={{
                  backgroundColor: 'var(--status-error-bg)',
                  border: '1px solid var(--status-error)',
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <span
                    className="inline-flex items-center gap-1.5 text-xs font-semibold"
                    style={{ color: 'var(--status-error)' }}
                  >
                    <AlertTriangle size={13} />
                    失败报错栈（error）
                  </span>
                  <CopyButton text={activeNode.errorText} label="复制报错" compact />
                </div>
                <pre
                  className="m-0 font-mono-tech text-[11px] leading-5 whitespace-pre-wrap break-words"
                  style={{ color: 'var(--status-error)' }}
                >
                  {activeNode.errorText}
                </pre>
              </section>
            )}

            {activeNode.resultText && !activeNode.errorText && (
              <section
                className="rounded-lg p-3 space-y-1.5"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  border: '1px solid var(--border-subtle)',
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                    最终返回结果（result）
                  </span>
                  <CopyButton text={activeNode.resultText} label="复制结果" compact />
                </div>
                <pre
                  className="m-0 font-sans text-xs leading-5 whitespace-pre-wrap break-words"
                  style={{ color: 'var(--text-primary)' }}
                >
                  {activeNode.resultText}
                </pre>
              </section>
            )}
          </div>

          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div
              className="inline-flex rounded-lg p-0.5"
              style={{
                backgroundColor: 'var(--bg-surface-subtle)',
                border: '1px solid var(--border-subtle)',
              }}
              role="tablist"
              aria-label="子 Agent 内部检视模式"
            >
              <button
                type="button"
                role="tab"
                aria-selected={innerMode === 'entries'}
                onClick={() => setInnerMode('entries')}
                className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium cursor-pointer"
                style={{
                  backgroundColor: innerMode === 'entries' ? 'var(--bg-surface)' : 'transparent',
                  color: innerMode === 'entries' ? 'var(--accent-primary)' : 'var(--text-secondary)',
                  boxShadow: innerMode === 'entries' ? 'var(--shadow-sm)' : 'none',
                }}
              >
                <MessageSquareText size={12} />
                独立会话流（pi_entries · {detail.entries.length} 条）
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={innerMode === 'traces'}
                onClick={() => setInnerMode('traces')}
                className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium cursor-pointer"
                style={{
                  backgroundColor: innerMode === 'traces' ? 'var(--bg-surface)' : 'transparent',
                  color: innerMode === 'traces' ? 'var(--accent-primary)' : 'var(--text-secondary)',
                  boxShadow: innerMode === 'traces' ? 'var(--shadow-sm)' : 'none',
                }}
              >
                <Activity size={12} />
                关联执行追踪（gw_spans · {detail.traces.length} 条）
              </button>
            </div>
          </div>

          {innerMode === 'entries' ? (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-1 flex-wrap">
                  {FILTER_OPTIONS.map((opt) => {
                    const active = filterKind === opt.key;
                    return (
                      <button
                        key={opt.key}
                        type="button"
                        onClick={() => setFilterKind(opt.key)}
                        className="rounded-full px-2 py-0.5 text-[11px] font-medium cursor-pointer transition-colors"
                        style={{
                          backgroundColor: active ? 'var(--accent-subtle)' : 'var(--bg-surface)',
                          border: active
                            ? '1px solid var(--accent-primary)'
                            : '1px solid var(--border-subtle)',
                          color: active ? 'var(--accent-primary)' : 'var(--text-secondary)',
                        }}
                      >
                        {opt.label} ({filterCounts[opt.key]})
                      </button>
                    );
                  })}
                </div>

                <div className="relative min-w-[180px] flex-1 max-w-[260px]">
                  <Search
                    size={12}
                    className="absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                    style={{ color: 'var(--text-muted)' }}
                  />
                  <input
                    type="search"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="检索思考、工具名、入参或输出..."
                    className="w-full rounded-md pl-7 pr-7 py-1 text-xs outline-none"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      border: '1px solid var(--border-default)',
                      color: 'var(--text-primary)',
                    }}
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={() => setSearchQuery('')}
                      className="absolute right-2 top-1/2 -translate-y-1/2 cursor-pointer"
                      style={{ color: 'var(--text-muted)' }}
                      aria-label="清空搜索"
                    >
                      <X size={12} />
                    </button>
                  )}
                </div>
              </div>

              {filteredEntries.length === 0 ? (
                <div
                  className="rounded-lg p-5 text-center text-xs"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    border: '1px solid var(--border-subtle)',
                    color: 'var(--text-muted)',
                  }}
                >
                  当前筛选条件下无匹配的子 Agent 会话条目。
                </div>
              ) : (
                <div className="space-y-2.5">
                  {filteredEntries.map((entry) => (
                    <ConversationEntryCard
                      key={entry.id}
                      entry={entry}
                      thinkingExpanded={expandedThinkingIds.has(entry.id)}
                      onToggleThinking={toggleThinking}
                      expandedToolOutputKeys={expandedToolOutputKeys}
                      onToggleToolOutput={toggleToolOutput}
                    />
                  ))}
                </div>
              )}
            </div>
          ) : (
            <TraceWaterfallPanel
              traces={detail.traces}
              emptyText="该子 Agent 暂无关联的 gw_spans 追踪记录。"
            />
          )}
        </>
      )}
    </div>
  );
}

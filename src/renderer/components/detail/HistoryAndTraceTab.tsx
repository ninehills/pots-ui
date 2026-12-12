import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  BookOpen,
  ChevronDown,
  ChevronRight,
  Cpu,
  Layers,
  Loader2,
  Search,
  X,
} from 'lucide-react';
import { countSubagentNodes } from '../../data/deepSessions';
import { potsAdapter } from '../../services/potsAdapter';
import type {
  ConversationEntryDetail,
  ConversationEntryFilterKind,
  ConversationHistory,
  ConversationPageDetail,
  SpanTrace,
  SubagentFocusIntent,
  SubagentTaskNode,
  SubmissionQueueItem,
  TraceFocusIntent,
  TraceReturnContext,
} from '../../types/pots';
import {
  formatDateTimeShort,
  formatErrorMessage,
  formatNumber,
  formatTokensCompact,
  formatUsd,
  getSubmissionUiStatusMeta,
} from '../../utils/format';
import { CopyButton } from '../common/CopyButton';
import { ConversationEntryCard } from './ConversationEntryCard';
import { SubagentSessionPanel } from './SubagentSessionPanel';
import { TraceWaterfallPanel } from './TraceWaterfallPanel';

interface HistoryAndTraceTabProps {
  readonly botId: string;
  readonly history: ConversationHistory;
  readonly traces: readonly SpanTrace[];
  readonly subagentTree: readonly SubagentTaskNode[];
  readonly submissions: readonly SubmissionQueueItem[];
  readonly traceFocusIntent: TraceFocusIntent | null;
  readonly traceReturnContext: TraceReturnContext | null;
  readonly subagentFocusIntent: SubagentFocusIntent | null;
  readonly subagentCameFromLive: boolean;
  readonly onConsumeTraceFocusIntent: (seq: number) => void;
  readonly onConsumeSubagentFocusIntent: (seq: number) => void;
  readonly onReturnFromTrace: () => void;
  readonly onReturnFromSubagentToLive: () => void;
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

const SEARCH_DEBOUNCE_MS = 180;

type FilterCountMap = Record<ConversationEntryFilterKind, number>;

function pickDefaultPageIndex(
  pages: readonly { readonly pageIndex: number; readonly isCurrent: boolean }[],
): number | undefined {
  const current = pages.find((page) => page.isCurrent);
  if (current) return current.pageIndex;
  return [...pages].sort((a, b) => b.pageIndex - a.pageIndex)[0]?.pageIndex;
}

function computeEntryCategoryCounts(entries: readonly ConversationEntryDetail[]): FilterCountMap {
  const counts: FilterCountMap = {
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
}

export function HistoryAndTraceTab({
  botId,
  history,
  traces,
  subagentTree,
  submissions,
  traceFocusIntent,
  traceReturnContext,
  subagentFocusIntent,
  subagentCameFromLive,
  onConsumeTraceFocusIntent,
  onConsumeSubagentFocusIntent,
  onReturnFromTrace,
  onReturnFromSubagentToLive,
}: HistoryAndTraceTabProps) {
  const botConversationKey = `${botId}:${history.rootConversationId}`;

  const [subMode, setSubMode] = useState<'history' | 'subagents' | 'trace'>(() =>
    subagentFocusIntent ? 'subagents' : traceFocusIntent ? 'trace' : 'history',
  );
  const [pageSelection, setPageSelection] = useState<{
    readonly botKey: string;
    readonly pageIndex: number | undefined;
  }>(() => ({
    botKey: botConversationKey,
    pageIndex: pickDefaultPageIndex(history.pages),
  }));
  const [pageDetail, setPageDetail] = useState<ConversationPageDetail | null>(null);
  const [baselineCountsByPage, setBaselineCountsByPage] = useState<
    Readonly<Record<string, FilterCountMap>>
  >({});
  const [pageLoading, setPageLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [pageError, setPageError] = useState<string | null>(null);

  const [filterKind, setFilterKind] = useState<ConversationEntryFilterKind>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState('');
  const [handoffPanelOpen, setHandoffPanelOpen] = useState(true);
  const [notesFullOpen, setNotesFullOpen] = useState(false);
  const [expandedThinkingIds, setExpandedThinkingIds] = useState<ReadonlySet<number>>(new Set());
  const [expandedToolOutputKeys, setExpandedToolOutputKeys] = useState<ReadonlySet<string>>(
    new Set(),
  );
  const initializedPageKeyRef = useRef<string | null>(null);
  const prevBotKeyRef = useRef<string>(botConversationKey);

  const selectedPageIdx =
    pageSelection.botKey === botConversationKey
      ? pageSelection.pageIndex
      : pickDefaultPageIndex(history.pages);
  const activeQueryKey = `${botConversationKey}:${selectedPageIdx ?? 'current'}:${filterKind}:${debouncedSearchQuery}`;
  const activeQueryKeyRef = useRef<string>(activeQueryKey);
  activeQueryKeyRef.current = activeQueryKey;

  const [selectedSubagentId, setSelectedSubagentId] = useState<string | null>(
    subagentFocusIntent?.childId ?? null,
  );

  const [selectedTraceId, setSelectedTraceId] = useState<string>(
    (traceFocusIntent ? traces.find((t) => t.traceId === traceFocusIntent.traceId)?.traceId : undefined) ??
      traces[0]?.traceId ??
      '',
  );

  const totalSubagents = useMemo(() => countSubagentNodes(subagentTree), [subagentTree]);

  useEffect(() => {
    if (prevBotKeyRef.current === botConversationKey) return;
    prevBotKeyRef.current = botConversationKey;
    setPageSelection({
      botKey: botConversationKey,
      pageIndex: pickDefaultPageIndex(history.pages),
    });
    setFilterKind('all');
    setSearchQuery('');
    setDebouncedSearchQuery('');
    setPageDetail(null);
    setBaselineCountsByPage({});
    setPageError(null);
    initializedPageKeyRef.current = null;
  }, [botConversationKey, history.pages]);

  useEffect(() => {
    const trimmed = searchQuery.trim();
    if (trimmed === '') {
      setDebouncedSearchQuery('');
      return;
    }
    const timer = window.setTimeout(() => {
      setDebouncedSearchQuery(trimmed);
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [searchQuery]);

  useEffect(() => {
    let cancelled = false;
    setPageLoading(true);
    setPageError(null);
    void potsAdapter
      .getConversationPageDetail(botId, {
        conversationId: history.rootConversationId,
        pageIndex: selectedPageIdx,
        filterKind,
        searchQuery: debouncedSearchQuery || undefined,
      })
      .then((res) => {
        if (cancelled) return;
        setPageDetail(res);
        const pageKey = `${botId}:${res.activePage.pageIndex}`;
        if (filterKind === 'all' && debouncedSearchQuery === '' && res.nextCursor === undefined) {
          const fullCounts = computeEntryCategoryCounts(res.entries);
          setBaselineCountsByPage((prev) => ({
            ...prev,
            [pageKey]: fullCounts,
          }));
        }
        if (initializedPageKeyRef.current !== pageKey) {
          initializedPageKeyRef.current = pageKey;
          const firstThinking = res.entries.find((e) => Boolean(e.thinkingText));
          if (firstThinking) {
            setExpandedThinkingIds((prev) => (prev.size > 0 ? prev : new Set([firstThinking.id])));
          }
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setPageError(formatErrorMessage(err));
      })
      .finally(() => {
        if (!cancelled) setPageLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [botId, history.rootConversationId, selectedPageIdx, filterKind, debouncedSearchQuery]);

  useEffect(() => {
    if (!traceFocusIntent || traces.length === 0) return;
    const target = traces.find((t) => t.traceId === traceFocusIntent.traceId) ?? traces[0];
    if (target) {
      setSubMode('trace');
      setSelectedTraceId(target.traceId);
    }
    onConsumeTraceFocusIntent(traceFocusIntent.intentSeq);
  }, [traceFocusIntent, traces, onConsumeTraceFocusIntent]);

  useEffect(() => {
    if (!subagentFocusIntent) return;
    setSubMode('subagents');
    setSelectedSubagentId(subagentFocusIntent.childId);
    onConsumeSubagentFocusIntent(subagentFocusIntent.intentSeq);
  }, [subagentFocusIntent, onConsumeSubagentFocusIntent]);

  useEffect(() => {
    if (traces.length === 0) return;
    if (!traces.some((t) => t.traceId === selectedTraceId)) {
      setSelectedTraceId(traces[0].traceId);
    }
  }, [traces, selectedTraceId]);

  const sortedPages = useMemo(
    () => (pageDetail ? [...pageDetail.pages].sort((a, b) => b.pageIndex - a.pageIndex) : []),
    [pageDetail],
  );

  const visibleEntries = pageDetail?.entries ?? [];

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

  const handleLoadMoreEntries = async () => {
    if (!pageDetail || pageDetail.nextCursor === undefined || loadingMore) return;
    const requestQueryKey = activeQueryKeyRef.current;
    setLoadingMore(true);
    try {
      const more = await potsAdapter.getConversationPageDetail(botId, {
        conversationId: history.rootConversationId,
        pageIndex: pageDetail.activePage.pageIndex,
        filterKind,
        searchQuery: debouncedSearchQuery || undefined,
        cursor: pageDetail.nextCursor,
      });
      if (activeQueryKeyRef.current !== requestQueryKey) {
        return;
      }
      const mergedEntries = (() => {
        if (pageDetail.activePage.pageIndex !== more.activePage.pageIndex) {
          return more.entries;
        }
        const existingIds = new Set(pageDetail.entries.map((entry) => entry.id));
        return [
          ...pageDetail.entries,
          ...more.entries.filter((entry) => !existingIds.has(entry.id)),
        ];
      })();
      setPageDetail({
        ...more,
        entries: mergedEntries,
      });
      if (filterKind === 'all' && debouncedSearchQuery === '' && more.nextCursor === undefined) {
        const pageKey = `${botId}:${more.activePage.pageIndex}`;
        setBaselineCountsByPage((countsPrev) => ({
          ...countsPrev,
          [pageKey]: computeEntryCategoryCounts(mergedEntries),
        }));
      }
    } catch (err: unknown) {
      if (activeQueryKeyRef.current === requestQueryKey) {
        setPageError(formatErrorMessage(err));
      }
    } finally {
      setLoadingMore(false);
    }
  };

  const activePageMeta = pageDetail?.activePage;
  const activePageKey = activePageMeta ? `${botId}:${activePageMeta.pageIndex}` : '';
  const baselineCounts = baselineCountsByPage[activePageKey];
  const hasSearchQuery = debouncedSearchQuery.length > 0;

  const getFilterBadgeCount = (key: ConversationEntryFilterKind): number | undefined => {
    if (!pageDetail || !activePageMeta) return undefined;
    if (key === 'all') {
      if (!hasSearchQuery) return activePageMeta.entryCount;
      return filterKind === 'all' ? pageDetail.totalMatchedEntries : undefined;
    }
    if (filterKind === key) {
      return pageDetail.totalMatchedEntries;
    }
    if (!hasSearchQuery && baselineCounts) {
      return baselineCounts[key];
    }
    return undefined;
  };
  const pageSubmissions =
    pageDetail && pageDetail.submissions.length > 0 ? pageDetail.submissions : submissions;
  const notesDisplayText = activePageMeta?.isCurrent
    ? pageDetail?.currentNotesMd || activePageMeta.handoffNotesMd || ''
    : activePageMeta?.handoffNotesMd || '';

  return (
    <div className="space-y-4">
      {traceReturnContext && subMode === 'trace' && (
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={onReturnFromTrace}
            className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium cursor-pointer transition-colors hover:opacity-85"
            style={{
              backgroundColor: 'var(--accent-subtle)',
              border: '1px solid var(--accent-primary)',
              color: 'var(--accent-primary)',
            }}
          >
            <ArrowLeft size={13} />
            {traceReturnContext.sourceBotId === botId
              ? `返回${traceReturnContext.sourceTab === 'live' ? '实时 Session' : '消息与事件流'}`
              : `返回 ${traceReturnContext.sourceBotName} ${traceReturnContext.sourceTab === 'live' ? '实时 Session' : '消息流'}`}
          </button>
        </div>
      )}

      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div
          className="inline-flex rounded-lg p-0.5 flex-wrap"
          style={{
            backgroundColor: 'var(--bg-surface-subtle)',
            border: '1px solid var(--border-subtle)',
          }}
          role="tablist"
          aria-label="会话与追踪子视图"
        >
          <button
            type="button"
            role="tab"
            aria-selected={subMode === 'history'}
            onClick={() => setSubMode('history')}
            className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium cursor-pointer"
            style={{
              backgroundColor: subMode === 'history' ? 'var(--bg-surface)' : 'transparent',
              color: subMode === 'history' ? 'var(--accent-primary)' : 'var(--text-secondary)',
              boxShadow: subMode === 'history' ? 'var(--shadow-sm)' : 'none',
            }}
          >
            <BookOpen size={13} />
            主会话与分页
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subMode === 'subagents'}
            onClick={() => setSubMode('subagents')}
            className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium cursor-pointer"
            style={{
              backgroundColor: subMode === 'subagents' ? 'var(--bg-surface)' : 'transparent',
              color: subMode === 'subagents' ? 'var(--accent-primary)' : 'var(--text-secondary)',
              boxShadow: subMode === 'subagents' ? 'var(--shadow-sm)' : 'none',
            }}
          >
            <Cpu size={13} />
            子 Agent 会话 ({totalSubagents})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subMode === 'trace'}
            onClick={() => setSubMode('trace')}
            className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium cursor-pointer"
            style={{
              backgroundColor: subMode === 'trace' ? 'var(--bg-surface)' : 'transparent',
              color: subMode === 'trace' ? 'var(--accent-primary)' : 'var(--text-secondary)',
              boxShadow: subMode === 'trace' ? 'var(--shadow-sm)' : 'none',
            }}
          >
            <Activity size={13} />
            7 日 gw_spans 追踪 ({traces.length})
          </button>
        </div>

        <span className="font-mono-tech text-[11px]" style={{ color: 'var(--text-muted)' }}>
          主会话 ID #{history.rootConversationId}
        </span>
      </div>

      {subMode === 'history' && (
        <div className="space-y-3">
          {pageLoading && !pageDetail && (
            <div
              className="rounded-lg p-6 flex items-center justify-center gap-2 text-xs"
              style={{
                backgroundColor: 'var(--bg-surface)',
                border: '1px solid var(--border-subtle)',
                color: 'var(--text-muted)',
              }}
            >
              <Loader2 size={14} className="animate-spin" />
              正在按需读取主会话分页与工具调用明细...
            </div>
          )}

          {pageError && (
            <div
              className="rounded-lg p-3 text-xs flex items-center gap-2"
              style={{
                backgroundColor: 'var(--status-error-bg)',
                border: '1px solid var(--status-error)',
                color: 'var(--status-error)',
              }}
            >
              <AlertTriangle size={14} className="shrink-0" />
              <span>加载分页详情失败：{pageError}</span>
            </div>
          )}

          {pageDetail && activePageMeta && (
            <>
              <div className="flex flex-wrap gap-2">
                {sortedPages.map((page) => {
                  const active = page.pageIndex === activePageMeta.pageIndex;
                  const pageTokens = page.totalInputTokens + page.outputTokens;
                  return (
                    <button
                      key={page.pageIndex}
                      type="button"
                      onClick={() =>
                        setPageSelection({
                          botKey: botConversationKey,
                          pageIndex: page.pageIndex,
                        })
                      }
                      className="rounded-lg px-3 py-1.5 text-left text-xs cursor-pointer transition-colors"
                      style={{
                        backgroundColor: active ? 'var(--accent-subtle)' : 'var(--bg-surface)',
                        border: active
                          ? '1px solid var(--accent-primary)'
                          : '1px solid var(--border-subtle)',
                        color: active ? 'var(--accent-primary)' : 'var(--text-primary)',
                      }}
                    >
                      <div className="font-mono-tech font-semibold">
                        Page #{page.pageIndex} {page.isCurrent ? '（当前活跃页）' : '（已归档）'}
                      </div>
                      <div
                        className="text-[10px] font-mono-tech mt-0.5"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        {formatDateTimeShort(page.startedAt)} · {page.entryCount} 条 ·{' '}
                        {formatTokensCompact(pageTokens)} tok · notes {page.notesChars} 字
                      </div>
                    </button>
                  );
                })}
              </div>

              <section
                className="rounded-lg overflow-hidden"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  border: '1px solid var(--border-subtle)',
                }}
              >
                <button
                  type="button"
                  onClick={() => setHandoffPanelOpen((prev) => !prev)}
                  className="w-full px-3 py-2 flex items-center justify-between gap-2 text-xs font-semibold cursor-pointer"
                  style={{
                    backgroundColor: 'var(--bg-surface-subtle)',
                    borderBottom: handoffPanelOpen ? '1px solid var(--border-subtle)' : 'none',
                    color: 'var(--text-primary)',
                  }}
                  aria-expanded={handoffPanelOpen}
                >
                  <span className="inline-flex items-center gap-1.5">
                    {handoffPanelOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                    <Layers size={13} style={{ color: 'var(--accent-primary)' }} />
                    Turn Page 交接说明（notes.md）与提交队列（pi_submissions ·{' '}
                    {pageSubmissions.length}）
                  </span>
                  <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
                    {formatTokensCompact(pageDetail.contextWindow.usedTokens)} /{' '}
                    {formatTokensCompact(pageDetail.contextWindow.windowTokens)} ·{' '}
                    {formatUsd(activePageMeta.totalCostUsd)}
                  </span>
                </button>

                {handoffPanelOpen && (
                  <div className="p-3 grid grid-cols-1 lg:grid-cols-2 gap-3 text-xs">
                    <div
                      className="rounded-md p-2.5 space-y-2 min-w-0"
                      style={{
                        backgroundColor: 'var(--bg-surface-subtle)',
                        border: '1px solid var(--border-subtle)',
                      }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className="text-[11px] font-semibold"
                          style={{ color: 'var(--text-primary)' }}
                        >
                          {activePageMeta.isCurrent ? '当前页交接口信与 notes.md' : '历史页归档 notes.md'}
                        </span>
                        <div className="flex items-center gap-1.5">
                          {notesDisplayText && (
                            <>
                              <button
                                type="button"
                                onClick={() => setNotesFullOpen((prev) => !prev)}
                                className="text-[11px] font-medium cursor-pointer hover:underline"
                                style={{ color: 'var(--accent-primary)' }}
                              >
                                {notesFullOpen ? '收起 notes.md' : '展开 notes.md'}
                              </button>
                              <CopyButton text={notesDisplayText} label="复制" compact />
                            </>
                          )}
                        </div>
                      </div>

                      <div className="text-[11px] leading-5" style={{ color: 'var(--text-secondary)' }}>
                        {activePageMeta.handoffNote ?? '本页无 Turn Page 交接口信。'}
                      </div>

                      <div
                        className="font-mono-tech text-[10px]"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        上下文水位：{formatNumber(pageDetail.contextWindow.usedTokens)} /{' '}
                        {formatNumber(pageDetail.contextWindow.windowTokens)}（推荐翻页{' '}
                        {formatTokensCompact(pageDetail.contextWindow.turnPageRecommendedTokens)}）
                      </div>

                      {notesFullOpen && notesDisplayText && (
                        <pre
                          className="m-0 rounded p-2 font-mono-tech text-[11px] whitespace-pre-wrap break-words leading-5 max-h-[220px] overflow-y-auto"
                          style={{
                            backgroundColor: 'var(--bg-surface)',
                            border: '1px solid var(--border-subtle)',
                            color: 'var(--text-primary)',
                          }}
                        >
                          {notesDisplayText}
                        </pre>
                      )}
                    </div>

                    <div
                      className="rounded-md p-2.5 space-y-2 min-w-0"
                      style={{
                        backgroundColor: 'var(--bg-surface-subtle)',
                        border: '1px solid var(--border-subtle)',
                      }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className="text-[11px] font-semibold"
                          style={{ color: 'var(--text-primary)' }}
                        >
                          提交队列状态（pi_submissions）
                        </span>
                        <span
                          className="font-mono-tech text-[10px]"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          {pageSubmissions.length} 项
                        </span>
                      </div>

                      {pageSubmissions.length === 0 ? (
                        <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                          本页暂无提交队列记录。
                        </div>
                      ) : (
                        <div className="space-y-1.5 max-h-[168px] overflow-y-auto pr-0.5">
                          {pageSubmissions.map((sub) => {
                            const statusMeta = getSubmissionUiStatusMeta(sub.uiStatus);
                            return (
                              <div
                                key={sub.id}
                                className="rounded px-2 py-1.5 flex items-center justify-between gap-2 font-mono-tech text-[10px]"
                                style={{
                                  backgroundColor: 'var(--bg-surface)',
                                  border: '1px solid var(--border-subtle)',
                                }}
                                title={sub.failureDetail ?? sub.requestId ?? `sub #${sub.id}`}
                              >
                                <div className="flex items-center gap-1.5 min-w-0">
                                  <span
                                    className="font-semibold shrink-0"
                                    style={{ color: 'var(--text-primary)' }}
                                  >
                                    #{sub.id}
                                  </span>
                                  {sub.requestId && (
                                    <span
                                      className="ellipsis-line"
                                      style={{ color: 'var(--text-secondary)' }}
                                    >
                                      {sub.requestId}
                                    </span>
                                  )}
                                </div>
                                <span
                                  className="rounded px-1.5 py-0.5 font-semibold shrink-0"
                                  style={{
                                    backgroundColor: statusMeta.bgVar,
                                    color: statusMeta.colorVar,
                                  }}
                                >
                                  {statusMeta.label}
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </section>

              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-1 flex-wrap">
                  {FILTER_OPTIONS.map((opt) => {
                    const active = filterKind === opt.key;
                    const badgeCount = getFilterBadgeCount(opt.key);
                    return (
                      <button
                        key={opt.key}
                        type="button"
                        onClick={() => setFilterKind(opt.key)}
                        className="rounded-full px-2.5 py-0.5 text-[11px] font-medium cursor-pointer transition-colors"
                        style={{
                          backgroundColor: active ? 'var(--accent-subtle)' : 'var(--bg-surface)',
                          border: active
                            ? '1px solid var(--accent-primary)'
                            : '1px solid var(--border-subtle)',
                          color: active ? 'var(--accent-primary)' : 'var(--text-secondary)',
                        }}
                      >
                        {badgeCount !== undefined ? `${opt.label} (${badgeCount})` : opt.label}
                      </button>
                    );
                  })}
                </div>

                <div className="relative min-w-[200px] flex-1 max-w-[280px]">
                  <Search
                    size={12}
                    className="absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                    style={{ color: 'var(--text-muted)' }}
                  />
                  <input
                    type="search"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="搜索唤醒、思考、正文、工具入参/输出..."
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
                      aria-label="清空搜索词"
                    >
                      <X size={12} />
                    </button>
                  )}
                </div>
              </div>

              <div
                className="flex items-center justify-between gap-2 flex-wrap text-[11px] font-mono-tech"
                style={{ color: 'var(--text-muted)' }}
              >
                <span>
                  {filterKind !== 'all' || hasSearchQuery
                    ? `匹配 ${formatNumber(pageDetail.totalMatchedEntries)} 条（已加载 ${formatNumber(visibleEntries.length)} 条 / 本页共 ${formatNumber(activePageMeta.entryCount)} 条）`
                    : `已加载 ${formatNumber(visibleEntries.length)} / ${formatNumber(activePageMeta.entryCount)} 条`}
                </span>
                {pageLoading && (
                  <span className="inline-flex items-center gap-1">
                    <Loader2 size={11} className="animate-spin" />
                    正在全页检索...
                  </span>
                )}
              </div>

              {visibleEntries.length === 0 ? (
                <div
                  className="rounded-lg p-6 text-center text-xs"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    border: '1px solid var(--border-subtle)',
                    color: 'var(--text-muted)',
                  }}
                >
                  当前筛选条件下无匹配的主会话条目。
                </div>
              ) : (
                <div className="space-y-2.5">
                  {visibleEntries.map((entry) => (
                    <ConversationEntryCard
                      key={entry.id}
                      entry={entry}
                      thinkingExpanded={expandedThinkingIds.has(entry.id)}
                      onToggleThinking={toggleThinking}
                      expandedToolOutputKeys={expandedToolOutputKeys}
                      onToggleToolOutput={toggleToolOutput}
                    />
                  ))}
                  {pageDetail.nextCursor !== undefined && (
                    <div className="flex justify-center pt-1">
                      <button
                        type="button"
                        disabled={loadingMore}
                        onClick={() => void handleLoadMoreEntries()}
                        className="inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium cursor-pointer disabled:opacity-50"
                        style={{
                          backgroundColor: 'var(--bg-surface)',
                          border: '1px solid var(--border-default)',
                          color: 'var(--accent-primary)',
                        }}
                      >
                        {loadingMore && <Loader2 size={12} className="animate-spin" />}
                        {loadingMore
                          ? '正在加载更多条目...'
                          : `加载更多历史条目（剩余 ${formatNumber(Math.max(0, pageDetail.totalMatchedEntries - visibleEntries.length))} 条）`}
                      </button>
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {subMode === 'subagents' && (
        <SubagentSessionPanel
          botId={botId}
          subagentTree={subagentTree}
          selectedChildId={selectedSubagentId}
          cameFromLiveTab={subagentCameFromLive}
          onSelectChildId={(childId) => setSelectedSubagentId(childId)}
          onReturnToMainConversation={() => setSubMode('history')}
          onReturnToLiveTab={onReturnFromSubagentToLive}
        />
      )}

      {subMode === 'trace' && (
        <TraceWaterfallPanel
          traces={traces}
          selectedTraceId={selectedTraceId}
          onSelectTraceId={setSelectedTraceId}
        />
      )}
    </div>
  );
}

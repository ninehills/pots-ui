import { useEffect, useMemo, useState } from 'react';
import type { SpanNode, SpanTrace } from '../../types/pots';
import {
  formatDateTimeShort,
  formatDurationMs,
  formatNumber,
  formatPercent,
  formatTimeHms,
  formatTokensCompact,
  formatUsd,
} from '../../utils/format';
import { CopyButton } from '../common/CopyButton';
import { CostSourceBadge } from '../common/StatusBadge';

const SPAN_CATEGORY_COLORS: Readonly<Record<SpanNode['category'], string>> = {
  'gateway-wake': '#2563EB',
  'gateway-judge': '#0891B2',
  'agent-submit': '#0284C7',
  'agent-phase': '#059669',
  'ai-request': '#7C3AED',
  'tool-exec': '#EA580C',
  'child-run': '#D97706',
  'channel-send': '#0D9488',
};

export function pickDefaultSpanId(trace: SpanTrace | undefined): string | null {
  if (!trace || trace.spans.length === 0) return null;
  const errorSpan = trace.spans.find((s) => s.status === 'error');
  if (errorSpan) return errorSpan.spanId;
  const aiSpan = trace.spans.find((s) => s.category === 'ai-request');
  if (aiSpan) return aiSpan.spanId;
  const judgeSpan = trace.spans.find((s) => s.category === 'gateway-judge');
  if (judgeSpan) return judgeSpan.spanId;
  return trace.spans[0]?.spanId ?? null;
}

interface TraceWaterfallPanelProps {
  readonly traces: readonly SpanTrace[];
  readonly focusedTrace?: SpanTrace;
  readonly selectedTraceId?: string;
  readonly onSelectTraceId?: (traceId: string) => void;
  readonly emptyText?: string;
}

export function TraceWaterfallPanel({
  traces,
  focusedTrace,
  selectedTraceId: controlledTraceId,
  onSelectTraceId,
  emptyText = '当前暂无 gw_spans 追踪记录。',
}: TraceWaterfallPanelProps) {
  const displayTraces = useMemo(() => {
    if (!focusedTrace) return traces;
    if (traces.some((t) => t.traceId === focusedTrace.traceId)) {
      return traces;
    }
    return [focusedTrace, ...traces];
  }, [traces, focusedTrace]);

  const [internalTraceId, setInternalTraceId] = useState<string>(displayTraces[0]?.traceId ?? '');
  const resolvedTraceId = controlledTraceId ?? internalTraceId;

  const activeTrace = useMemo(
    () => displayTraces.find((t) => t.traceId === resolvedTraceId) ?? displayTraces[0],
    [displayTraces, resolvedTraceId],
  );

  const [selectedSpanId, setSelectedSpanId] = useState<string | null>(() =>
    pickDefaultSpanId(activeTrace),
  );

  useEffect(() => {
    if (!activeTrace) {
      setSelectedSpanId(null);
      return;
    }
    setSelectedSpanId((prev) => {
      if (prev && activeTrace.spans.some((s) => s.spanId === prev)) {
        return prev;
      }
      return pickDefaultSpanId(activeTrace);
    });
  }, [activeTrace]);

  const orderedSpans = useMemo(() => {
    if (!activeTrace) return [];
    const byParent = new Map<string | null, SpanNode[]>();
    const spanIdSet = new Set(activeTrace.spans.map((s) => s.spanId));
    for (const sp of activeTrace.spans) {
      const parentKey = sp.parentId && spanIdSet.has(sp.parentId) ? sp.parentId : null;
      const list = byParent.get(parentKey) ?? [];
      list.push(sp);
      byParent.set(parentKey, list);
    }
    const ordered: { readonly span: SpanNode; readonly depth: number }[] = [];
    const visited = new Set<string>();
    const walk = (parentId: string | null, depth: number) => {
      const children = byParent.get(parentId) ?? [];
      for (const child of children) {
        if (visited.has(child.spanId)) continue;
        visited.add(child.spanId);
        ordered.push({ span: child, depth });
        walk(child.spanId, depth + 1);
      }
    };
    walk(null, 0);
    return ordered;
  }, [activeTrace]);

  const selectedSpan = useMemo(
    () => activeTrace?.spans.find((s) => s.spanId === selectedSpanId) ?? activeTrace?.spans[0],
    [activeTrace, selectedSpanId],
  );

  if (displayTraces.length === 0 || !activeTrace) {
    return (
      <div
        className="rounded-lg p-5 text-xs text-center"
        style={{
          backgroundColor: 'var(--bg-surface)',
          border: '1px solid var(--border-subtle)',
          color: 'var(--text-muted)',
        }}
      >
        {emptyText}
      </div>
    );
  }

  const handlePickTrace = (trace: SpanTrace) => {
    if (onSelectTraceId) {
      onSelectTraceId(trace.traceId);
    } else {
      setInternalTraceId(trace.traceId);
    }
    setSelectedSpanId(pickDefaultSpanId(trace));
  };

  const formattedAttrs = selectedSpan ? JSON.stringify(selectedSpan.attributes, null, 2) : '';

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-1 @lg:grid-cols-2 gap-2">
        {displayTraces.map((trace) => {
          const active = trace.traceId === activeTrace.traceId;
          return (
            <button
              key={trace.traceId}
              type="button"
              onClick={() => handlePickTrace(trace)}
              className="rounded-lg px-3 py-2 text-left text-xs cursor-pointer transition-colors min-w-0"
              style={{
                backgroundColor: active ? 'var(--accent-subtle)' : 'var(--bg-surface)',
                border: active
                  ? '1px solid var(--accent-primary)'
                  : trace.hasError
                    ? '1px solid var(--status-error)'
                    : '1px solid var(--border-subtle)',
              }}
            >
              <div className="flex items-center justify-between gap-1.5 font-mono-tech min-w-0">
                <span
                  className="font-semibold ellipsis-line min-w-0"
                  style={{ color: 'var(--text-primary)' }}
                  title={trace.traceId}
                >
                  {trace.traceId}
                </span>
                <div className="flex items-center gap-1 shrink-0">
                  <span
                    className="px-1.5 py-0.5 rounded text-[10px]"
                    style={{
                      backgroundColor: 'var(--bg-surface-subtle)',
                      color: 'var(--text-secondary)',
                    }}
                  >
                    {trace.wakeReason}
                  </span>
                  {trace.hasError && (
                    <span
                      className="px-1.5 py-0.5 rounded text-[10px] font-semibold"
                      style={{
                        backgroundColor: 'var(--status-error-bg)',
                        color: 'var(--status-error)',
                      }}
                    >
                      ERROR
                    </span>
                  )}
                </div>
              </div>
              <div
                className="mt-1 flex items-center justify-between gap-1.5 flex-wrap font-mono-tech text-[10px]"
                style={{ color: 'var(--text-muted)' }}
              >
                <span>
                  {formatDateTimeShort(trace.startAt)} · {formatDurationMs(trace.endAt - trace.startAt)} ·{' '}
                  {formatTokensCompact(trace.totalTokens)} tok · cache{' '}
                  {formatPercent(trace.cacheHitRatio, 0)}
                </span>
                <span className="inline-flex items-center gap-1 shrink-0" style={{ color: 'var(--text-secondary)' }}>
                  <span>{formatUsd(trace.totalCostUsd)}</span>
                  <CostSourceBadge costSource={trace.costSource} />
                </span>
              </div>
            </button>
          );
        })}
      </div>

      <div
        className="rounded-lg overflow-hidden"
        style={{
          backgroundColor: 'var(--bg-surface)',
          border: '1px solid var(--border-subtle)',
        }}
      >
        <div
          className="grid grid-cols-12 px-3 py-2 text-[11px] font-medium"
          style={{
            backgroundColor: 'var(--bg-surface-subtle)',
            borderBottom: '1px solid var(--border-subtle)',
            color: 'var(--text-secondary)',
          }}
        >
          <div className="col-span-5">Span 层级树</div>
          <div className="col-span-7 flex items-center justify-between font-mono-tech">
            <span>+0ms</span>
            <span>+{formatDurationMs((activeTrace.endAt - activeTrace.startAt) / 2)}</span>
            <span>+{formatDurationMs(activeTrace.endAt - activeTrace.startAt)}</span>
          </div>
        </div>

        <div className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
          {orderedSpans.map(({ span, depth }) => {
            const totalDur = Math.max(1, activeTrace.endAt - activeTrace.startAt);
            const leftPct = Math.max(0, ((span.startAt - activeTrace.startAt) / totalDur) * 100);
            const widthPct = Math.max(2, ((span.endAt - span.startAt) / totalDur) * 100);
            const isSelected = selectedSpan?.spanId === span.spanId;
            const barColor =
              span.status === 'error'
                ? 'var(--status-error)'
                : SPAN_CATEGORY_COLORS[span.category];

            return (
              <button
                key={span.spanId}
                type="button"
                onClick={() => setSelectedSpanId(span.spanId)}
                className="w-full grid grid-cols-12 items-center px-3 py-2 text-left text-xs cursor-pointer transition-colors"
                style={{
                  backgroundColor: isSelected ? 'var(--accent-subtle)' : 'transparent',
                  borderColor: 'var(--border-subtle)',
                }}
              >
                <div
                  className="col-span-5 flex items-center gap-1.5 min-w-0 pr-2"
                  style={{ paddingLeft: depth * 12 }}
                >
                  <span
                    className="w-2 h-2 rounded-sm shrink-0"
                    style={{ backgroundColor: barColor }}
                  />
                  <span
                    className="font-mono-tech text-[11px] ellipsis-line"
                    style={{
                      color: span.status === 'error' ? 'var(--status-error)' : 'var(--text-primary)',
                    }}
                    title={span.name}
                  >
                    {span.name}
                  </span>
                  {span.status === 'error' && (
                    <span
                      className="font-mono-tech text-[9px] px-1 rounded font-semibold shrink-0"
                      style={{
                        backgroundColor: 'var(--status-error-bg)',
                        color: 'var(--status-error)',
                      }}
                    >
                      ERR
                    </span>
                  )}
                </div>

                <div className="col-span-7 flex items-center gap-2">
                  <div
                    className="relative flex-1 h-4 rounded"
                    style={{ backgroundColor: 'var(--bg-surface-subtle)' }}
                  >
                    <div
                      className="absolute top-0.5 bottom-0.5 rounded"
                      style={{
                        left: `${Math.min(96, leftPct)}%`,
                        width: `${Math.min(100 - leftPct, widthPct)}%`,
                        backgroundColor: barColor,
                        opacity: span.status === 'interrupted' ? 0.55 : 0.9,
                      }}
                    />
                  </div>
                  <span
                    className="font-mono-tech text-[10px] w-14 text-right shrink-0"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    {formatDurationMs(span.endAt - span.startAt)}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {selectedSpan && (
        <div
          className="rounded-lg p-3.5 space-y-2 text-xs"
          style={{
            backgroundColor: 'var(--bg-surface)',
            border: '1px solid var(--border-subtle)',
          }}
        >
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="font-mono-tech font-semibold" style={{ color: 'var(--text-primary)' }}>
              Span 明细：{selectedSpan.name} ({selectedSpan.spanId})
            </div>
            <div className="flex items-center gap-2">
              <span className="font-mono-tech text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                耗时 {formatDurationMs(selectedSpan.endAt - selectedSpan.startAt)} · status=
                {selectedSpan.status}
              </span>
              <CopyButton text={formattedAttrs} label="复制属性" compact />
            </div>
          </div>

          {selectedSpan.error && (
            <div
              className="rounded px-2.5 py-1.5 font-mono-tech text-[11px]"
              style={{
                backgroundColor: 'var(--status-error-bg)',
                color: 'var(--status-error)',
              }}
            >
              error: {selectedSpan.error}
            </div>
          )}

          {selectedSpan.linkedTraceIds && selectedSpan.linkedTraceIds.length > 0 && (
            <div className="font-mono-tech text-[11px]" style={{ color: 'var(--accent-primary)' }}>
              links: {selectedSpan.linkedTraceIds.join(', ')}
            </div>
          )}

          <pre
            className="m-0 rounded-md p-3 font-mono-tech text-[11px] overflow-x-auto leading-5"
            style={{
              backgroundColor: 'var(--bg-surface-subtle)',
              border: '1px solid var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          >
            {formattedAttrs}
          </pre>
          <div className="flex items-center justify-between gap-2 flex-wrap text-[11px] font-mono-tech" style={{ color: 'var(--text-muted)' }}>
            <span>
              起止时间：{formatTimeHms(selectedSpan.startAt)} ~ {formatTimeHms(selectedSpan.endAt)} ·
              累计样本 {formatNumber(activeTrace.totalTokens)} tokens
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span>等效费用 {formatUsd(activeTrace.totalCostUsd)}</span>
              <CostSourceBadge costSource={activeTrace.costSource} />
            </span>
          </div>
        </div>
      )}
    </div>
  );
}

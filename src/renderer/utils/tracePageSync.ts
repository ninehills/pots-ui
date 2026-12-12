import type { SpanTrace, TracePageResult, TraceSummary } from '../types/pots';

export function buildInitialTracePageResult(
  botId: string,
  traces: readonly SpanTrace[],
  traceSummary: TraceSummary,
  pageSize: number,
): TracePageResult {
  const total = Math.max(traceSummary.totalTraces, traces.length);
  return {
    botId,
    items: traces,
    total,
    errorTotal: traceSummary.errorTraces,
    page: 1,
    pageSize,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
    availableReasons: traceSummary.availableReasons,
  };
}

export interface PolledTracePageMergeInput {
  readonly prev: TracePageResult;
  readonly botId: string;
  readonly traces: readonly SpanTrace[];
  readonly traceSummary: TraceSummary;
  readonly selectedTraceId: string;
  readonly pageSize: number;
}

export function mergePolledTracePageResult(input: PolledTracePageMergeInput): TracePageResult {
  const { prev, botId, traces, traceSummary, selectedTraceId, pageSize } = input;
  const base = buildInitialTracePageResult(botId, traces, traceSummary, pageSize);

  if (prev.botId !== botId) {
    return base;
  }
  if (prev.page !== 1) {
    return prev;
  }

  const prevFocused = prev.focusedTrace;
  if (prevFocused && selectedTraceId === prevFocused.traceId) {
    const updatedInItems = traces.find((item) => item.traceId === prevFocused.traceId);
    return {
      ...base,
      focusedTrace: updatedInItems ?? prevFocused,
    };
  }

  return base;
}

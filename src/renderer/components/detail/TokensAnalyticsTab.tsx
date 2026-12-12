import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, BarChart3 } from 'lucide-react';
import {
  mergeCostSources,
  resolveModelBillingKind,
  roundMicroUsd,
} from '../../../shared/modelPricing';
import type {
  Bot,
  CostSource,
  Host,
  ModelTokenDistribution,
  TokenTimeRange,
  TokenUsageBucket,
  TokenUsageMetric,
} from '../../types/pots';
import {
  formatNumber,
  formatPercent,
  formatTokensCompact,
  formatUsd,
} from '../../utils/format';
import {
  filterTokenBucketsByModel,
  mergeTokenBucketsByTimestamp,
  selectTokenBucketsByRange,
} from '../../utils/tokenBuckets';
import { CostSourceBadge } from '../common/StatusBadge';

interface TokensAnalyticsTabProps {
  readonly scope: 'bot' | 'global';
  readonly bot?: Bot;
  readonly botMetric?: TokenUsageMetric;
  readonly globalMetric: TokenUsageMetric;
  readonly hosts: readonly Host[];
  readonly bots: readonly Bot[];
  readonly allowScopeSwitch: boolean;
  readonly compactLayout: boolean;
  readonly onSelectBotFromGlobal?: (botId: string) => void;
}

type SortKey = 'totalTokens' | 'cacheRate' | 'requests' | 'costUsd';

const EMPTY_TOKEN_METRIC: TokenUsageMetric = {
  hourly24h: [],
  daily7d: [],
  daily30d: [],
  byModel: [],
};

export function TokensAnalyticsTab({
  scope: initialScope,
  bot,
  botMetric,
  globalMetric,
  hosts,
  bots,
  allowScopeSwitch,
  compactLayout,
  onSelectBotFromGlobal,
}: TokensAnalyticsTabProps) {
  const [scope, setScope] = useState<'bot' | 'global'>(initialScope);
  const [range, setRange] = useState<TokenTimeRange>('24h');
  const [hostFilter, setHostFilter] = useState<string>('all');
  const [modelFilter, setModelFilter] = useState<string>('all');
  const [sortKey, setSortKey] = useState<SortKey>('totalTokens');
  const [sortAsc, setSortAsc] = useState(false);
  const [hoveredBucketTimestamp, setHoveredBucketTimestamp] = useState<number | null>(null);
  const chartContainerRef = useRef<HTMLDivElement | null>(null);
  const [chartContainerWidth, setChartContainerWidth] = useState<number>(820);

  useEffect(() => {
    const el = chartContainerRef.current;
    if (!el) return;
    const updateWidth = () => {
      const next = Math.round(el.getBoundingClientRect().width);
      if (next >= 320) {
        setChartContainerWidth(next);
      }
    };
    updateWidth();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const next = Math.round(entry.contentRect.width);
      if (next >= 320) {
        setChartContainerWidth(next);
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const effectiveScope = allowScopeSwitch ? scope : initialScope;
  const activeModelFilter = effectiveScope === 'global' ? modelFilter : 'all';

  const filteredBots = useMemo(() => {
    if (effectiveScope === 'bot' && bot) {
      const matched = bots.find((item) => item.id === bot.id);
      return [matched ?? bot];
    }
    return bots.filter((item) => {
      if (effectiveScope === 'global' && hostFilter !== 'all' && item.hostId !== hostFilter) {
        return false;
      }
      if (activeModelFilter !== 'all') {
        const botSpecific = globalMetric.byBot?.[item.id];
        const usesFilteredModel =
          item.model === activeModelFilter ||
          Boolean(botSpecific?.byModel.some((m) => m.model === activeModelFilter)) ||
          Boolean(
            botSpecific &&
              selectTokenBucketsByRange(botSpecific, range).some(
                (b) => b.model === activeModelFilter,
              ),
          );
        if (!usesFilteredModel) return false;
      }
      return true;
    });
  }, [bots, bot, effectiveScope, globalMetric.byBot, hostFilter, activeModelFilter, range]);

  const perBotSeries = useMemo(() => {
    return filteredBots.map((item) => {
      const metric =
        effectiveScope === 'bot' && bot && item.id === bot.id
          ? (botMetric ?? globalMetric.byBot?.[item.id] ?? EMPTY_TOKEN_METRIC)
          : (globalMetric.byBot?.[item.id] ?? EMPTY_TOKEN_METRIC);
      const rawBuckets = selectTokenBucketsByRange(metric, range);
      return {
        bot: item,
        metric,
        buckets: filterTokenBucketsByModel(rawBuckets, activeModelFilter),
      };
    });
  }, [filteredBots, effectiveScope, bot, botMetric, globalMetric.byBot, range, activeModelFilter]);

  const buckets = useMemo<readonly TokenUsageBucket[]>(() => {
    const mergedModelLabel =
      activeModelFilter !== 'all'
        ? activeModelFilter
        : effectiveScope === 'bot'
          ? (bot?.model ?? 'bot')
          : 'cluster-filtered';

    if (effectiveScope === 'global' && hostFilter === 'all' && !globalMetric.byBot) {
      return mergeTokenBucketsByTimestamp(
        [selectTokenBucketsByRange(globalMetric, range)],
        activeModelFilter,
        mergedModelLabel,
      );
    }

    return mergeTokenBucketsByTimestamp(
      perBotSeries.map((entry) => entry.buckets),
      activeModelFilter,
      mergedModelLabel,
    );
  }, [perBotSeries, globalMetric, range, effectiveScope, hostFilter, activeModelFilter, bot?.model]);

  const summary = useMemo(() => {
    let cacheRead = 0;
    let uncached = 0;
    let cacheWrite = 0;
    let output = 0;
    let costUsd = 0;
    let requests = 0;
    let lowCacheRequests = 0;
    let lowCacheCostUsd = 0;

    for (const b of buckets) {
      cacheRead += b.cacheReadTokens;
      uncached += b.uncachedInputTokens;
      cacheWrite += b.cacheWriteTokens;
      output += b.outputTokens;
      costUsd += b.costUsd;
      requests += b.requests;
      lowCacheRequests += b.lowCacheRequests;
      lowCacheCostUsd += b.lowCacheCostUsd;
    }

    const totalInput = cacheRead + uncached + cacheWrite;
    const totalTokens = totalInput + output;
    const cacheRatio = totalInput > 0 ? cacheRead / totalInput : 0;
    const lowCacheCostRatio = costUsd > 0 ? lowCacheCostUsd / costUsd : 0;

    return {
      totalTokens,
      totalInput,
      cacheReadTokens: cacheRead,
      output,
      cacheRatio,
      costUsd: roundMicroUsd(costUsd),
      requests,
      lowCacheRequests,
      lowCacheCostRatio,
    };
  }, [buckets]);

  const modelDistributions = useMemo<readonly ModelTokenDistribution[]>(() => {
    const modelMap = new Map<
      string,
      {
        model: string;
        billingKind: ModelTokenDistribution['billingKind'];
        requests: number;
        uncachedInputTokens: number;
        cacheReadTokens: number;
        cacheWriteTokens: number;
        outputTokens: number;
        equivalentCostUsd: number;
        costSources: (CostSource | undefined)[];
      }
    >();

    const appendDist = (entry: ModelTokenDistribution) => {
      if (activeModelFilter !== 'all' && entry.model !== activeModelFilter) {
        return;
      }
      const existing = modelMap.get(entry.model);
      if (existing) {
        existing.requests += entry.requests;
        existing.uncachedInputTokens += entry.uncachedInputTokens;
        existing.cacheReadTokens += entry.cacheReadTokens;
        existing.cacheWriteTokens += entry.cacheWriteTokens;
        existing.outputTokens += entry.outputTokens;
        existing.equivalentCostUsd += entry.equivalentCostUsd;
        existing.costSources.push(entry.costSource);
        return;
      }
      modelMap.set(entry.model, {
        model: entry.model,
        billingKind: entry.billingKind ?? resolveModelBillingKind(entry.model),
        requests: entry.requests,
        uncachedInputTokens: entry.uncachedInputTokens,
        cacheReadTokens: entry.cacheReadTokens,
        cacheWriteTokens: entry.cacheWriteTokens,
        outputTokens: entry.outputTokens,
        equivalentCostUsd: entry.equivalentCostUsd,
        costSources: [entry.costSource],
      });
    };

    let hasDirectByModel = false;
    for (const entry of perBotSeries) {
      if (entry.metric.byModel.length > 0) {
        hasDirectByModel = true;
        for (const dist of entry.metric.byModel) {
          appendDist(dist);
        }
      }
    }

    if (!hasDirectByModel && effectiveScope === 'global' && hostFilter === 'all') {
      for (const dist of globalMetric.byModel) {
        appendDist(dist);
      }
    }

    if (modelMap.size === 0) {
      for (const entry of perBotSeries) {
        const groupedByModel = new Map<
          string,
          {
            requests: number;
            uncachedInputTokens: number;
            cacheReadTokens: number;
            cacheWriteTokens: number;
            outputTokens: number;
            equivalentCostUsd: number;
          }
        >();
        for (const b of entry.buckets) {
          const model = b.model || entry.bot.model;
          const acc = groupedByModel.get(model);
          if (acc) {
            acc.requests += b.requests;
            acc.uncachedInputTokens += b.uncachedInputTokens;
            acc.cacheReadTokens += b.cacheReadTokens;
            acc.cacheWriteTokens += b.cacheWriteTokens;
            acc.outputTokens += b.outputTokens;
            acc.equivalentCostUsd += b.costUsd;
          } else {
            groupedByModel.set(model, {
              requests: b.requests,
              uncachedInputTokens: b.uncachedInputTokens,
              cacheReadTokens: b.cacheReadTokens,
              cacheWriteTokens: b.cacheWriteTokens,
              outputTokens: b.outputTokens,
              equivalentCostUsd: b.costUsd,
            });
          }
        }
        for (const [model, stats] of groupedByModel.entries()) {
          if (
            stats.requests === 0 &&
            stats.uncachedInputTokens + stats.cacheReadTokens + stats.outputTokens === 0
          ) {
            continue;
          }
          appendDist({
            model,
            billingKind: resolveModelBillingKind(model),
            requests: stats.requests,
            uncachedInputTokens: stats.uncachedInputTokens,
            cacheReadTokens: stats.cacheReadTokens,
            cacheWriteTokens: stats.cacheWriteTokens,
            outputTokens: stats.outputTokens,
            equivalentCostUsd: roundMicroUsd(stats.equivalentCostUsd),
            costSource:
              model === entry.bot.model ? entry.bot.tokenSummary24h.costSource : undefined,
          });
        }
      }
    }

    return Array.from(modelMap.values())
      .map((item) => {
        const costSource = mergeCostSources(item.costSources);
        return {
          model: item.model,
          billingKind: item.billingKind,
          requests: item.requests,
          uncachedInputTokens: item.uncachedInputTokens,
          cacheReadTokens: item.cacheReadTokens,
          cacheWriteTokens: item.cacheWriteTokens,
          outputTokens: item.outputTokens,
          equivalentCostUsd: roundMicroUsd(item.equivalentCostUsd),
          ...(costSource ? { costSource } : {}),
        };
      })
      .sort(
        (a, b) =>
          b.cacheReadTokens + b.uncachedInputTokens + b.cacheWriteTokens + b.outputTokens -
          (a.cacheReadTokens + a.uncachedInputTokens + a.cacheWriteTokens + a.outputTokens),
      );
  }, [perBotSeries, effectiveScope, hostFilter, activeModelFilter, globalMetric.byModel]);

  const summaryCostSource = useMemo<CostSource | undefined>(() => {
    const sources: (CostSource | undefined)[] = [];
    for (const dist of modelDistributions) {
      sources.push(dist.costSource);
    }
    for (const entry of perBotSeries) {
      if (activeModelFilter === 'all' || entry.bot.model === activeModelFilter) {
        sources.push(entry.bot.tokenSummary24h.costSource);
      }
    }
    return mergeCostSources(sources);
  }, [modelDistributions, perBotSeries, activeModelFilter]);

  const maxBucketTokens = useMemo(() => {
    let maxVal = 1;
    for (const b of buckets) {
      const total = b.cacheReadTokens + b.uncachedInputTokens + b.cacheWriteTokens + b.outputTokens;
      if (total > maxVal) maxVal = total;
    }
    return maxVal;
  }, [buckets]);

  const maxModelTokens = useMemo(() => {
    let maxVal = 1;
    for (const m of modelDistributions) {
      const total = m.cacheReadTokens + m.uncachedInputTokens + m.cacheWriteTokens + m.outputTokens;
      if (total > maxVal) maxVal = total;
    }
    return maxVal;
  }, [modelDistributions]);

  const tableRows = useMemo(() => {
    const rows = perBotSeries.map(({ bot: item, metric, buckets: itemBuckets }) => {
      let cacheRead = 0;
      let uncached = 0;
      let cacheWrite = 0;
      let output = 0;
      let requests = 0;
      let costUsd = 0;

      for (const b of itemBuckets) {
        cacheRead += b.cacheReadTokens;
        uncached += b.uncachedInputTokens;
        cacheWrite += b.cacheWriteTokens;
        output += b.outputTokens;
        requests += b.requests;
        costUsd += b.costUsd;
      }

      const input = cacheRead + uncached + cacheWrite;
      const totalTokens = input + output;
      const cacheRate = input > 0 ? cacheRead / input : 0;
      const matchedByModel =
        activeModelFilter === 'all'
          ? metric.byModel
          : metric.byModel.filter((m) => m.model === activeModelFilter);
      const fallbackCostSource =
        activeModelFilter === 'all' || item.model === activeModelFilter
          ? item.tokenSummary24h.costSource
          : undefined;
      const costSource = mergeCostSources([
        ...matchedByModel.map((m) => m.costSource),
        fallbackCostSource,
      ]);

      return {
        bot: item,
        totalTokens,
        cacheRate,
        requests,
        costUsd: roundMicroUsd(costUsd),
        costSource,
      };
    });

    rows.sort((a, b) => {
      const diff = a[sortKey] - b[sortKey];
      return sortAsc ? diff : -diff;
    });
    return rows;
  }, [perBotSeries, activeModelFilter, sortKey, sortAsc]);

  const uniqueModels = useMemo(() => {
    const set = new Set<string>();
    for (const b of bots) {
      if (b.model) set.add(b.model);
    }
    for (const m of globalMetric.byModel) {
      if (m.model) set.add(m.model);
    }
    if (globalMetric.byBot) {
      for (const botMetricItem of Object.values(globalMetric.byBot)) {
        for (const m of botMetricItem.byModel) {
          if (m.model) set.add(m.model);
        }
        for (const b of botMetricItem.daily30d) {
          if (b.model) set.add(b.model);
        }
      }
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [bots, globalMetric.byBot, globalMetric.byModel]);

  const handleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortAsc((prev) => !prev);
    } else {
      setSortKey(key);
      setSortAsc(false);
    }
  };

  const hoveredBucket =
    hoveredBucketTimestamp !== null
      ? buckets.find((bucket) => bucket.timestamp === hoveredBucketTimestamp)
      : undefined;
  const hasSubscriptionModel =
    modelDistributions.some((m) => m.billingKind === 'subscription') ||
    filteredBots.some((b) => resolveModelBillingKind(b.model) === 'subscription');

  const svgHeight = 224;
  const padLeft = 54;
  const padRight = 14;
  const padTop = 16;
  const padBottom = 34;
  const plotWidth = Math.max(240, chartContainerWidth - padLeft - padRight);
  const plotHeight = svgHeight - padTop - padBottom;
  const baselineY = padTop + plotHeight;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          {allowScopeSwitch && (
            <div
              className="inline-flex rounded-lg p-0.5"
              style={{
                backgroundColor: 'var(--bg-surface-subtle)',
                border: '1px solid var(--border-subtle)',
              }}
            >
              <button
                type="button"
                onClick={() => setScope('bot')}
                className="rounded-md px-2.5 py-1 text-xs font-medium cursor-pointer"
                style={{
                  backgroundColor: effectiveScope === 'bot' ? 'var(--bg-surface)' : 'transparent',
                  color: effectiveScope === 'bot' ? 'var(--accent-primary)' : 'var(--text-secondary)',
                  boxShadow: effectiveScope === 'bot' ? 'var(--shadow-sm)' : 'none',
                }}
              >
                当前 Bot ({bot?.name ?? '-'})
              </button>
              <button
                type="button"
                onClick={() => setScope('global')}
                className="rounded-md px-2.5 py-1 text-xs font-medium cursor-pointer"
                style={{
                  backgroundColor: effectiveScope === 'global' ? 'var(--bg-surface)' : 'transparent',
                  color: effectiveScope === 'global' ? 'var(--accent-primary)' : 'var(--text-secondary)',
                  boxShadow: effectiveScope === 'global' ? 'var(--shadow-sm)' : 'none',
                }}
              >
                全局集群 ({hosts.length} 主机 · {bots.length} Bots)
              </button>
            </div>
          )}

          <div
            className="inline-flex rounded-lg p-0.5"
            style={{
              backgroundColor: 'var(--bg-surface-subtle)',
              border: '1px solid var(--border-subtle)',
            }}
          >
            {(['24h', '7d', '30d'] as const).map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => setRange(r)}
                className="rounded-md px-2.5 py-1 text-xs font-medium cursor-pointer"
                style={{
                  backgroundColor: range === r ? 'var(--bg-surface)' : 'transparent',
                  color: range === r ? 'var(--accent-primary)' : 'var(--text-secondary)',
                  boxShadow: range === r ? 'var(--shadow-sm)' : 'none',
                }}
              >
                {r === '24h' ? '近 24 小时' : r === '7d' ? '近 7 天' : '近 30 天'}
              </button>
            ))}
          </div>
        </div>

        {effectiveScope === 'global' && (
          <div className="flex items-center gap-2">
            <select
              aria-label="按主机过滤 Tokens"
              value={hostFilter}
              onChange={(e) => setHostFilter(e.target.value)}
              className="rounded-md px-2 py-1 text-xs outline-none cursor-pointer"
              style={{
                backgroundColor: 'var(--bg-surface-subtle)',
                border: '1px solid var(--border-default)',
                color: 'var(--text-primary)',
              }}
            >
              <option value="all">全部主机</option>
              {hosts.map((h) => (
                <option key={h.id} value={h.id}>
                  {h.alias}
                </option>
              ))}
            </select>

            <select
              aria-label="按模型过滤 Tokens"
              value={modelFilter}
              onChange={(e) => setModelFilter(e.target.value)}
              className="rounded-md px-2 py-1 text-xs outline-none cursor-pointer max-w-[200px]"
              style={{
                backgroundColor: 'var(--bg-surface-subtle)',
                border: '1px solid var(--border-default)',
                color: 'var(--text-primary)',
              }}
            >
              <option value="all">全部模型</option>
              {uniqueModels.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

      <div className={compactLayout ? 'grid grid-cols-2 gap-3' : 'grid grid-cols-2 lg:grid-cols-4 gap-3'}>
        <div
          className="rounded-lg p-3 space-y-1"
          style={{ backgroundColor: 'var(--bg-surface)', border: '1px solid var(--border-subtle)' }}
        >
          <div className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
            总消耗 Tokens
          </div>
          <div className="font-mono-tech text-lg font-semibold" style={{ color: 'var(--text-primary)' }}>
            {formatTokensCompact(summary.totalTokens)}
          </div>
          <div className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
            输入 {formatTokensCompact(summary.totalInput)} · 输出 {formatTokensCompact(summary.output)}
          </div>
        </div>

        <div
          className="rounded-lg p-3 space-y-1"
          style={{ backgroundColor: 'var(--bg-surface)', border: '1px solid var(--border-subtle)' }}
        >
          <div className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
            Prompt Cache 综合命中率
          </div>
          <div
            className="font-mono-tech text-lg font-semibold"
            style={{ color: summary.cacheRatio >= 0.8 ? 'var(--status-working)' : 'var(--status-waiting)' }}
          >
            {formatPercent(summary.cacheRatio)}
          </div>
          <div className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
            缓存命中 {formatTokensCompact(summary.cacheReadTokens)} · {formatNumber(summary.requests)} 次请求
          </div>
        </div>

        <div
          className="rounded-lg p-3 space-y-1"
          style={{ backgroundColor: 'var(--bg-surface)', border: '1px solid var(--border-subtle)' }}
        >
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
              等效 API 成本总额
            </span>
            <CostSourceBadge costSource={summaryCostSource} />
          </div>
          <div className="font-mono-tech text-lg font-semibold" style={{ color: 'var(--text-primary)' }}>
            {formatUsd(summary.costUsd)}
          </div>
          <div className="text-[10px] ellipsis-line" style={{ color: 'var(--text-muted)' }}>
            {hasSubscriptionModel
              ? '含订阅通道模型（按 Models.dev 目录参考价折算）'
              : `${formatNumber(summary.requests)} 次模型请求`}
          </div>
        </div>

        <div
          className="rounded-lg p-3 space-y-1"
          style={{ backgroundColor: 'var(--bg-surface)', border: '1px solid var(--border-subtle)' }}
        >
          <div className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
            低缓存命中警示 (&lt;50%)
          </div>
          <div
            className="font-mono-tech text-lg font-semibold"
            style={{ color: summary.lowCacheRequests > 8 ? 'var(--status-waiting)' : 'var(--text-primary)' }}
          >
            {summary.lowCacheRequests} 次
          </div>
          <div className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
            占总成本 {formatPercent(summary.lowCacheCostRatio, 1)}
          </div>
        </div>
      </div>

      <section
        className="rounded-lg p-3.5 space-y-3"
        style={{ backgroundColor: 'var(--bg-surface)', border: '1px solid var(--border-subtle)' }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
            <BarChart3 size={14} style={{ color: 'var(--accent-primary)' }} />
            分项 Tokens 堆叠趋势图
          </div>
          <div className="flex flex-wrap items-center gap-3 text-[11px]" style={{ color: 'var(--text-secondary)' }}>
            <span className="inline-flex items-center gap-1">
              <span className="w-2.5 h-2.5 rounded-sm" style={{ backgroundColor: 'var(--chart-cache-read)' }} />
              Cache Read
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-2.5 h-2.5 rounded-sm" style={{ backgroundColor: 'var(--chart-uncached-input)' }} />
              Uncached Input
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-2.5 h-2.5 rounded-sm" style={{ backgroundColor: 'var(--chart-cache-write)' }} />
              Cache Write
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-2.5 h-2.5 rounded-sm" style={{ backgroundColor: 'var(--chart-output)' }} />
              Output
            </span>
          </div>
        </div>

        <div ref={chartContainerRef} className="relative w-full">
          <svg
            viewBox={`0 0 ${chartContainerWidth} ${svgHeight}`}
            width={chartContainerWidth}
            height={svgHeight}
            className="w-full h-[224px] block"
            role="img"
            aria-label="Tokens 堆叠趋势图"
            onMouseLeave={() => setHoveredBucketTimestamp(null)}
          >
            {[0, 0.25, 0.5, 0.75, 1].map((tick) => {
              const y = baselineY - tick * plotHeight;
              return (
                <g key={tick}>
                  <line
                    x1={padLeft}
                    y1={y}
                    x2={chartContainerWidth - padRight}
                    y2={y}
                    stroke="var(--border-subtle)"
                    strokeDasharray={tick === 0 ? undefined : '3 3'}
                  />
                  <text
                    x={padLeft - 8}
                    y={y + 3}
                    textAnchor="end"
                    fontSize={10}
                    fill="var(--text-muted)"
                    className="font-mono-tech"
                  >
                    {formatTokensCompact(Math.round(maxBucketTokens * tick))}
                  </text>
                </g>
              );
            })}

            {buckets.map((bucket, idx) => {
              const slotWidth = plotWidth / Math.max(1, buckets.length);
              const barWidth = Math.max(8, Math.min(48, slotWidth * 0.68));
              const x = padLeft + idx * slotWidth + (slotWidth - barWidth) / 2;

              const hCacheRead = (bucket.cacheReadTokens / maxBucketTokens) * plotHeight;
              const hUncached = (bucket.uncachedInputTokens / maxBucketTokens) * plotHeight;
              const hCacheWrite = (bucket.cacheWriteTokens / maxBucketTokens) * plotHeight;
              const hOutput = (bucket.outputTokens / maxBucketTokens) * plotHeight;

              const yCacheRead = baselineY - hCacheRead;
              const yUncached = yCacheRead - hUncached;
              const yCacheWrite = yUncached - hCacheWrite;
              const yOutput = yCacheWrite - hOutput;

              const isHovered = hoveredBucketTimestamp === bucket.timestamp;
              const labelEvery =
                buckets.length > 16
                  ? chartContainerWidth < 560
                    ? 4
                    : 3
                  : buckets.length > 9
                    ? 2
                    : 1;

              return (
                <g
                  key={bucket.timestamp}
                  onMouseEnter={() => setHoveredBucketTimestamp(bucket.timestamp)}
                  className="cursor-pointer"
                >
                  <rect
                    x={padLeft + idx * slotWidth}
                    y={padTop}
                    width={slotWidth}
                    height={plotHeight}
                    fill={isHovered ? 'var(--accent-subtle)' : 'transparent'}
                    opacity={isHovered ? 0.5 : 0}
                    rx={3}
                  />
                  <rect x={x} y={yCacheRead} width={barWidth} height={Math.max(0, hCacheRead)} fill="var(--chart-cache-read)" />
                  <rect x={x} y={yUncached} width={barWidth} height={Math.max(0, hUncached)} fill="var(--chart-uncached-input)" />
                  <rect x={x} y={yCacheWrite} width={barWidth} height={Math.max(0, hCacheWrite)} fill="var(--chart-cache-write)" />
                  <rect x={x} y={yOutput} width={barWidth} height={Math.max(0, hOutput)} fill="var(--chart-output)" rx={2} />

                  {idx % labelEvery === 0 && (
                    <text
                      x={x + barWidth / 2}
                      y={baselineY + 18}
                      textAnchor="middle"
                      fontSize={10}
                      fill="var(--text-muted)"
                      className="font-mono-tech"
                    >
                      {bucket.bucketLabel}
                    </text>
                  )}
                </g>
              );
            })}
          </svg>

          {hoveredBucket && (
            <div
              className="mt-2 rounded-md px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono-tech"
              style={{
                backgroundColor: 'var(--bg-surface-subtle)',
                border: '1px solid var(--border-default)',
              }}
            >
              <strong style={{ color: 'var(--text-primary)' }}>时段 {hoveredBucket.bucketLabel}</strong>
              <span style={{ color: 'var(--chart-cache-read)' }}>
                Cache Read: {formatNumber(hoveredBucket.cacheReadTokens)}
              </span>
              <span style={{ color: 'var(--chart-uncached-input)' }}>
                Uncached: {formatNumber(hoveredBucket.uncachedInputTokens)}
              </span>
              <span style={{ color: 'var(--chart-cache-write)' }}>
                Cache Write: {formatNumber(hoveredBucket.cacheWriteTokens)}
              </span>
              <span style={{ color: 'var(--chart-output)' }}>
                Output: {formatNumber(hoveredBucket.outputTokens)}
              </span>
              <span style={{ color: 'var(--text-primary)' }}>
                成本 {formatUsd(hoveredBucket.costUsd)} ({hoveredBucket.requests} req)
              </span>
            </div>
          )}
        </div>
      </section>

      <section
        className="rounded-lg p-3.5 space-y-3"
        style={{ backgroundColor: 'var(--bg-surface)', border: '1px solid var(--border-subtle)' }}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
            模型分布横向对比（真实 SQLite 聚合）
          </div>
          <span className="font-mono-tech text-[11px]" style={{ color: 'var(--text-muted)' }}>
            近 30 天采样 · {modelDistributions.length} 个模型
          </span>
        </div>

        {modelDistributions.length === 0 ? (
          <div className="py-3 text-xs" style={{ color: 'var(--text-muted)' }}>
            当前筛选条件下无模型消耗记录。
          </div>
        ) : (
          <div className="space-y-2.5">
            {modelDistributions.map((item) => {
              const totalInput = item.cacheReadTokens + item.uncachedInputTokens + item.cacheWriteTokens;
              const total = totalInput + item.outputTokens;
              const cacheRatio = totalInput > 0 ? item.cacheReadTokens / totalInput : 0;
              const barWidthPct = Math.max(4, (total / maxModelTokens) * 100);
              const billingLabel =
                item.billingKind === 'subscription'
                  ? '订阅额度'
                  : item.billingKind === 'local'
                    ? '本地免费'
                    : 'API 按量';
              const showBillingBadge = !(
                item.billingKind === 'local' && item.costSource === 'local_free'
              );

              return (
                <div key={item.model} className="space-y-1">
                  <div className="flex items-center justify-between gap-2 text-xs flex-wrap">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span
                        className="font-mono-tech font-medium ellipsis-line"
                        style={{ color: 'var(--text-primary)' }}
                        title={item.model}
                      >
                        {item.model}
                      </span>
                      {showBillingBadge && (
                        <span
                          className="text-[10px] px-1.5 py-0.5 rounded shrink-0"
                          style={{
                            backgroundColor: 'var(--bg-surface-subtle)',
                            border: '1px solid var(--border-subtle)',
                            color: 'var(--text-secondary)',
                          }}
                        >
                          {billingLabel}
                        </span>
                      )}
                      <CostSourceBadge costSource={item.costSource} />
                    </div>
                    <div className="font-mono-tech text-[11px] shrink-0" style={{ color: 'var(--text-secondary)' }}>
                      {formatTokensCompact(total)} · {formatNumber(item.requests)} req · cache {formatPercent(cacheRatio, 0)} ·{' '}
                      <strong style={{ color: 'var(--text-primary)' }}>{formatUsd(item.equivalentCostUsd)}</strong>
                    </div>
                  </div>
                  <div
                    className="h-2.5 w-full rounded-full overflow-hidden"
                    style={{ backgroundColor: 'var(--border-subtle)' }}
                  >
                    <div className="h-full flex rounded-full overflow-hidden" style={{ width: `${barWidthPct}%` }}>
                      <div
                        style={{
                          width: `${(item.cacheReadTokens / Math.max(1, total)) * 100}%`,
                          backgroundColor: 'var(--chart-cache-read)',
                        }}
                      />
                      <div
                        style={{
                          width: `${(item.uncachedInputTokens / Math.max(1, total)) * 100}%`,
                          backgroundColor: 'var(--chart-uncached-input)',
                        }}
                      />
                      <div
                        style={{
                          width: `${(item.cacheWriteTokens / Math.max(1, total)) * 100}%`,
                          backgroundColor: 'var(--chart-cache-write)',
                        }}
                      />
                      <div
                        style={{
                          width: `${(item.outputTokens / Math.max(1, total)) * 100}%`,
                          backgroundColor: 'var(--chart-output)',
                        }}
                      />
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section
        className="rounded-lg overflow-hidden"
        style={{ backgroundColor: 'var(--bg-surface)', border: '1px solid var(--border-subtle)' }}
      >
        <div
          className="px-3.5 py-2 flex items-center justify-between"
          style={{
            backgroundColor: 'var(--bg-surface-subtle)',
            borderBottom: '1px solid var(--border-subtle)',
          }}
        >
          <span className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
            Bot 消耗明细表（点击表头排序{effectiveScope === 'global' ? ' · 点击行跳转 Bot 详情' : ''}）
          </span>
          <span className="font-mono-tech text-[11px]" style={{ color: 'var(--text-muted)' }}>
            {tableRows.length} 个 Bot
          </span>
        </div>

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
                <th className="py-2 px-3 font-medium">Bot / 主机</th>
                <th className="py-2 px-2 font-medium">模型</th>
                {(
                  [
                    ['totalTokens', '总 Tokens'],
                    ['cacheRate', '缓存命中率'],
                    ['requests', '请求数'],
                    ['costUsd', '等效成本'],
                  ] as const
                ).map(([key, label]) => (
                  <th key={key} className="py-2 px-2 font-medium text-right">
                    <button
                      type="button"
                      onClick={() => handleSort(key)}
                      className="inline-flex items-center gap-1 cursor-pointer hover:opacity-80"
                    >
                      {label}
                      {sortKey === key && (sortAsc ? <ArrowUp size={11} /> : <ArrowDown size={11} />)}
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
              {tableRows.map(({ bot: rowBot, totalTokens, cacheRate, requests, costUsd, costSource }) => {
                const clickable = effectiveScope === 'global' && Boolean(onSelectBotFromGlobal);
                return (
                  <tr
                    key={rowBot.id}
                    onClick={() => {
                      if (clickable && onSelectBotFromGlobal) {
                        if (allowScopeSwitch) {
                          setScope('bot');
                        }
                        onSelectBotFromGlobal(rowBot.id);
                      }
                    }}
                    className={clickable ? 'cursor-pointer hover:opacity-90' : undefined}
                    style={{ borderColor: 'var(--border-subtle)' }}
                  >
                    <td className="py-2 px-3 font-mono-tech">
                      <span className="font-semibold" style={{ color: clickable ? 'var(--accent-primary)' : 'var(--text-primary)' }}>
                        {rowBot.name}
                      </span>
                      <span className="ml-1.5 text-[10px]" style={{ color: 'var(--text-muted)' }}>
                        {rowBot.hostId}
                      </span>
                    </td>
                    <td
                      className="py-2 px-2 font-mono-tech text-[11px] max-w-[180px] ellipsis-line"
                      style={{ color: 'var(--text-secondary)' }}
                      title={rowBot.model}
                    >
                      {rowBot.model}
                    </td>
                    <td className="py-2 px-2 font-mono-tech text-right" style={{ color: 'var(--text-primary)' }}>
                      {formatTokensCompact(totalTokens)}
                    </td>
                    <td
                      className="py-2 px-2 font-mono-tech text-right"
                      style={{ color: cacheRate >= 0.8 ? 'var(--status-working)' : 'var(--status-waiting)' }}
                    >
                      {formatPercent(cacheRate)}
                    </td>
                    <td className="py-2 px-2 font-mono-tech text-right" style={{ color: 'var(--text-secondary)' }}>
                      {formatNumber(requests)}
                    </td>
                    <td className="py-2 px-3 font-mono-tech text-right font-medium" style={{ color: 'var(--text-primary)' }}>
                      <span className="inline-flex items-center justify-end gap-1.5">
                        <span>{formatUsd(costUsd)}</span>
                        <CostSourceBadge costSource={costSource} />
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

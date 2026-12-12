import { roundMicroUsd } from '../../shared/modelPricing';
import type { TokenTimeRange, TokenUsageBucket, TokenUsageMetric } from '../types/pots';

export function selectTokenBucketsByRange(
  metric: TokenUsageMetric,
  range: TokenTimeRange,
): readonly TokenUsageBucket[] {
  switch (range) {
    case '24h':
      return metric.hourly24h;
    case '7d':
      return metric.daily7d;
    case '30d':
      return metric.daily30d;
    default: {
      const exhaustive: never = range;
      return exhaustive;
    }
  }
}

export function filterTokenBucketsByModel(
  buckets: readonly TokenUsageBucket[],
  modelFilter: string,
): readonly TokenUsageBucket[] {
  if (modelFilter === 'all') {
    return buckets;
  }
  return buckets.filter((bucket) => bucket.model === modelFilter);
}

interface MutableBucketAccumulator {
  bucketLabel: string;
  readonly timestamp: number;
  readonly models: Set<string>;
  requests: number;
  uncachedInputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  costUsd: number;
  lowCacheRequests: number;
  lowCacheCostUsd: number;
}

export function mergeTokenBucketsByTimestamp(
  bucketLists: readonly (readonly TokenUsageBucket[])[],
  modelFilter: string,
  mergedModelLabel: string,
): readonly TokenUsageBucket[] {
  const byTimestamp = new Map<number, MutableBucketAccumulator>();

  for (const list of bucketLists) {
    for (const bucket of list) {
      if (modelFilter !== 'all' && bucket.model !== modelFilter) {
        continue;
      }
      const existing = byTimestamp.get(bucket.timestamp);
      if (existing) {
        if (!existing.bucketLabel && bucket.bucketLabel) {
          existing.bucketLabel = bucket.bucketLabel;
        }
        existing.models.add(bucket.model);
        existing.requests += bucket.requests;
        existing.uncachedInputTokens += bucket.uncachedInputTokens;
        existing.cacheReadTokens += bucket.cacheReadTokens;
        existing.cacheWriteTokens += bucket.cacheWriteTokens;
        existing.outputTokens += bucket.outputTokens;
        existing.costUsd += bucket.costUsd;
        existing.lowCacheRequests += bucket.lowCacheRequests;
        existing.lowCacheCostUsd += bucket.lowCacheCostUsd;
        continue;
      }

      byTimestamp.set(bucket.timestamp, {
        bucketLabel: bucket.bucketLabel,
        timestamp: bucket.timestamp,
        models: new Set([bucket.model]),
        requests: bucket.requests,
        uncachedInputTokens: bucket.uncachedInputTokens,
        cacheReadTokens: bucket.cacheReadTokens,
        cacheWriteTokens: bucket.cacheWriteTokens,
        outputTokens: bucket.outputTokens,
        costUsd: bucket.costUsd,
        lowCacheRequests: bucket.lowCacheRequests,
        lowCacheCostUsd: bucket.lowCacheCostUsd,
      });
    }
  }

  return Array.from(byTimestamp.values())
    .sort((a, b) => a.timestamp - b.timestamp)
    .map((acc) => {
      const singleModel = acc.models.size === 1 ? Array.from(acc.models)[0] : undefined;
      return {
        bucketLabel: acc.bucketLabel,
        timestamp: acc.timestamp,
        model: singleModel ?? mergedModelLabel,
        requests: acc.requests,
        uncachedInputTokens: acc.uncachedInputTokens,
        cacheReadTokens: acc.cacheReadTokens,
        cacheWriteTokens: acc.cacheWriteTokens,
        outputTokens: acc.outputTokens,
        costUsd: roundMicroUsd(acc.costUsd),
        lowCacheRequests: acc.lowCacheRequests,
        lowCacheCostUsd: roundMicroUsd(acc.lowCacheCostUsd),
      };
    });
}

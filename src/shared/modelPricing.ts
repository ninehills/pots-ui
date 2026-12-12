import type { CostSource, ModelBillingKind } from './types/pots.js';

export interface ModelPriceTier {
  readonly abovePromptTokens: number;
  readonly inputPerMillionUsd: number;
  readonly outputPerMillionUsd: number;
  readonly cacheReadPerMillionUsd: number;
  readonly cacheWritePerMillionUsd: number;
}

export interface ModelPriceEntry {
  readonly canonicalId: string;
  readonly inputPerMillionUsd: number;
  readonly outputPerMillionUsd: number;
  readonly cacheReadPerMillionUsd: number;
  readonly cacheWritePerMillionUsd: number;
  readonly tiers?: readonly ModelPriceTier[];
  readonly source: 'models_dev' | 'fallback';
}

export interface TokenCostCalcInput {
  readonly model: string;
  readonly nativeCostUsd?: number;
  readonly uncachedInputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly outputTokens: number;
  readonly dynamicCatalog?: Readonly<Record<string, ModelPriceEntry>>;
}

export interface TokenCostCalcResult {
  readonly costUsd: number;
  readonly costSource: CostSource;
  readonly billingKind: ModelBillingKind;
  readonly matchedCanonicalId?: string;
}

const LOCAL_MODEL_PREFIX_PATTERN = /^(?:ollama|lmstudio|vllm|llamacpp|llama\.cpp|local)\//i;
const SUBSCRIPTION_PREFIX_PATTERN = /^(?:agy|claude-code|gemini-web)\//i;
const MAGPIE_SUBSCRIPTION_PATTERN = /^magpie\/(?:codex|gemini-web)\//i;

const TRAILING_BRACKET_PATTERN = /\s*\[[^\]]+\]$/;
const TRAILING_VARIANT_PATTERN = /:(?:thinking|fast|free|beta|exacto|nitro|online)$/;
const TRAILING_AT_DEFAULT_PATTERN = /@default$/;
const SNAPSHOT_LONG_DATE_PATTERN = /[@-]20\d{2}-?\d{2}-?\d{2}$/;
const SNAPSHOT_SHORT_DATE_PATTERN = /-\d{6}$/;
const SNAPSHOT_TAG_PATTERN = /-(?:latest|preview|exp)$/;

const ANTHROPIC_LEGACY_SWAPS: readonly (readonly [string, string])[] = [
  ['claude-3-5-sonnet', 'claude-sonnet-3-5'],
  ['claude-3-7-sonnet', 'claude-sonnet-3-7'],
  ['claude-3-5-haiku', 'claude-haiku-3-5'],
];

const GOOGLE_ROUTE_ALIASES: ReadonlySet<string> = new Set([
  'agy',
  'gemini-web',
  'ai-studio',
  'google-vertex',
  'google-decisions',
  'vertex',
]);

function fallbackEntry(
  canonicalId: string,
  inputPerMillionUsd: number,
  outputPerMillionUsd: number,
  cacheReadPerMillionUsd: number,
  cacheWritePerMillionUsd: number,
  tiers?: readonly ModelPriceTier[],
): ModelPriceEntry {
  return {
    canonicalId,
    inputPerMillionUsd,
    outputPerMillionUsd,
    cacheReadPerMillionUsd,
    cacheWritePerMillionUsd,
    ...(tiers && tiers.length > 0 ? { tiers } : {}),
    source: 'fallback',
  };
}

const BUILTIN_ENTRIES: readonly ModelPriceEntry[] = [
  fallbackEntry('google/gemini-4-carbon', 4.0, 20.0, 0.2, 0.0),
  fallbackEntry('google/gemini-4-argon', 4.0, 20.0, 0.2, 0.0),
  fallbackEntry('google/gemini-4-neon', 3.0, 15.0, 0.15, 0.0),
  fallbackEntry('google/gemini-4-hydrogen', 1.5, 7.5, 0.075, 0.0),
  fallbackEntry('google/gemini-3.1-pro-preview', 2.0, 12.0, 0.2, 0.0, [
    {
      abovePromptTokens: 200_000,
      inputPerMillionUsd: 4.0,
      outputPerMillionUsd: 18.0,
      cacheReadPerMillionUsd: 0.4,
      cacheWritePerMillionUsd: 0.0,
    },
  ]),
  fallbackEntry('google/gemini-3.8-flash', 0.75, 3.75, 0.075, 0.0),
  fallbackEntry('google/gemini-2.5-pro', 1.25, 10.0, 0.125, 0.0, [
    {
      abovePromptTokens: 200_000,
      inputPerMillionUsd: 2.5,
      outputPerMillionUsd: 15.0,
      cacheReadPerMillionUsd: 0.25,
      cacheWritePerMillionUsd: 0.0,
    },
  ]),
  fallbackEntry('google/gemini-2.5-flash', 0.3, 2.5, 0.03, 0.0),
  fallbackEntry('google/gemini-decision-1', 0.1, 0.0, 0.0, 0.0),
  fallbackEntry('anthropic/claude-fable-5-2', 8.0, 40.0, 0.2, 10.0),
  fallbackEntry('anthropic/claude-fable-5-1', 10.0, 50.0, 0.25, 12.5),
  fallbackEntry('anthropic/claude-fable-5', 10.0, 50.0, 1.0, 12.5),
  fallbackEntry('anthropic/claude-opus-5-5', 4.0, 20.0, 0.2, 5.0),
  fallbackEntry('anthropic/claude-opus-5', 5.0, 25.0, 0.5, 6.25),
  fallbackEntry('anthropic/claude-opus-4-6', 5.0, 25.0, 0.5, 6.25),
  fallbackEntry('anthropic/claude-opus-4-5', 5.0, 25.0, 0.5, 6.25),
  fallbackEntry('anthropic/claude-opus-4-1', 15.0, 75.0, 1.5, 18.75),
  fallbackEntry('anthropic/claude-sonnet-5-5', 2.0, 10.0, 0.1, 2.5),
  fallbackEntry('anthropic/claude-sonnet-5', 2.0, 10.0, 0.2, 2.5),
  fallbackEntry('anthropic/claude-sonnet-4-6', 3.0, 15.0, 0.3, 3.75),
  fallbackEntry('anthropic/claude-sonnet-4-5', 3.0, 15.0, 0.3, 3.75, [
    {
      abovePromptTokens: 200_000,
      inputPerMillionUsd: 6.0,
      outputPerMillionUsd: 22.5,
      cacheReadPerMillionUsd: 0.6,
      cacheWritePerMillionUsd: 7.5,
    },
  ]),
  fallbackEntry('anthropic/claude-haiku-4-5', 1.0, 5.0, 0.1, 1.25),
  fallbackEntry('openai/gpt-6.3-astra', 8.0, 40.0, 0.4, 10.0, [
    {
      abovePromptTokens: 272_000,
      inputPerMillionUsd: 16.0,
      outputPerMillionUsd: 60.0,
      cacheReadPerMillionUsd: 0.8,
      cacheWritePerMillionUsd: 20.0,
    },
  ]),
  fallbackEntry('openai/gpt-6.2-astra', 8.0, 40.0, 0.4, 10.0, [
    {
      abovePromptTokens: 272_000,
      inputPerMillionUsd: 16.0,
      outputPerMillionUsd: 60.0,
      cacheReadPerMillionUsd: 0.8,
      cacheWritePerMillionUsd: 20.0,
    },
  ]),
  fallbackEntry('openai/gpt-6-astra', 10.0, 50.0, 1.0, 12.5, [
    {
      abovePromptTokens: 272_000,
      inputPerMillionUsd: 20.0,
      outputPerMillionUsd: 75.0,
      cacheReadPerMillionUsd: 2.0,
      cacheWritePerMillionUsd: 25.0,
    },
  ]),
  fallbackEntry('openai/gpt-6.2-sol', 2.0, 10.0, 0.1, 2.5, [
    {
      abovePromptTokens: 272_000,
      inputPerMillionUsd: 4.0,
      outputPerMillionUsd: 15.0,
      cacheReadPerMillionUsd: 0.2,
      cacheWritePerMillionUsd: 5.0,
    },
  ]),
  fallbackEntry('openai/gpt-6.1-sol', 2.0, 10.0, 0.1, 2.5, [
    {
      abovePromptTokens: 272_000,
      inputPerMillionUsd: 4.0,
      outputPerMillionUsd: 15.0,
      cacheReadPerMillionUsd: 0.2,
      cacheWritePerMillionUsd: 5.0,
    },
  ]),
  fallbackEntry('openai/gpt-6.1-terra', 1.0, 5.0, 0.05, 1.25, [
    {
      abovePromptTokens: 272_000,
      inputPerMillionUsd: 2.0,
      outputPerMillionUsd: 7.5,
      cacheReadPerMillionUsd: 0.1,
      cacheWritePerMillionUsd: 2.5,
    },
  ]),
  fallbackEntry('openai/gpt-6-luna', 0.1, 0.5, 0.01, 0.125),
  fallbackEntry('openai/gpt-5', 1.25, 10.0, 0.125, 0.0),
  fallbackEntry('openai/gpt-4.1', 2.0, 8.0, 0.5, 0.0),
  fallbackEntry('openai/o3', 2.0, 8.0, 0.5, 0.0),
  fallbackEntry('typesafe/jev-latest', 0.042, 0.0, 0.0, 0.0),
  fallbackEntry('deepseek/deepseek-chat', 0.28, 0.42, 0.028, 0.0),
  fallbackEntry('deepseek/deepseek-reasoner', 0.28, 0.42, 0.028, 0.0),
];

function buildBuiltinPriceMap(): Readonly<Record<string, ModelPriceEntry>> {
  const map: Record<string, ModelPriceEntry> = {};
  for (const entry of BUILTIN_ENTRIES) {
    const lowerCanonical = entry.canonicalId.toLowerCase();
    map[lowerCanonical] = entry;
    const slashIdx = lowerCanonical.indexOf('/');
    if (slashIdx > 0) {
      const bare = lowerCanonical.slice(slashIdx + 1);
      if (!map[bare]) {
        map[bare] = entry;
      }
    }
  }
  return map;
}

export const BUILTIN_MODEL_PRICES: Readonly<Record<string, ModelPriceEntry>> = buildBuiltinPriceMap();

export function roundMicroUsd(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.round(value * 1e6) / 1e6;
}

export function resolveModelBillingKind(rawModel: string): ModelBillingKind {
  const normalized = rawModel.trim();
  if (LOCAL_MODEL_PREFIX_PATTERN.test(normalized)) {
    return 'local';
  }
  if (
    SUBSCRIPTION_PREFIX_PATTERN.test(normalized) ||
    MAGPIE_SUBSCRIPTION_PATTERN.test(normalized) ||
    normalized.toLowerCase().includes('-plan/')
  ) {
    return 'subscription';
  }
  return 'api-key';
}

function inferVendorFromModelName(bareModel: string): string | undefined {
  if (bareModel.startsWith('claude-')) {
    return 'anthropic';
  }
  if (
    bareModel.startsWith('gpt-') ||
    bareModel.startsWith('o1') ||
    bareModel.startsWith('o3') ||
    bareModel.startsWith('o4') ||
    bareModel.startsWith('codex')
  ) {
    return 'openai';
  }
  if (bareModel.startsWith('gemini-')) {
    return 'google';
  }
  if (bareModel.startsWith('jev-')) {
    return 'typesafe';
  }
  if (bareModel.startsWith('deepseek-')) {
    return 'deepseek';
  }
  return undefined;
}

function mapVendorAlias(vendor: string, bareModel: string): string {
  const inferred = inferVendorFromModelName(bareModel);
  if (vendor === 'codex') {
    return 'openai';
  }
  if (GOOGLE_ROUTE_ALIASES.has(vendor)) {
    return inferred ?? 'google';
  }
  return vendor;
}

function expandModelVariants(key: string): string[] {
  const results: string[] = [];
  const seen = new Set<string>();
  const add = (value: string): void => {
    if (value.length > 0 && !seen.has(value)) {
      seen.add(value);
      results.push(value);
    }
  };

  add(key);

  const withoutLongDate = key.replace(SNAPSHOT_LONG_DATE_PATTERN, '');
  add(withoutLongDate);
  const withoutShortDate = withoutLongDate.replace(SNAPSHOT_SHORT_DATE_PATTERN, '');
  add(withoutShortDate);
  const withoutTag = withoutShortDate.replace(SNAPSHOT_TAG_PATTERN, '');
  add(withoutTag);

  const snapshot = [...results];
  for (const item of snapshot) {
    const slashIdx = item.lastIndexOf('/');
    const prefix = slashIdx >= 0 ? item.slice(0, slashIdx + 1) : '';
    const modelPart = slashIdx >= 0 ? item.slice(slashIdx + 1) : item;

    const dotToDash = modelPart.replace(/(\d)\.(\d)/g, '$1-$2');
    if (dotToDash !== modelPart) {
      add(`${prefix}${dotToDash}`);
    }

    const dashToDot = modelPart.replace(/(?<=(?:gpt|gemini|claude-[a-z]+)-)(\d+)-(\d+)(?=$|-)/g, '$1.$2');
    if (dashToDot !== modelPart) {
      add(`${prefix}${dashToDot}`);
    }

    for (const [left, right] of ANTHROPIC_LEGACY_SWAPS) {
      if (modelPart.includes(left)) {
        add(`${prefix}${modelPart.replace(left, right)}`);
      }
      if (modelPart.includes(right)) {
        add(`${prefix}${modelPart.replace(right, left)}`);
      }
    }
  }

  return results;
}

export function buildModelLookupCandidates(rawModel: string): readonly string[] {
  let cleaned = rawModel.trim().toLowerCase();
  if (cleaned.length === 0) {
    return [];
  }

  let prev = '';
  while (prev !== cleaned) {
    prev = cleaned;
    cleaned = cleaned
      .replace(TRAILING_BRACKET_PATTERN, '')
      .replace(TRAILING_VARIANT_PATTERN, '')
      .replace(TRAILING_AT_DEFAULT_PATTERN, '')
      .trim();
  }

  const rawParts = cleaned.split('/').filter((segment) => segment.length > 0);
  if (rawParts.length === 0) {
    return [];
  }

  const parts: string[] = [];
  for (let i = 0; i < rawParts.length; i += 1) {
    const seg = rawParts[i];
    if (seg === 'models' && i > 0 && i < rawParts.length - 1) {
      continue;
    }
    parts.push(seg);
  }

  const bareModel = parts[parts.length - 1];
  const baseKeys: string[] = [];
  const seenBase = new Set<string>();
  const pushBase = (value: string): void => {
    if (value.length > 0 && !seenBase.has(value)) {
      seenBase.add(value);
      baseKeys.push(value);
    }
  };

  pushBase(parts.join('/'));

  if (parts.length >= 2) {
    const vendor = parts[parts.length - 2];
    pushBase(`${vendor}/${bareModel}`);
    const mappedVendor = mapVendorAlias(vendor, bareModel);
    if (mappedVendor !== vendor) {
      pushBase(`${mappedVendor}/${bareModel}`);
    }
  }

  const inferredVendor = inferVendorFromModelName(bareModel);
  if (inferredVendor) {
    pushBase(`${inferredVendor}/${bareModel}`);
  }

  pushBase(bareModel);

  const candidates: string[] = [];
  const seen = new Set<string>();
  for (const base of baseKeys) {
    for (const variant of expandModelVariants(base)) {
      if (!seen.has(variant)) {
        seen.add(variant);
        candidates.push(variant);
      }
    }
  }

  return candidates;
}

export function resolveModelPriceEntry(
  rawModel: string,
  dynamicCatalog?: Readonly<Record<string, ModelPriceEntry>>,
): ModelPriceEntry | undefined {
  const candidates = buildModelLookupCandidates(rawModel);
  if (candidates.length === 0) {
    return undefined;
  }

  if (dynamicCatalog) {
    for (const key of candidates) {
      const hit = dynamicCatalog[key];
      if (hit) {
        return hit;
      }
    }
  }

  for (const key of candidates) {
    const hit = BUILTIN_MODEL_PRICES[key];
    if (hit) {
      return hit;
    }
  }

  return undefined;
}

export function calculateTokenUsageCost(input: TokenCostCalcInput): TokenCostCalcResult {
  const billingKind = resolveModelBillingKind(input.model);

  if (
    input.nativeCostUsd !== undefined &&
    Number.isFinite(input.nativeCostUsd) &&
    input.nativeCostUsd > 0
  ) {
    return {
      costUsd: input.nativeCostUsd,
      costSource: 'native',
      billingKind,
    };
  }

  if (billingKind === 'local') {
    return {
      costUsd: 0,
      costSource: 'local_free',
      billingKind,
    };
  }

  const uncachedInput = Math.max(0, input.uncachedInputTokens);
  const cacheRead = Math.max(0, input.cacheReadTokens);
  const cacheWrite = Math.max(0, input.cacheWriteTokens);
  const output = Math.max(0, input.outputTokens);

  if (uncachedInput + cacheRead + cacheWrite + output <= 0) {
    return {
      costUsd: 0,
      costSource: input.nativeCostUsd === 0 ? 'native' : 'unknown',
      billingKind,
    };
  }

  const entry = resolveModelPriceEntry(input.model, input.dynamicCatalog);
  if (!entry) {
    return {
      costUsd: 0,
      costSource: 'unknown',
      billingKind,
    };
  }

  const promptTokens = uncachedInput + cacheRead + cacheWrite;
  let rate: {
    readonly inputPerMillionUsd: number;
    readonly outputPerMillionUsd: number;
    readonly cacheReadPerMillionUsd: number;
    readonly cacheWritePerMillionUsd: number;
  } = entry;

  if (entry.tiers && entry.tiers.length > 0) {
    let matchedTier: ModelPriceTier | undefined;
    for (const tier of entry.tiers) {
      if (promptTokens > tier.abovePromptTokens) {
        if (!matchedTier || tier.abovePromptTokens > matchedTier.abovePromptTokens) {
          matchedTier = tier;
        }
      }
    }
    if (matchedTier) {
      rate = matchedTier;
    }
  }

  const costUsd =
    (uncachedInput * rate.inputPerMillionUsd +
      output * rate.outputPerMillionUsd +
      cacheRead * rate.cacheReadPerMillionUsd +
      cacheWrite * rate.cacheWritePerMillionUsd) /
    1_000_000;

  return {
    costUsd,
    costSource: entry.source,
    billingKind,
    matchedCanonicalId: entry.canonicalId,
  };
}

export function mergeCostSources(
  sources: readonly (CostSource | undefined)[],
): CostSource | undefined {
  let hasNative = false;
  let hasModelsDev = false;
  let hasFallback = false;
  let hasLocalFree = false;
  let hasUnknown = false;

  for (const src of sources) {
    switch (src) {
      case 'native':
        hasNative = true;
        break;
      case 'models_dev':
        hasModelsDev = true;
        break;
      case 'fallback':
        hasFallback = true;
        break;
      case 'local_free':
        hasLocalFree = true;
        break;
      case 'unknown':
        hasUnknown = true;
        break;
      default:
        break;
    }
  }

  const hasEstimated = hasModelsDev || hasFallback;
  if (hasNative && !hasEstimated) {
    return 'native';
  }
  if (hasModelsDev) {
    return 'models_dev';
  }
  if (hasFallback) {
    return 'fallback';
  }
  if (hasLocalFree) {
    return 'local_free';
  }
  if (hasUnknown) {
    return 'unknown';
  }
  return undefined;
}

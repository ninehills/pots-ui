import type {
  ActiveChildTask,
  Bot,
  BotConfigBundle,
  BotDetailBundle,
  BotRoutineRecord,
  BotTimerRecord,
  BotWakeRecord,
  ChannelMessage,
  ChannelPlaceItem,
  ConversationHistory,
  Host,
  InterBotMessage,
  LiveSession,
  MemoryIndexItem,
  ModelTokenDistribution,
  SpanNode,
  SpanTrace,
  TokenUsageBucket,
  TokenUsageMetric,
} from '../types/pots';
import { BASE_NOW_MS } from '../utils/format';
import { buildBotDeepDataset } from './deepSessions';
import { INITIAL_CHANNELS } from './hostsAndBots';

const SEC = 1_000;
const MIN = 60 * SEC;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

const CHANNEL_BY_ID = new Map(INITIAL_CHANNELS.map((ch) => [ch.id, ch]));

const SHARED_MEMORIES: readonly MemoryIndexItem[] = [
  {
    title: 'Owner Lead-Dev',
    fileName: 'owner-lead-dev.md',
    summary:
      'Lead-Dev (@lead_dev), Asia/Shanghai, Chinese; Slack @U09LEAD01, Discord @1901002003004005900; prefers concise tables and verifiable references.',
    scope: 'shared',
  },
  {
    title: 'Port Allocation Policy',
    fileName: 'port-policy.md',
    summary:
      '本地项目预览端口按 10 端口一段登记于 ~/workspace/memory/INDEX.md，pots-ui 分配段 18140-18149。',
    scope: 'shared',
  },
];

export const GLOBAL_INTER_BOT_MESSAGES: readonly InterBotMessage[] = [
  {
    id: 'ibm-01',
    workflowId: 'wf-run02',
    workflowTitle: 'Run 20261212-run02 · 展开式 Channel 拓扑与 Trace 状态机整改',
    timestamp: BASE_NOW_MS - 36 * MIN,
    fromBotId: 'leader-mba',
    toBotId: 'orchestrator-mba',
    viaChannel: 'discord',
    placeAddress: 'discord:#1901002003004005001',
    placeDisplayName: '#develop-mba',
    dispatchTag: 'DISPATCH',
    wakeDecision: 'mention',
    contentPreview:
      '交付 Run 02 goal.md：根治 Trace 卡片点击回滚、展开首页具体邮箱与频道端点、基于本机脱敏样本充实 Mock 数据。',
    traceId: 'tr-orch-01',
  },
  {
    id: 'ibm-02',
    workflowId: 'wf-run02',
    workflowTitle: 'Run 20261212-run02 · 展开式 Channel 拓扑与 Trace 状态机整改',
    timestamp: BASE_NOW_MS - 31 * MIN,
    fromBotId: 'orchestrator-mba',
    toBotId: 'architect-mba',
    viaChannel: 'discord',
    placeAddress: 'discord:#1901002003004005001',
    placeDisplayName: '#develop-mba',
    dispatchTag: 'DISPATCH',
    wakeDecision: 'mention',
    contentPreview:
      'Phase 1：输出 architect-v2.md 冻结两级重心排序坐标、一次性焦点意图状态机与脱敏采样对照表，同步更新 pots-ui-prd.md。',
    traceId: 'tr-arch-01',
  },
  {
    id: 'ibm-03',
    workflowId: 'wf-run02',
    workflowTitle: 'Run 20261212-run02 · 展开式 Channel 拓扑与 Trace 状态机整改',
    timestamp: BASE_NOW_MS - 19 * MIN,
    fromBotId: 'architect-mba',
    toBotId: 'orchestrator-mba',
    viaChannel: 'discord',
    placeAddress: 'discord:#1901002003004005001',
    placeDisplayName: '#develop-mba',
    dispatchTag: 'DONE',
    wakeDecision: 'mention',
    contentPreview:
      'Phase 1 完成：外部连线交叉由 60 降至 7（降幅 88.3%），冻结 6 平台分组 12 具名端点与 3 列直面主机栈布局。',
    traceId: 'tr-arch-01',
  },
  {
    id: 'ibm-04',
    workflowId: 'wf-run02',
    workflowTitle: 'Run 20261212-run02 · 展开式 Channel 拓扑与 Trace 状态机整改',
    timestamp: BASE_NOW_MS - 15 * MIN,
    fromBotId: 'orchestrator-mba',
    toBotId: 'ui-mba',
    viaChannel: 'discord',
    placeAddress: 'discord:#1901002003004005001',
    placeDisplayName: '#develop-mba',
    dispatchTag: 'DISPATCH',
    wakeDecision: 'mention',
    contentPreview:
      'Phase 2：读取 briefs/ui-v2.md 与 reports/architect-v2.md，落地三项整改并通过 tsc、build 与脱敏正则零命中审计。',
    traceId: 'tr-ui-mba-01',
  },
  {
    id: 'ibm-05',
    workflowId: 'wf-run02',
    workflowTitle: 'Run 20261212-run02 · 展开式 Channel 拓扑与 Trace 状态机整改',
    timestamp: BASE_NOW_MS - 11 * MIN,
    fromBotId: 'orchestrator-mba',
    toBotId: 'tester-mba',
    viaChannel: 'pots-cli',
    placeAddress: 'pots:wake/tester-mba',
    placeDisplayName: 'pots wake --bot tester-mba',
    dispatchTag: 'WAKE',
    wakeDecision: 'heard',
    contentPreview:
      '预热 ego-browser 并保持 VNC :5901 就绪，待 Phase 3A 通过后直接刷新 18140 预览执行 Trace 切换与双分辨率截图回归。',
    traceId: 'tr-orch-02',
  },
  {
    id: 'ibm-06',
    workflowId: 'wf-ops-sync',
    workflowTitle: '日常网关巡检与静态复核协同',
    timestamp: BASE_NOW_MS - 48 * MIN,
    fromBotId: 'orchestrator-mba',
    toBotId: 'verifier-mba',
    viaChannel: 'discord',
    placeAddress: 'discord:#1901002003004005001',
    placeDisplayName: '#develop-mba',
    dispatchTag: 'PASS',
    wakeDecision: 'mention',
    contentPreview:
      'Run 01 终轮静态审查 [PASS]，零 any、零违规注释、零受保护契约越界修改。',
    traceId: 'tr-ver-01',
  },
  {
    id: 'ibm-07',
    workflowId: 'wf-ops-sync',
    workflowTitle: '日常网关巡检与静态复核协同',
    timestamp: BASE_NOW_MS - 26 * MIN,
    fromBotId: 'ops-mba',
    toBotId: 'orchestrator-mba',
    viaChannel: 'discord',
    placeAddress: 'discord:#1901002003004005001',
    placeDisplayName: '#develop-mba',
    dispatchTag: 'DONE',
    wakeDecision: 'mention',
    contentPreview:
      '网关采样完成：gateway PID 4115 (v0.9.3, pagePort 65391) 运行正常，9/9 control.sock 响应均 < 12ms。',
    traceId: 'tr-ops-01',
  },
  {
    id: 'ibm-08',
    workflowId: 'wf-mail-relay',
    workflowTitle: '邮件与日程分流协同（mbp）',
    timestamp: BASE_NOW_MS - 21 * MIN,
    fromBotId: 'mail-triage',
    toBotId: 'exec-assistant',
    viaChannel: 'pots-cli',
    placeAddress: 'pots:chat/exec-assistant',
    placeDisplayName: 'pots chat relay',
    dispatchTag: 'DISPATCH',
    wakeDecision: 'dm',
    contentPreview:
      '从 triage@ninehills.example 筛出 2 封高优先级供应商账单（billing@vendor.example）与云告警邮件，附摘要转交排期。',
    traceId: 'tr-exec-01',
  },
  {
    id: 'ibm-09',
    workflowId: 'wf-mail-relay',
    workflowTitle: '邮件与日程分流协同（mbp）',
    timestamp: BASE_NOW_MS - 19 * MIN,
    fromBotId: 'exec-assistant',
    toBotId: 'mail-triage',
    viaChannel: 'slack',
    placeAddress: 'slack:#C09OPS02',
    placeDisplayName: '#ops-triage',
    dispatchTag: 'DONE',
    wakeDecision: 'mention',
    contentPreview:
      '已将议程同步至产研周会协同群并通过 exec@ninehills.example 发出确认回执，账单已归档至财务待核。',
    traceId: 'tr-exec-02',
  },
];

const HOURLY_ACTIVITY_PROFILE: readonly number[] = [
  0.24, 0.21, 0.19, 0.18, 0.20, 0.26,
  0.42, 0.68, 0.96, 1.32, 1.54, 1.44,
  0.94, 0.88, 1.46, 1.78, 1.86, 1.62,
  1.18, 0.92, 0.78, 0.62, 0.44, 0.32,
];

const DAILY_7D_PROFILE: readonly number[] = [0.62, 1.18, 1.34, 1.52, 1.41, 0.74, 1.05];

const DAILY_30D_PROFILE: readonly number[] = [
  0.72, 1.12, 1.28, 0.85, 1.44,
  1.58, 0.92, 0.68, 1.24, 1.48,
  1.66, 1.08, 0.78, 1.36, 1.52,
];

function hashBotId(botId: string): number {
  let acc = 0;
  for (let i = 0; i < botId.length; i += 1) {
    acc = (acc * 31 + botId.charCodeAt(i)) % 10_007;
  }
  return acc;
}

function getTracePrefix(botId: string): string {
  switch (botId) {
    case 'orchestrator-mba':
      return 'tr-orch';
    case 'architect-mba':
      return 'tr-arch';
    case 'ops-mba':
      return 'tr-ops';
    case 'exec-assistant':
      return 'tr-exec';
    case 'verifier-mba':
      return 'tr-ver';
    default:
      return `tr-${botId}`;
  }
}

export function getTraceOwnerBotId(traceId: string): string | null {
  if (traceId.startsWith('tr-orch-')) return 'orchestrator-mba';
  if (traceId.startsWith('tr-arch-')) return 'architect-mba';
  if (traceId.startsWith('tr-ops-')) return 'ops-mba';
  if (traceId.startsWith('tr-exec-')) return 'exec-assistant';
  if (traceId.startsWith('tr-ver-')) return 'verifier-mba';
  const match = /^tr-(.+)-(?:01|02|03)$/.exec(traceId);
  return match ? match[1] ?? null : null;
}

function getPrimaryPlaceAddress(bot: Bot): string {
  for (const ch of bot.channels) {
    if (ch.type === 'terminal') continue;
    const firstEndpointId = ch.endpointIds?.[0];
    if (firstEndpointId) {
      const endpoint = CHANNEL_BY_ID.get(firstEndpointId);
      if (endpoint) return endpoint.placeAddress;
    }
    if (ch.wakeFrom?.[0]) return ch.wakeFrom[0];
  }
  return 'discord:#1901002003004005001';
}

function buildTokenBuckets(
  bot: Bot,
  mode: '24h' | '7d' | '30d',
): readonly TokenUsageBucket[] {
  const count = mode === '24h' ? 24 : mode === '7d' ? 7 : 15;
  const stepMs = mode === '24h' ? HOUR : mode === '7d' ? DAY : 2 * DAY;
  const seed = hashBotId(bot.id);

  const rawWeights: number[] = [];
  const timestamps: number[] = [];
  for (let i = count - 1; i >= 0; i--) {
    const ts = BASE_NOW_MS - i * stepMs;
    timestamps.push(ts);
    const date = new Date(ts);
    const idx = count - 1 - i;
    const baseProfile =
      mode === '24h'
        ? HOURLY_ACTIVITY_PROFILE[date.getHours()] ?? 1
        : mode === '7d'
          ? DAILY_7D_PROFILE[idx % DAILY_7D_PROFILE.length] ?? 1
          : DAILY_30D_PROFILE[idx % DAILY_30D_PROFILE.length] ?? 1;
    const jitter = 0.88 + (((seed * 7 + idx * 13) % 25) / 100);
    rawWeights.push(baseProfile * jitter);
  }

  const weightSum = rawWeights.reduce((sum, w) => sum + w, 0) || 1;
  const totalMultiplier = mode === '24h' ? 1 : mode === '7d' ? 6.5 : 24;

  const buckets: TokenUsageBucket[] = [];
  for (let idx = 0; idx < count; idx++) {
    const ts = timestamps[idx] ?? BASE_NOW_MS;
    const date = new Date(ts);
    const label =
      mode === '24h'
        ? `${String(date.getHours()).padStart(2, '0')}:00`
        : `${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

    const share = ((rawWeights[idx] ?? 1) / weightSum) * totalMultiplier;
    const totalInput = Math.max(4_000, Math.round(bot.tokenSummary24h.totalInputTokens * share));
    const baseCacheRatio =
      bot.tokenSummary24h.totalInputTokens > 0
        ? bot.tokenSummary24h.cacheReadTokens / bot.tokenSummary24h.totalInputTokens
        : 0.86;
    const cacheJitter = (((idx + seed) % 5) - 2) * 0.012;
    const cacheRatio = Math.min(0.95, Math.max(0.58, baseCacheRatio + cacheJitter));
    const cacheRead = Math.round(totalInput * cacheRatio);
    const cacheWriteRatio =
      bot.tokenSummary24h.totalInputTokens > 0
        ? bot.tokenSummary24h.cacheWriteTokens / bot.tokenSummary24h.totalInputTokens
        : 0.045;
    const cacheWrite = Math.round(totalInput * Math.min(0.18, cacheWriteRatio));
    const uncachedInput = Math.max(600, totalInput - cacheRead - cacheWrite);
    const output = Math.max(400, Math.round(bot.tokenSummary24h.outputTokens * share));
    const requests = Math.max(
      mode === '24h' && (rawWeights[idx] ?? 1) < 0.3 ? 0 : 1,
      Math.round(bot.tokenSummary24h.requestsCount * share),
    );
    const costUsd = Number((bot.tokenSummary24h.costUsd * share).toFixed(3));
    const lowCacheRequests =
      bot.status === 'error' && idx % 2 === 0
        ? Math.max(1, Math.round(requests * 0.32))
        : requests > 0 && (idx + seed) % 6 === 0
          ? 1
          : 0;
    const lowCacheCostUsd = lowCacheRequests > 0 ? Number((costUsd * 0.28).toFixed(3)) : 0;

    buckets.push({
      bucketLabel: label,
      timestamp: ts,
      botId: bot.id,
      model: bot.model,
      requests,
      uncachedInputTokens: uncachedInput,
      cacheReadTokens: cacheRead,
      cacheWriteTokens: cacheWrite,
      outputTokens: output,
      costUsd,
      lowCacheRequests,
      lowCacheCostUsd,
    });
  }
  return buckets;
}

export function getBillingKind(model: string): 'subscription' | 'api-key' | 'local' {
  if (model.startsWith('agy/')) return 'subscription';
  if (model.startsWith('ollama/')) return 'local';
  return 'api-key';
}

export function buildTokenUsageForBot(bot: Bot): TokenUsageMetric {
  const hourly24h = buildTokenBuckets(bot, '24h');
  const daily7d = buildTokenBuckets(bot, '7d');
  const daily30d = buildTokenBuckets(bot, '30d');
  const uncached = Math.max(
    4_000,
    bot.tokenSummary24h.totalInputTokens -
      bot.tokenSummary24h.cacheReadTokens -
      bot.tokenSummary24h.cacheWriteTokens,
  );
  const byModel: readonly ModelTokenDistribution[] = [
    {
      model: bot.model,
      billingKind: getBillingKind(bot.model),
      requests: bot.tokenSummary24h.requestsCount,
      uncachedInputTokens: uncached,
      cacheReadTokens: bot.tokenSummary24h.cacheReadTokens,
      cacheWriteTokens: bot.tokenSummary24h.cacheWriteTokens,
      outputTokens: bot.tokenSummary24h.outputTokens,
      equivalentCostUsd: bot.tokenSummary24h.costUsd,
    },
  ];
  return { hourly24h, daily7d, daily30d, byModel };
}

export function buildGlobalTokenUsage(bots: readonly Bot[]): TokenUsageMetric {
  const perBot = bots.map((bot) => buildTokenUsageForBot(bot));

  const mergeBuckets = (
    selector: (m: TokenUsageMetric) => readonly TokenUsageBucket[],
  ): readonly TokenUsageBucket[] => {
    const first = perBot[0];
    if (!first) return [];
    const baseList = selector(first);
    return baseList.map((base, idx) => {
      let requests = 0;
      let uncachedInputTokens = 0;
      let cacheReadTokens = 0;
      let cacheWriteTokens = 0;
      let outputTokens = 0;
      let costUsd = 0;
      let lowCacheRequests = 0;
      let lowCacheCostUsd = 0;

      for (const metric of perBot) {
        const b = selector(metric)[idx];
        if (!b) continue;
        requests += b.requests;
        uncachedInputTokens += b.uncachedInputTokens;
        cacheReadTokens += b.cacheReadTokens;
        cacheWriteTokens += b.cacheWriteTokens;
        outputTokens += b.outputTokens;
        costUsd += b.costUsd;
        lowCacheRequests += b.lowCacheRequests;
        lowCacheCostUsd += b.lowCacheCostUsd;
      }

      return {
        bucketLabel: base.bucketLabel,
        timestamp: base.timestamp,
        model: 'cluster-all',
        requests,
        uncachedInputTokens,
        cacheReadTokens,
        cacheWriteTokens,
        outputTokens,
        costUsd: Number(costUsd.toFixed(2)),
        lowCacheRequests,
        lowCacheCostUsd: Number(lowCacheCostUsd.toFixed(2)),
      };
    });
  };

  const modelMap = new Map<string, ModelTokenDistribution>();
  for (const bot of bots) {
    const uncached = Math.max(
      4_000,
      bot.tokenSummary24h.totalInputTokens -
        bot.tokenSummary24h.cacheReadTokens -
        bot.tokenSummary24h.cacheWriteTokens,
    );
    const existing = modelMap.get(bot.model);
    if (existing) {
      modelMap.set(bot.model, {
        ...existing,
        requests: existing.requests + bot.tokenSummary24h.requestsCount,
        uncachedInputTokens: existing.uncachedInputTokens + uncached,
        cacheReadTokens: existing.cacheReadTokens + bot.tokenSummary24h.cacheReadTokens,
        cacheWriteTokens: existing.cacheWriteTokens + bot.tokenSummary24h.cacheWriteTokens,
        outputTokens: existing.outputTokens + bot.tokenSummary24h.outputTokens,
        equivalentCostUsd: Number((existing.equivalentCostUsd + bot.tokenSummary24h.costUsd).toFixed(2)),
      });
    } else {
      modelMap.set(bot.model, {
        model: bot.model,
        billingKind: getBillingKind(bot.model),
        requests: bot.tokenSummary24h.requestsCount,
        uncachedInputTokens: uncached,
        cacheReadTokens: bot.tokenSummary24h.cacheReadTokens,
        cacheWriteTokens: bot.tokenSummary24h.cacheWriteTokens,
        outputTokens: bot.tokenSummary24h.outputTokens,
        equivalentCostUsd: Number(bot.tokenSummary24h.costUsd.toFixed(2)),
      });
    }
  }

  return {
    hourly24h: mergeBuckets((m) => m.hourly24h),
    daily7d: mergeBuckets((m) => m.daily7d),
    daily30d: mergeBuckets((m) => m.daily30d),
    byModel: Array.from(modelMap.values()).sort(
      (a, b) =>
        b.cacheReadTokens + b.uncachedInputTokens + b.outputTokens -
        (a.cacheReadTokens + a.uncachedInputTokens + a.outputTokens),
    ),
  };
}

function buildActiveChildren(bot: Bot): readonly ActiveChildTask[] {
  if (bot.id === 'orchestrator-mba') {
    return [
      {
        id: 'c-208',
        conversationId: 'conv-208',
        title: '监控 Run 02 Phase 2 前端原型交付与三关验收队列',
        model: 'agy/gemini-4-neon',
        thinking: 'xhigh',
        status: 'running',
        startedAt: BASE_NOW_MS - 142 * SEC,
        place: 'discord:#1901002003004005001',
        currentTool: {
          toolName: 'run_command',
          commandPreview: 'git status --short && ls -la prototype/src/components/topology',
          runningSince: BASE_NOW_MS - 14 * SEC,
          lastOutputLine: 'awaiting ui-v2.md report & verifier-mba Phase 3A dispatch',
          lastOutputAt: BASE_NOW_MS - 3 * SEC,
        },
        waitingMessagesCount: 1,
      },
      {
        id: 'c-209',
        conversationId: 'conv-209',
        parentChildId: 'c-208',
        title: '校验 prototype 脱敏正则与 18140 端口健康探针',
        model: 'agy/gemini-4-hydrogen',
        thinking: 'high',
        status: 'running',
        startedAt: BASE_NOW_MS - 46 * SEC,
        place: 'discord:#1901002003004005001',
        currentTool: {
          toolName: 'run_command',
          commandPreview: 'lsof -i:18140-18149 -n -P',
          runningSince: BASE_NOW_MS - 8 * SEC,
          lastOutputLine: 'port 18140 listening (pots-ui preview, 0 conflicts)',
          lastOutputAt: BASE_NOW_MS - 2 * SEC,
        },
        waitingMessagesCount: 0,
      },
    ];
  }

  if (bot.id === 'architect-mba') {
    return [
      {
        id: 'c-114',
        conversationId: 'conv-114',
        title: '核验展开式 Channel 拓扑重心排序与线段交叉数测算',
        model: 'agy/gemini-4-carbon',
        thinking: 'xhigh',
        status: 'running',
        startedAt: BASE_NOW_MS - 94 * SEC,
        place: 'discord:#1901002003004005001',
        currentTool: {
          toolName: 'run_command',
          commandPreview: 'node scripts/check-barycenter-crossings.mjs',
          runningSince: BASE_NOW_MS - 18 * SEC,
          lastOutputLine: 'crossings reduced 60 -> 7 (-88.3%), fitView scale 85.0% @1440x900',
          lastOutputAt: BASE_NOW_MS - 4 * SEC,
        },
        waitingMessagesCount: 0,
      },
    ];
  }

  if (bot.id === 'ops-mba') {
    return [
      {
        id: 'c-131',
        conversationId: 'conv-131',
        title: '采样 ~/.pots/logs/gateway.log 最近 200 行分类器与心跳指标',
        model: 'agy/gemini-4-hydrogen',
        thinking: 'high',
        status: 'running',
        startedAt: BASE_NOW_MS - 58 * SEC,
        routine: 'gateway-health',
        currentTool: {
          toolName: 'run_command',
          commandPreview: 'tail -n 200 ~/.pots/logs/gateway.log | grep -E "judge|agent idle|hold"',
          runningSince: BASE_NOW_MS - 11 * SEC,
          lastOutputLine: '{"bot":"orchestrator-mba","message":"judge","related":0.2138,"respond":0.0523}',
          lastOutputAt: BASE_NOW_MS - 2 * SEC,
        },
        waitingMessagesCount: 0,
      },
    ];
  }

  if (bot.id === 'exec-assistant') {
    return [
      {
        id: 'c-152',
        conversationId: 'conv-152',
        title: '聚合产研周会协同群议题并起草 exec@ninehills.example 邮件回执',
        model: 'agy/claude-opus-5-5',
        thinking: 'high',
        status: 'running',
        startedAt: BASE_NOW_MS - 76 * SEC,
        place: 'feishu:#oc_rd_weekly_01',
        currentTool: {
          toolName: 'codemode',
          commandPreview: 'await tools.read("docs/weekly/2026-w50.md")',
          runningSince: BASE_NOW_MS - 9 * SEC,
          lastOutputLine: 'extracted 6 action items from 21 feishu messages & 3 emails',
          lastOutputAt: BASE_NOW_MS - 3 * SEC,
        },
        waitingMessagesCount: 2,
      },
    ];
  }

  return [];
}

function buildTimers(bot: Bot): readonly BotTimerRecord[] {
  const list: BotTimerRecord[] = [];
  if (bot.pendingTimersCount > 0) {
    list.push({
      id: 410 + bot.id.length,
      dueAt: BASE_NOW_MS + 8 * MIN + 12 * SEC,
      note:
        bot.id === 'leader-mba'
          ? '跟进 orchestrator-mba Run 02 三关验收结果并准备向人类同步截图与汇总'
          : bot.id === 'tester-mba'
            ? '轮询 http://127.0.0.1:18140 就绪状态，准备执行 Trace 切换与双分辨率截图回归'
            : bot.id === 'feishu-oncall'
              ? '复测 magpie/google/gemini-4-hydrogen 模型配额恢复情况'
              : bot.id === 'mba'
                ? '检查 #general 与 Slack #develop-mba 待跟进日程提醒'
                : `检查 ${bot.name} 挂起子任务进度与下游回报`,
      state: 'pending',
      setBy: 'agent',
      source:
        bot.id === 'tester-mba'
          ? 'architect-mba'
          : bot.id === 'orchestrator-mba'
            ? 'phase2-ui-watch'
            : 'self-checkin',
      requestId:
        bot.id === 'tester-mba' ? 'phase7c-tester-check' : `wk-${bot.id}-01`,
      createdAt: BASE_NOW_MS - 12 * MIN,
    });
  }
  if (bot.pendingTimersCount > 1) {
    list.push({
      id: 418 + bot.id.length,
      dueAt: BASE_NOW_MS + 24 * MIN,
      note: '若 18140 预览服务未刷新则在 #develop-mba 汇报阻塞并触发自愈重拉',
      state: 'pending',
      setBy: 'agent',
      source: 'fallback-check',
      createdAt: BASE_NOW_MS - 6 * MIN,
    });
  }
  return list;
}

function buildRoutines(bot: Bot): readonly BotRoutineRecord[] {
  const lookCron = bot.id === 'mba' ? 'cron: 0 8-22/3 * * *' : 'cron: 0 8,11,14,17,20 * * *';
  const baseLook: BotRoutineRecord = {
    name: 'look',
    scheduleExpr: lookCron,
    mode: 'child',
    targetSummary:
      bot.id === 'mba'
        ? '每 3 小时（08:00-22:00）由子 Agent 静默巡检 Discord/Slack 待办与记忆索引，仅发现重要事项时唤醒主会话'
        : '巡检未处理提及、过期记忆与跨频道异常告警',
    timeoutMs: 600_000,
    nextAt: BASE_NOW_MS + 2 * HOUR + 15 * MIN,
    failing: false,
    recentRuns: [
      {
        id: 901,
        routine: 'look',
        startedAt: BASE_NOW_MS - 45 * MIN,
        endedAt: BASE_NOW_MS - 44 * MIN - 38 * SEC,
        result: 'child',
        outputTail: 'child c-88 (bot.child-reporter) finished: 0 urgent items to wake main agent.',
      },
      {
        id: 894,
        routine: 'look',
        startedAt: BASE_NOW_MS - 3 * HOUR - 45 * MIN,
        endedAt: BASE_NOW_MS - 3 * HOUR - 44 * MIN - 12 * SEC,
        result: 'child',
        outputTail: 'child c-73 finished: summarized 2 pending reviews in #develop-mba.',
      },
      {
        id: 882,
        routine: 'look',
        startedAt: BASE_NOW_MS - 6 * HOUR - 45 * MIN,
        endedAt: BASE_NOW_MS - 6 * HOUR - 44 * MIN - 29 * SEC,
        result: 'child',
        outputTail: 'child c-61 finished: memory index healthy, no action required.',
      },
    ],
  };

  if (bot.id === 'feishu-oncall') {
    const isFailing = bot.status === 'error';
    return [
      {
        name: 'alert-probe',
        scheduleExpr: 'every 10m',
        mode: 'run',
        targetSummary: '检测飞书 SRE 值班告警群 P1 事件与 Prometheus Webhook 状态',
        timeoutMs: 120_000,
        nextAt: BASE_NOW_MS + 4 * MIN,
        failing: isFailing,
        recentRuns: isFailing
          ? [
              {
                id: 955,
                routine: 'alert-probe',
                startedAt: BASE_NOW_MS - 6 * MIN,
                endedAt: BASE_NOW_MS - 5 * MIN - 48 * SEC,
                result: 'error',
                exitCode: 1,
                outputTail:
                  'ERR 429 Resource has been exhausted (magpie/google/gemini-4-hydrogen hold active)',
              },
              {
                id: 949,
                routine: 'alert-probe',
                startedAt: BASE_NOW_MS - 16 * MIN,
                endedAt: BASE_NOW_MS - 15 * MIN - 42 * SEC,
                result: 'error',
                exitCode: 1,
                outputTail:
                  'ERR 429 Resource has been exhausted, retry queued at next cooldown check',
              },
              {
                id: 941,
                routine: 'alert-probe',
                startedAt: BASE_NOW_MS - 26 * MIN,
                endedAt: BASE_NOW_MS - 25 * MIN - 51 * SEC,
                result: 'exit',
                exitCode: 0,
                outputTail: 'OK: 0 firing P1 alerts, webhook latency 112ms',
              },
            ]
          : [
              {
                id: 961,
                routine: 'alert-probe',
                startedAt: BASE_NOW_MS - 1 * MIN,
                endedAt: BASE_NOW_MS - 52 * SEC,
                result: 'exit',
                exitCode: 0,
                outputTail: 'OK: recovered after restart, 0 firing P1 alerts, webhook latency 98ms',
              },
              {
                id: 955,
                routine: 'alert-probe',
                startedAt: BASE_NOW_MS - 6 * MIN,
                endedAt: BASE_NOW_MS - 5 * MIN - 48 * SEC,
                result: 'error',
                exitCode: 1,
                outputTail: 'ERR 429 Resource has been exhausted (resolved)',
              },
            ],
      },
      baseLook,
    ];
  }

  if (bot.id === 'ops-mba') {
    return [
      {
        name: 'gateway-health',
        scheduleExpr: 'every 30m',
        mode: 'run',
        targetSummary: '校验本地 9 个 Bot control.sock 响应、pagePort 65391 与磁盘空间',
        timeoutMs: 60_000,
        nextAt: BASE_NOW_MS + 19 * MIN,
        failing: false,
        recentRuns: [
          {
            id: 922,
            routine: 'gateway-health',
            startedAt: BASE_NOW_MS - 11 * MIN,
            endedAt: BASE_NOW_MS - 10 * MIN - 57 * SEC,
            result: 'exit',
            exitCode: 0,
            outputTail: 'OK: gateway pid=4115 (v0.9.3) alive, 9/9 sockets responded <12ms, disk free 184GB',
          },
          {
            id: 911,
            routine: 'gateway-health',
            startedAt: BASE_NOW_MS - 41 * MIN,
            endedAt: BASE_NOW_MS - 40 * MIN - 56 * SEC,
            result: 'exit',
            exitCode: 0,
            outputTail: 'OK: gateway pid=4115 alive, 9/9 sockets responded <14ms',
          },
          {
            id: 903,
            routine: 'gateway-health',
            startedAt: BASE_NOW_MS - 71 * MIN,
            endedAt: BASE_NOW_MS - 70 * MIN - 56 * SEC,
            result: 'exit',
            exitCode: 0,
            outputTail: 'OK: gateway pid=4115 alive, 9/9 sockets responded <11ms',
          },
        ],
      },
      baseLook,
    ];
  }

  return [baseLook];
}

function getRoleCustomTools(botId: string): readonly [
  { readonly name: string; readonly target: string; readonly summary: string },
  { readonly name: string; readonly target: string; readonly summary: string },
] {
  switch (botId) {
    case 'architect-mba':
      return [
        { name: 'agy.tool (read_file)', target: 'prototype/src/utils/topologyLayout.ts', summary: '读取拓扑坐标计算与重心排序逻辑' },
        { name: 'agy.tool (run_command sqlite)', target: 'node -e "DatabaseSync(bot.sqlite)"', summary: '采样 gw_spans 与 gw_events 真实字段分布' },
      ];
    case 'tester-mba':
      return [
        { name: 'agy.tool (run_command ego-browser)', target: 'ego-browser open http://127.0.0.1:18140', summary: '双分辨率打开原型执行 Trace 切换实测' },
        { name: 'agy.tool (read_file screenshot)', target: 'screenshots/trace-switch-after.png', summary: '视觉复核瀑布图与展开式频道拓扑截图' },
      ];
    case 'ui-mba':
      return [
        { name: 'agy.tool (edit_file)', target: 'prototype/src/components/detail/HistoryAndTraceTab.tsx', summary: '拆分一次性焦点消费 Effect 并补齐配色' },
        { name: 'agy.tool (run_command tsc)', target: 'npx tsc --noEmit && npm run build', summary: '静态类型校验与 Vite 生产包构建' },
      ];
    case 'exec-assistant':
      return [
        { name: 'agy.tool (codemode)', target: 'tools.read("docs/weekly/2026-w50.md")', summary: '提取产研周会议题与行动项清单' },
        { name: 'agy.tool (call)', target: 'feishu/im.v1.message.list', summary: '拉取产研周会协同群最近 20 条讨论' },
      ];
    case 'mail-triage':
      return [
        { name: 'agy.tool (read_file)', target: 'rules/billing-whitelist.json', summary: '核对供应商账单白名单发件人域名' },
        { name: 'agy.tool (run_command pots)', target: 'pots chat --bot exec-assistant', summary: '将高优先级账单摘要转交 exec-assistant' },
      ];
    case 'feishu-oncall':
      return [
        { name: 'agy.tool (run_command curl)', target: 'curl -s http://prom.internal:9090/api/v1/alerts', summary: '拉取 SRE 告警规则触发状态' },
        { name: 'agy.tool (call)', target: 'feishu/im.v1.message.reply', summary: '尝试向 SRE 值班告警群回写诊断结论' },
      ];
    case 'mba':
      return [
        { name: 'agy.tool (read_file)', target: 'memory/MEMORY.md', summary: '读取个人助理长期记忆与日程索引' },
        { name: 'agy.tool (run_command pots)', target: 'pots wake --list', summary: '核对未触发的定时提醒与例程队列' },
      ];
    default:
      return [
        { name: 'agy.tool (read_file)', target: 'docs/prd/pots-ui-prd.md', summary: '核对冻结需求与接口契约' },
        { name: 'agy.tool (run_command)', target: 'pots context && pots routine list', summary: '检查当前上下文水位与例程状态' },
      ];
  }
}

function buildTraces(bot: Bot): readonly SpanTrace[] {
  const hash = hashBotId(bot.id);
  const prefix = getTracePrefix(bot.id);
  const place = getPrimaryPlaceAddress(bot);
  const isErr = bot.status === 'error';
  const isLocalModel = bot.model.startsWith('ollama/');
  const provider = bot.model.split('/')[0] ?? 'agy';
  const [toolA, toolB] = getRoleCustomTools(bot.id);

  const t1Start = BASE_NOW_MS - (4 + (hash % 5)) * MIN;
  const t1DurationMs = 16_400 + ((hash * 97) % 31_800);
  const t1Tokens = 145_000 + ((hash * 431) % 265_000);
  const t1CacheRatio = isErr ? 0.64 : Number((0.89 + ((hash % 7) * 0.009)).toFixed(3));
  const t1Cost = isLocalModel ? 0 : Number((0.11 + (t1Tokens / 1_000_000) * 0.58).toFixed(3));
  const traceId1 = `${prefix}-01`;

  const p = (ratio: number) => Math.round(t1DurationMs * ratio);
  const t1Spans: SpanNode[] = [
    {
      spanId: `${traceId1}-s01`,
      traceId: traceId1,
      parentId: null,
      name: 'wake',
      category: 'gateway-wake',
      startAt: t1Start,
      endAt: t1Start + t1DurationMs,
      status: isErr ? 'error' : 'ok',
      error: isErr
        ? bot.hasDefinitionError
          ? 'bot.json schema validation failed on channels[1]: missing TG_MIRROR_TOKEN'
          : '429 Resource has been exhausted (model hold active)'
        : undefined,
      attributes: {
        reason: bot.id === 'feishu-oncall' ? 'routine' : 'mention',
        place,
        events: 1,
        submission: 1120 + (hash % 80),
        pageIndex: bot.context.pageIndex,
      },
    },
    {
      spanId: `${traceId1}-s02`,
      traceId: traceId1,
      parentId: `${traceId1}-s01`,
      name: 'wake.deliver',
      category: 'gateway-wake',
      startAt: t1Start + 35,
      endAt: t1Start + 195,
      status: 'ok',
      attributes: {
        debounceMs: 350,
        queueDepth: 1,
        socketPath: 'control.sock',
      },
    },
    {
      spanId: `${traceId1}-s03`,
      traceId: traceId1,
      parentId: `${traceId1}-s01`,
      name: 'pi.durable.submit',
      category: 'agent-submit',
      startAt: t1Start + 210,
      endAt: t1Start + t1DurationMs - 140,
      status: isErr ? 'error' : 'ok',
      attributes: {
        conversationId: 1,
        submissionId: 1120 + (hash % 80),
        commitSeq: 460 + (hash % 90),
      },
    },
    {
      spanId: `${traceId1}-s04`,
      traceId: traceId1,
      parentId: `${traceId1}-s03`,
      name: 'react (eyes)',
      category: 'tool-exec',
      startAt: t1Start + 280,
      endAt: t1Start + 620,
      status: 'ok',
      attributes: {
        emoji: 'eyes',
        message: `${place}/m-9401`,
      },
    },
    {
      spanId: `${traceId1}-s05`,
      traceId: traceId1,
      parentId: `${traceId1}-s03`,
      name: 'pi.durable.phase (prepare)',
      category: 'agent-phase',
      startAt: t1Start + 640,
      endAt: t1Start + p(0.08),
      status: 'ok',
      attributes: {
        phase: 'prepare',
        contextTokens: bot.context.usedTokens,
        promptCacheWarm: true,
      },
    },
    {
      spanId: `${traceId1}-s06`,
      traceId: traceId1,
      parentId: `${traceId1}-s03`,
      name: 'pi.durable.phase (request)',
      category: 'agent-phase',
      startAt: t1Start + p(0.08),
      endAt: t1Start + p(0.46),
      status: isErr ? 'error' : 'ok',
      attributes: {
        phase: 'request',
        turnIndex: 1,
        thinking: bot.thinking,
      },
    },
    {
      spanId: `${traceId1}-s07`,
      traceId: traceId1,
      parentId: `${traceId1}-s06`,
      name: 'pi.ai.request (stop=toolUse)',
      category: 'ai-request',
      startAt: t1Start + p(0.09),
      endAt: t1Start + p(0.45),
      status: isErr ? 'error' : 'ok',
      error: isErr
        ? bot.hasDefinitionError
          ? 'Channel binding mismatch during reply dispatch; fallback definition rev 14 active'
          : 'HTTP 429: Resource has been exhausted (model placed on hold until cooldown expires)'
        : undefined,
      attributes: {
        provider,
        model: bot.model,
        'usage.input': t1Tokens,
        'usage.cache_read': Math.round(t1Tokens * t1CacheRatio),
        'usage.cache_write': Math.round(t1Tokens * 0.03),
        'usage.output': 2_640 + (hash % 1_800),
        'cost.total': t1Cost,
        stop: isErr ? 'error' : 'toolUse',
      },
    },
    {
      spanId: `${traceId1}-s08`,
      traceId: traceId1,
      parentId: `${traceId1}-s03`,
      name: toolA.name,
      category: 'tool-exec',
      startAt: t1Start + p(0.47),
      endAt: t1Start + p(0.64),
      status: 'ok',
      attributes: {
        target: toolA.target,
        summary: toolA.summary,
        exitCode: 0,
      },
    },
    {
      spanId: `${traceId1}-s09`,
      traceId: traceId1,
      parentId: `${traceId1}-s03`,
      name: toolB.name,
      category: 'tool-exec',
      startAt: t1Start + p(0.65),
      endAt: t1Start + p(0.84),
      status: isErr ? 'error' : 'ok',
      error: isErr ? 'downstream action aborted due to active hold or schema error' : undefined,
      attributes: {
        target: toolB.target,
        summary: toolB.summary,
        exitCode: isErr ? 1 : 0,
      },
    },
    {
      spanId: `${traceId1}-s10`,
      traceId: traceId1,
      parentId: `${traceId1}-s03`,
      name: 'pi.durable.phase (pi.tool: send)',
      category: 'agent-phase',
      startAt: t1Start + p(0.85),
      endAt: t1Start + p(0.97),
      status: isErr ? 'interrupted' : 'ok',
      attributes: {
        phase: 'pi.tool',
        tool: 'send',
        to: place,
      },
    },
    {
      spanId: `${traceId1}-s11`,
      traceId: traceId1,
      parentId: `${traceId1}-s10`,
      name: 'channel.send',
      category: 'channel-send',
      startAt: t1Start + p(0.88),
      endAt: t1Start + p(0.96),
      status: isErr ? 'interrupted' : 'ok',
      attributes: {
        send_id: `snd-${bot.id}-1120`,
        to: place,
        chars: 280 + (hash % 360),
        result: isErr ? 'skipped' : 'sent',
      },
    },
  ];

  const trace1: SpanTrace = {
    traceId: traceId1,
    botId: bot.id,
    wakeReason: bot.id === 'feishu-oncall' ? 'routine' : 'mention',
    place,
    startAt: t1Start,
    endAt: t1Start + t1DurationMs,
    totalTokens: t1Tokens,
    cacheHitRatio: t1CacheRatio,
    totalCostUsd: t1Cost,
    hasError: isErr,
    spans: t1Spans,
  };

  const hasClassifier = bot.judge !== 'off';
  const t2Start = BASE_NOW_MS - (28 + (hash % 18)) * MIN;
  const t2DurationMs = 5_800 + ((hash * 43) % 4_800);
  const t2Tokens = 68_000 + ((hash * 211) % 124_000);
  const t2CacheRatio = Number((0.92 + ((hash % 5) * 0.009)).toFixed(3));
  const t2Cost = isLocalModel ? 0 : Number((0.045 + (t2Tokens / 1_000_000) * 0.34).toFixed(3));
  const judgeMs = 820 + (hash % 360);
  const relatedScore = Number((0.88 + ((hash % 11) * 0.009)).toFixed(4));
  const respondScore = Number((0.81 + ((hash % 13) * 0.011)).toFixed(4));
  const traceId2 = `${prefix}-02`;

  const t2Spans: SpanNode[] = [
    {
      spanId: `${traceId2}-s01`,
      traceId: traceId2,
      parentId: null,
      name: 'wake',
      category: 'gateway-wake',
      startAt: t2Start,
      endAt: t2Start + t2DurationMs,
      status: 'ok',
      attributes: {
        reason: hasClassifier ? 'relevant' : 'timer',
        place,
        events: 1,
        submission: 1096 + (hash % 40),
      },
    },
    ...(hasClassifier
      ? [
          {
            spanId: `${traceId2}-s02`,
            traceId: traceId2,
            parentId: `${traceId2}-s01`,
            name: 'wake.judge',
            category: 'gateway-judge' as const,
            startAt: t2Start + 25,
            endAt: t2Start + 25 + judgeMs,
            status: 'ok' as const,
            attributes: {
              judge: bot.judge,
              related: relatedScore,
              respond: respondScore,
              threshold: 0.65,
              decision: 'relevant',
            },
          },
        ]
      : []),
    {
      spanId: `${traceId2}-s03`,
      traceId: traceId2,
      parentId: `${traceId2}-s01`,
      name: 'wake.deliver',
      category: 'gateway-wake',
      startAt: t2Start + (hasClassifier ? 40 + judgeMs : 30),
      endAt: t2Start + (hasClassifier ? 180 + judgeMs : 150),
      status: 'ok',
      attributes: {
        socketPath: 'control.sock',
        queueDepth: 0,
      },
    },
    {
      spanId: `${traceId2}-s04`,
      traceId: traceId2,
      parentId: `${traceId2}-s01`,
      name: 'pi.durable.submit',
      category: 'agent-submit',
      startAt: t2Start + (hasClassifier ? 195 + judgeMs : 170),
      endAt: t2Start + t2DurationMs - 80,
      status: 'ok',
      attributes: {
        conversationId: 1,
        submissionId: 1096 + (hash % 40),
      },
    },
    {
      spanId: `${traceId2}-s05`,
      traceId: traceId2,
      parentId: `${traceId2}-s04`,
      name: 'pi.durable.phase (request)',
      category: 'agent-phase',
      startAt: t2Start + (hasClassifier ? 240 + judgeMs : 220),
      endAt: t2Start + Math.round(t2DurationMs * 0.78),
      status: 'ok',
      attributes: {
        phase: 'request',
        turnIndex: 1,
        thinking: bot.thinking,
      },
    },
    {
      spanId: `${traceId2}-s06`,
      traceId: traceId2,
      parentId: `${traceId2}-s05`,
      name: 'pi.ai.request (stop=stop)',
      category: 'ai-request',
      startAt: t2Start + (hasClassifier ? 280 + judgeMs : 260),
      endAt: t2Start + Math.round(t2DurationMs * 0.76),
      status: 'ok',
      attributes: {
        provider,
        model: bot.model,
        'usage.input': t2Tokens,
        'usage.cache_read': Math.round(t2Tokens * t2CacheRatio),
        'usage.cache_write': 1_400,
        'usage.output': 1_120 + (hash % 900),
        'cost.total': t2Cost,
        stop: 'stop',
      },
    },
    {
      spanId: `${traceId2}-s07`,
      traceId: traceId2,
      parentId: `${traceId2}-s04`,
      name: 'agy.tool (edit_file notes.md)',
      category: 'tool-exec',
      startAt: t2Start + Math.round(t2DurationMs * 0.8),
      endAt: t2Start + Math.round(t2DurationMs * 0.95),
      status: 'ok',
      attributes: {
        path: 'notes.md',
        action: 'update-progress',
        charsDelta: 148,
      },
    },
  ];

  const trace2: SpanTrace = {
    traceId: traceId2,
    botId: bot.id,
    wakeReason: hasClassifier ? 'relevant' : 'timer',
    place,
    startAt: t2Start,
    endAt: t2Start + t2DurationMs,
    totalTokens: t2Tokens,
    cacheHitRatio: t2CacheRatio,
    totalCostUsd: t2Cost,
    hasError: false,
    spans: t2Spans,
  };

  const t3Start = BASE_NOW_MS - (64 + (hash % 24)) * MIN;
  const traceId3 = `${prefix}-03`;

  let trace3: SpanTrace;
  if (hasClassifier) {
    const d3 = 1_050 + ((hash * 19) % 1_150);
    const lowRelated = Number((0.042 + ((hash % 15) * 0.006)).toFixed(4));
    const lowRespond = Number((0.009 + ((hash % 11) * 0.003)).toFixed(4));
    const t3Spans: SpanNode[] = [
      {
        spanId: `${traceId3}-s01`,
        traceId: traceId3,
        parentId: null,
        name: 'wake (reason="judge_no")',
        category: 'gateway-wake',
        startAt: t3Start,
        endAt: t3Start + d3,
        status: 'ok',
        attributes: {
          reason: 'judge_no',
          place,
          events: 1,
          mainModelSkipped: true,
        },
      },
      {
        spanId: `${traceId3}-s02`,
        traceId: traceId3,
        parentId: `${traceId3}-s01`,
        name: 'wake.judge',
        category: 'gateway-judge',
        startAt: t3Start + 32,
        endAt: t3Start + d3 - 40,
        status: 'ok',
        attributes: {
          judge: bot.judge,
          related: lowRelated,
          respond: lowRespond,
          threshold: 0.65,
          decision: 'judge_no',
          savedTokensEst: bot.context.usedTokens,
        },
      },
    ];
    trace3 = {
      traceId: traceId3,
      botId: bot.id,
      wakeReason: 'judge_no',
      place,
      startAt: t3Start,
      endAt: t3Start + d3,
      totalTokens: 0,
      cacheHitRatio: 0,
      totalCostUsd: 0,
      hasError: false,
      spans: t3Spans,
    };
  } else {
    const d3 = 2_180 + ((hash * 23) % 980);
    const tok3 = 24_800 + ((hash * 71) % 18_000);
    const t3Spans: SpanNode[] = [
      {
        spanId: `${traceId3}-s01`,
        traceId: traceId3,
        parentId: null,
        name: 'wake (timer)',
        category: 'gateway-wake',
        startAt: t3Start,
        endAt: t3Start + d3,
        status: 'ok',
        attributes: {
          reason: 'routine',
          routine: 'look',
          place,
        },
      },
      {
        spanId: `${traceId3}-s02`,
        traceId: traceId3,
        parentId: `${traceId3}-s01`,
        name: 'pi.durable.submit',
        category: 'agent-submit',
        startAt: t3Start + 90,
        endAt: t3Start + d3 - 110,
        status: 'ok',
        attributes: {
          conversationId: 1,
          submissionId: 1068,
        },
      },
      {
        spanId: `${traceId3}-s03`,
        traceId: traceId3,
        parentId: `${traceId3}-s02`,
        name: 'pi.ai.request',
        category: 'ai-request',
        startAt: t3Start + 180,
        endAt: t3Start + d3 - 340,
        status: 'ok',
        attributes: {
          provider,
          model: bot.model,
          'usage.input': tok3,
          'usage.cache_read': Math.round(tok3 * 0.942),
          'usage.output': 210,
          stop: 'stop',
        },
      },
      {
        spanId: `${traceId3}-s04`,
        traceId: traceId3,
        parentId: `${traceId3}-s02`,
        name: 'inbox.apply',
        category: 'channel-send',
        startAt: t3Start + d3 - 290,
        endAt: t3Start + d3 - 130,
        status: 'ok',
        attributes: {
          appliedEvents: 1,
          action: 'ack-idle',
        },
      },
    ];
    trace3 = {
      traceId: traceId3,
      botId: bot.id,
      wakeReason: 'routine (look)',
      place,
      startAt: t3Start,
      endAt: t3Start + d3,
      totalTokens: tok3,
      cacheHitRatio: 0.942,
      totalCostUsd: isLocalModel ? 0 : 0.018,
      hasError: false,
      spans: t3Spans,
    };
  }

  return [trace1, trace2, trace3];
}

function buildHistory(bot: Bot): ConversationHistory {
  const currentPage = bot.context.pageIndex;
  const prevPage = Math.max(1, currentPage - 1);
  const place = getPrimaryPlaceAddress(bot);
  const hash = hashBotId(bot.id);
  const baseId = 300 + (hash % 400);

  return {
    botId: bot.id,
    rootConversationId: 1,
    pages: [
      {
        pageIndex: currentPage,
        startedAt: bot.context.lastTurnPageAt ?? BASE_NOW_MS - 3 * HOUR,
        isCurrent: true,
        handoffNote: `任务结项清空上下文，待命接续 Run 20261212-run02 并保持 ${place} 通道同步。`,
        notesChars: 642,
        entries: [
          {
            id: baseId + 1,
            kind: 'pi.reset',
            timestamp: bot.context.lastTurnPageAt ?? BASE_NOW_MS - 3 * HOUR,
            summary: `[turned the page] A new context starts here.\n## What you wrote to yourself: 任务结项清空上下文，待命\n## Full notes: Page #${currentPage} 交接笔记已加载（642 字符），head = entry #${baseId + 1}。`,
          },
          {
            id: baseId + 2,
            kind: 'bot.wake',
            timestamp: BASE_NOW_MS - 26 * MIN,
            submissionId: 1118,
            submissionStatus: 'done',
            summary: `[wake] mention · ${place} · 收到协作派发，核对设计契约与当前运行态指标。`,
          },
          {
            id: baseId + 3,
            kind: 'pi.assistant',
            timestamp: BASE_NOW_MS - 24 * MIN,
            submissionId: 1118,
            submissionStatus: 'done',
            summary: `已完成契约只读核验与运行态指标采样，零阻塞项，摘要已回传至 ${place}。`,
            thinkingSummary: `1. 核对目标项目路径与冻结 Run 02 契约版本；\n2. 只读检查 control.sock、bot.sqlite 表结构与 judge 分类器阈值；\n3. 按平实技术文档语体回传结果并记录到 notes.md。`,
            toolCalls: [
              {
                callId: `tc-${baseId}-1`,
                toolName: 'read_file',
                argsPreview: '{"Path": "docs/prd/pots-ui-prd.md", "StartLine": 1, "EndLine": 160}',
                resultPreview: '读取 160 行，确认展开式 Channel 端点规范与 AC-01~AC-10 验收准则。',
                durationMs: 42,
              },
              {
                callId: `tc-${baseId}-2`,
                toolName: 'run_command',
                argsPreview: '{"CommandLine": "pots context && pots routine list"}',
                resultPreview: `context: ${bot.context.usedTokens}/${bot.context.windowTokens}, judge: ${bot.judge}`,
                durationMs: 318,
              },
              {
                callId: `tc-${baseId}-3`,
                toolName: 'send',
                argsPreview: `{"to": "${place}", "text": "[STATUS] 已同步核验结果"}`,
                resultPreview: `message sent (${place}/m-9402)`,
                durationMs: 285,
              },
            ],
            usage: {
              uncachedInput: 6_420,
              cacheRead: 138_900,
              cacheWrite: 3_800,
              output: 2_460,
              costUsd: bot.model.startsWith('ollama/') ? 0 : 0.098,
            },
          },
          {
            id: baseId + 4,
            kind: 'pi.tool-result',
            timestamp: BASE_NOW_MS - 23 * MIN,
            submissionId: 1118,
            submissionStatus: 'done',
            summary: `工具回执归档：send 已落库 gw_outbox (state=sent)，对应 Trace ${getTracePrefix(bot.id)}-02。`,
          },
          {
            id: baseId + 5,
            kind: 'bot.wake',
            timestamp: BASE_NOW_MS - 5 * MIN,
            submissionId: 1124,
            submissionStatus:
              bot.status === 'working' ? 'placed' : bot.status === 'error' ? 'unanswered' : 'done',
            summary:
              bot.status === 'error'
                ? `[wake] routine · 触发例程巡检，模型或配置返回异常等待恢复。`
                : `[wake] mention · 收到最新进度同步请求，执行实时核查。`,
          },
          {
            id: baseId + 6,
            kind: 'pi.assistant',
            timestamp: BASE_NOW_MS - 4 * MIN,
            submissionId: 1124,
            submissionStatus: bot.status === 'working' ? 'placed' : 'done',
            summary: bot.statusReason ?? '运行正常，已记录最近心跳与上下文缓存统计。',
            thinkingSummary: `评估当前 Prompt Cache 命中率与子任务并行状态；确认无需人工干预，继续跟踪后续唤醒。`,
            toolCalls: [
              {
                callId: `tc-${baseId}-4`,
                toolName: 'task',
                argsPreview: '{"action": "list"}',
                resultPreview: `activeChildren=${bot.activeChildrenCount}, pendingTimers=${bot.pendingTimersCount}`,
                durationMs: 112,
                isError: bot.status === 'error',
              },
            ],
            usage: {
              uncachedInput: 4_800,
              cacheRead: 146_200,
              cacheWrite: 1_900,
              output: 1_840,
              costUsd: bot.model.startsWith('ollama/') ? 0 : 0.076,
            },
          },
        ],
      },
      {
        pageIndex: prevPage,
        startedAt: BASE_NOW_MS - 14 * HOUR,
        endedAt: bot.context.lastTurnPageAt ?? BASE_NOW_MS - 3 * HOUR,
        isCurrent: false,
        handoffNote: `上一周期上下文达到 386k tokens，在翻页前归档任务状态至 notes.md。`,
        notesChars: 518,
        entries: [
          {
            id: 141,
            kind: 'pi.compaction',
            timestamp: BASE_NOW_MS - 10 * HOUR,
            summary: `自动上下文压缩（pi.compaction）：保留最近 64,000 tokens（head = entry #138），释放 210,400 tokens 历史工具输出。`,
          },
          {
            id: 142,
            kind: 'pi.system',
            timestamp: BASE_NOW_MS - 9 * HOUR,
            summary: `系统上下文注入：已加载 ~/.pots/settings.json 扩展（npm:@pots/pi-agy, ~/.pots/extensions/google-decisions/index.js）。`,
          },
          {
            id: 143,
            kind: 'bot.wake',
            timestamp: BASE_NOW_MS - 8 * HOUR,
            submissionId: 1042,
            submissionStatus: 'done',
            summary: `[wake] routine (look) · 定时巡检未读线程与配置健康状态。`,
          },
          {
            id: 144,
            kind: 'pi.assistant',
            timestamp: BASE_NOW_MS - 7 * HOUR - 58 * MIN,
            submissionId: 1042,
            submissionStatus: 'done',
            summary: `完成巡检并准备执行 Turn Page，避免上下文缓存过期后产生高额重写成本。`,
            thinkingSummary: `当前上下文占用接近 400k 推荐翻页阈值，先写入交接要点再执行 pots turn-page。`,
            toolCalls: [
              {
                callId: 'tc-711',
                toolName: 'run_command',
                argsPreview: '{"CommandLine": "pots turn-page --note \\"归档上一阶段上下文\\""}',
                resultPreview: `turned to page #${currentPage}`,
                durationMs: 194,
              },
            ],
            usage: {
              uncachedInput: 3_200,
              cacheRead: 342_000,
              cacheWrite: 0,
              output: 920,
              costUsd: bot.model.startsWith('ollama/') ? 0 : 0.052,
            },
          },
        ],
      },
    ],
  };
}

function buildConfigBundle(bot: Bot, host: Host): BotConfigBundle {
  const folderPath = `${host.alias}:${host.potsHome}/bots/${bot.id}`;
  const isTester = bot.id === 'tester-mba';
  const definitionError = bot.hasDefinitionError
    ? `Invalid bot.json at channels[1] ("telegram-webhook-beta"): missing required token key "TG_MIRROR_TOKEN" in secrets/telegram-community-tg-beta.env. Gateway kept previous valid definition (rev 14) active.`
    : undefined;

  const parsedBotJson: BotConfigBundle['parsedBotJson'] = {
    name: bot.name,
    model: bot.model,
    thinking: bot.thinking,
    judge: bot.judge,
    channels: bot.channels,
    screen: isTester ? { DISPLAY: ':99', EGO_BROWSER_PROFILE: 'qa-default' } : undefined,
    vnc: isTester ? { port: 5901, passwordFileMasked: 'secrets/vnc-tester-mba.env [secret]' } : undefined,
    outage: {
      quota: '当前模型配额已达上限，系统将在冷却窗口结束后自动重试。',
      offline: '模型服务暂时不可达，已记录该消息待恢复后处理。',
    },
    settings: {
      debounceMs: 350,
      debounceMaxMs: 2500,
      judgeThreshold: 0.65,
      judgeContextMessages: 12,
      maxChildren: bot.id === 'orchestrator-mba' ? 6 : 4,
      autoMemory: true,
      memoryExtraction: false,
      memoryTidy: true,
      compaction: {
        reserveTokens: 65_536,
        keepRecentTokens: 48_000,
        backgroundTokens: 983_040,
      },
    },
  };

  const rawJsonObj = {
    name: parsedBotJson.name,
    model: parsedBotJson.model,
    thinking: parsedBotJson.thinking,
    judge: parsedBotJson.judge,
    channels: bot.channels.map((ch) => ({
      id: ch.id,
      type: ch.type,
      ...(ch.type === 'terminal'
        ? {}
        : { secrets: ch.secretsMasked ?? `secrets/${ch.type}-${bot.id}.env [secret]` }),
      ...(ch.wakeFrom ? { wakeFrom: ch.wakeFrom } : {}),
    })),
    ...(parsedBotJson.screen ? { screen: parsedBotJson.screen } : {}),
    ...(parsedBotJson.vnc
      ? { vnc: { port: parsedBotJson.vnc.port, passwordFile: parsedBotJson.vnc.passwordFileMasked } }
      : {}),
    outage: parsedBotJson.outage,
    settings: parsedBotJson.settings,
  };

  const botMemories: readonly MemoryIndexItem[] = [
    {
      title: `${bot.id} Workspace Route`,
      fileName: `${bot.id}-routes.md`,
      summary: `主工作目录 ${host.potsHome}/bots/${bot.id}/workspace，遵循主机 ${host.alias} 只读观测与契约交接约束。`,
      scope: 'bot',
    },
    {
      title: 'Run 20261212-run02 Context Pointer',
      fileName: 'run-20261212-run02.md',
      summary: '关联 pots-ui Run 02 展开式 Channel 拓扑与 Trace 状态机整改，本地预览端口 18140。',
      scope: 'bot',
      expires: '2026-12-31',
    },
  ];

  const allMemories: readonly MemoryIndexItem[] = [...botMemories, ...SHARED_MEMORIES];

  const rawMemoryMd = [
    `# ${bot.name} MEMORY.md`,
    '',
    ...botMemories.map(
      (m) => `- [${m.title}](${m.fileName}) — ${m.summary}${m.expires ? ` (expires: ${m.expires})` : ''}`,
    ),
    '',
    `# Shared ${host.potsHome}/memory/MEMORY.md`,
    '',
    ...SHARED_MEMORIES.map((m) => `- [${m.title}](${m.fileName}) — ${m.summary}`),
  ].join('\n');

  const wakeLines = bot.channels
    .filter((c) => c.type !== 'terminal')
    .map((c) => {
      const endpoints = (c.endpointIds ?? [])
        .map((id) => CHANNEL_BY_ID.get(id)?.displayName ?? id)
        .join(', ');
      return `- ${c.type} (${endpoints || c.id}): 明确 @${bot.id} 提及、归属本角色的派发任务或故障告警`;
    });

  return {
    botId: bot.id,
    folderPath,
    definitionError,
    rawBotJson: JSON.stringify(rawJsonObj, null, 2),
    parsedBotJson,
    agentsMd: [
      `# ${bot.name}`,
      '',
      `## 角色定位`,
      `- 所属主机：\`${host.alias}\`（${host.hostname} · ${host.osDescription}）`,
      `- 运行模型：\`${bot.model}\`（thinking: \`${bot.thinking}\`，judge: \`${bot.judge}\`）`,
      `- 宿主扩展：\`npm:@pots/pi-agy\`、\`~/.pots/extensions/google-decisions/index.js\`（pagePort \`${host.gateway.pageServerPort ?? 65391}\`）`,
      `- 当前摘要：${bot.statusReason ?? '常驻监听已绑定外部频道与例程调度'}`,
      '',
      `## 协作与边界规范`,
      `- 严禁泄露 \`~/.pots/secrets/\` 中的明文凭据；所有输出中统一掩码为 \`[secret]\`。`,
      `- 上下文接近 400k tokens 时主动写入 \`notes.md\` 并执行 \`pots turn-page\`。`,
      `- 跨 Bot 交接统一携带任务 ID、状态标签与产物路径，确保 \`gw_spans\` 可追踪。`,
    ].join('\n'),
    responsibilitiesMd: [
      `# ${bot.name} Responsibilities`,
      '',
      `## Wake me when a message:`,
      ...wakeLines,
      `- 来自本机 terminal 通道（terminal:dm-local）的直接运维查询或自检指令`,
      '',
      `## Do NOT wake me when a message:`,
      `- 与本角色职责边界无关的闲聊、单纯表情回应（reaction_added）或由其他专职 Bot 承接的派发消息`,
      `- 未列入 wakeFrom 白名单的频道或外部发件人（由 Gateway 标记为 unlisted 并省略正文）`,
      `- 重复触发的同源状态播报（由 ${bot.judge} 前置判定为 judge_no 拦截省流）`,
    ].join('\n'),
    notesMd: [
      `# Handoff Notes (Page #${bot.context.pageIndex})`,
      '',
      `- 最近翻页时间：${new Date(bot.context.lastTurnPageAt ?? BASE_NOW_MS - 3 * HOUR).toISOString()}`,
      `- 当前跟踪事项：${bot.statusReason ?? '待命监听'}`,
      `- 关联通道数：${bot.channels.length}（含 terminal 本地通道），活跃子任务：${bot.activeChildrenCount}，待触发定时器：${bot.pendingTimersCount}`,
      `- 最近网关分类器日志样本：{"bot":"${bot.id}","message":"judge","related":0.2138,"respond":0.0523}`,
    ].join('\n'),
    memoryIndex: allMemories,
    rawMemoryMd,
  };
}

function getEndpointMessageCopy(endpointId: string, bot: Bot): {
  readonly senderName: string;
  readonly senderAddress: string;
  readonly senderIsBot: boolean;
  readonly mentionText: string;
  readonly replyText: string;
  readonly relevantText: string;
  readonly steerText: string;
  readonly threadTitle: string;
} {
  switch (endpointId) {
    case 'ch-email-exec':
      return {
        senderName: 'Lead-Dev',
        senderAddress: 'email:lead-dev@ninehills.example',
        senderIsBot: false,
        mentionText: '[邮件主题] Q4 产研周会议程确认 — 请整理本周阻塞项并在 18:30 前回复要点清单。',
        replyText: '已收到，已汇总 6 项产研周会行动项并抄送 exec@ninehills.example 归档线程。',
        relevantText: '附带更新：下周设计评审会改期至周三 14:00，请同步更新日历邀请。',
        steerText: '补充要求：会议纪要前置关键决策与负责人对照表。',
        threadTitle: 'Re: Q4 产研周会议程确认',
      };
    case 'ch-email-triage':
      return {
        senderName: 'Vendor Billing',
        senderAddress: 'email:billing@vendor.example',
        senderIsBot: false,
        mentionText: '[Invoice #2026-1212] 12 月云算力与对象存储月度账单已出账，请核对费用明细。',
        replyText: '白名单发件人命中，已提取账单总额与到期日并通过 pots chat 转交 exec-assistant 复核。',
        relevantText: 'alerts@cloud.example：月度预算使用率达到 78%，当前无异常突增项。',
        steerText: '补充规则：将高优先级发票同步摘要到 Slack #ops-triage。',
        threadTitle: 'Invoice #2026-1212 账单分拣',
      };
    case 'ch-email-digest':
      return {
        senderName: 'Digest Scheduler',
        senderAddress: 'email:scheduler@ninehills.example',
        senderIsBot: true,
        mentionText: '[Nightly Digest] 晚间 22:00 跨仓库变更简报投递任务排队待执行。',
        replyText: 'Bot 当前离线，control.sock 未响应，待宿主重启后补发晚间简报。',
        relevantText: '昨日晚间简报归档完成，覆盖 3 个活跃仓库与 14 条合并提交。',
        steerText: '重启后优先补发今日汇总邮件至 digest@ninehills.example 订阅组。',
        threadTitle: 'Nightly Digest 2026-12-12',
      };
    case 'ch-discord-general':
      return {
        senderName: 'Lead-Dev',
        senderAddress: 'discord:@1901002003004005900',
        senderIsBot: false,
        mentionText: `@${bot.id} 检查一下今天 #general 里未跟进的阅读链接和晚间定时提醒。`,
        replyText: '已核对：今日有 2 条待跟进提醒与 1 个 look 例程周期运行记录，均正常。',
        relevantText: '本机 9-Bot 集群均已切换至 google-decisions/gemini-decision-1 分类器。',
        steerText: '汇总时顺便附上当前上下文水位与最近翻页时间。',
        threadTitle: '#general 日常待办线索',
      };
    case 'ch-slack-dev':
      return {
        senderName: 'Lead-Dev',
        senderAddress: 'slack:@U09LEAD01',
        senderIsBot: false,
        mentionText: `@${bot.id} 同步一下 pots-ui Run 02 三项整改的当前里程碑状态。`,
        replyText: 'Phase 1 架构契约已冻结，Phase 2 展开式 Channel 拓扑与 Trace 状态机正在实施。',
        relevantText: '验收标准确认：必须包含切换第 1/2/3 条 Trace 的前后对比截图与亮/暗双主题首屏。',
        steerText: '完成后优先确认脱敏正则 0 命中再交付 tester-mba 实测。',
        threadTitle: 'Run 02 里程碑同步',
      };
    case 'ch-slack-ops':
      return {
        senderName: 'ops-observer',
        senderAddress: 'slack:@U09OPS04',
        senderIsBot: false,
        mentionText: `@${bot.id} 请核对今日账单分拣邮件与 #ops-triage 同步记录是否闭环。`,
        replyText: '已闭环：2 封白名单账单邮件均已转交并归档，非白名单营销邮件全部 unlisted 拦截。',
        relevantText: 'mbp 宿主 SSH 延迟稳定在 4ms，gateway PID 19304 运行平稳。',
        steerText: '后续账单摘要请保留发件人邮箱地址便于检索。',
        threadTitle: 'Ops Triage 每日闭环',
      };
    case 'ch-feishu-rd':
      return {
        senderName: 'Lead-Dev',
        senderAddress: 'feishu:@ou_lead_dev',
        senderIsBot: false,
        mentionText: `@${bot.id} 汇总本周产研周会协同群的 6 条决策与待跟进事项。`,
        replyText: '已整理完成：按「结论 / 负责人 / 截止日期」输出表格，并同步邮件至 exec@ninehills.example。',
        relevantText: '设计评审结论：首页拓扑采用左列 6 平台分组展开 12 具名端点 + 右侧 3 列直面主机栈。',
        steerText: '请把风险项单独列出，避免混在常规进度里。',
        threadTitle: '2026-W50 产研周会纪要',
      };
    case 'ch-feishu-sre':
      return {
        senderName: 'Alertmanager',
        senderAddress: 'feishu:@ou_alert_hook',
        senderIsBot: true,
        mentionText: '[P1 Alert] edge-gateway 5xx 抖动恢复检测触发，等待值班 Bot 聚合根因。',
        replyText: '告警已入队，当前模型 magpie/google/gemini-4-hydrogen 处于 holds: quota 冷却窗口。',
        relevantText: 'SRE 值班同学反馈：已人工确认边缘节点恢复，等待模型配额恢复后自动归档。',
        steerText: '配额恢复后自动补跑一次 alert-probe 校验 webhook 延迟。',
        threadTitle: 'SRE 值班告警处理线程',
      };
    case 'ch-tg-sre':
      return {
        senderName: 'Watchdog Bot',
        senderAddress: 'telegram:@sre_watchdog',
        senderIsBot: true,
        mentionText: '[Telegram Alert Watch] 检测到 mbp/feishu-oncall 连续两次例程返回 429 配额错误。',
        replyText: '已记录 hold 状态，将于冷却窗口结束后自动重试探测。',
        relevantText: '外网监控探针正常，仅模型额度触发临时限流。',
        steerText: '恢复后同步推送一条恢复通知到本监控群。',
        threadTitle: 'SRE Alert Watch 话题',
      };
    case 'ch-tg-oss':
      return {
        senderName: 'oss-contributor',
        senderAddress: 'telegram:@oss_dev_42',
        senderIsBot: false,
        mentionText: `@${bot.id} 请问 pi-durable-bot 的 bot.json.error 触发后旧配置会自动保留吗？`,
        replyText: '是的，Gateway 校验新配置失败时会写入 bot.json.error 并继续沿用上一份有效定义运行。',
        relevantText: '社区讨论：建议在控制台高亮展示 bot.json.error 报错字段并支持一键跳转只读配置。',
        steerText: '回答社区问题时注意脱敏示例中的令牌路径。',
        threadTitle: 'Pots OSS Q&A 话题',
      };
    case 'ch-wechat-claw':
      return {
        senderName: 'Lead-Dev',
        senderAddress: 'wechat:@wx_lead_dev',
        senderIsBot: false,
        mentionText: '今晚 Run 02 整改完成后把三项核心对比截图发我复核。',
        replyText: '收到，三关验收全部 [PASS] 后第一时间汇报摘要与截图路径。',
        relevantText: '确认本轮不派发 ops-mba，由 ui-mba 自检 tsc/build 并由 tester-mba 刷新 18140。',
        steerText: '重点确认 Trace 第 2/3 条点击切换和首页 Email 三邮箱展开效果。',
        threadTitle: '微信 ClawBot 私聊',
      };
    default:
      return {
        senderName: 'orchestrator-mba',
        senderAddress: 'discord:@1901002003004005102',
        senderIsBot: true,
        mentionText: `@${bot.id} 请同步 Run 02 最新进展、上下文水位与近 24h Prompt Cache 命中率。`,
        replyText: `已同步：当前状态 ${bot.status}，上下文 ${Math.round((bot.context.usedTokens / bot.context.windowTokens) * 100)}%，24h 请求 ${bot.tokenSummary24h.requestsCount} 次。`,
        relevantText: `关于 ${bot.hostId} 主机网关延迟与分类器命中分布的采样结果已更新至报告。`,
        steerText: '补充要求：输出保持中性表头与精确指标路径。',
        threadTitle: 'Run 20261212-run02 协作线索',
      };
  }
}

function buildChannelPlacesAndMessages(bot: Bot): {
  readonly places: readonly ChannelPlaceItem[];
  readonly messages: readonly ChannelMessage[];
} {
  const places: ChannelPlaceItem[] = [];
  const messages: ChannelMessage[] = [];
  const addedPlaceAddrs = new Set<string>();

  bot.channels.forEach((binding, chIdx) => {
    if (binding.type === 'terminal') {
      const termAddr = 'terminal:dm-local';
      if (!addedPlaceAddrs.has(termAddr)) {
        addedPlaceAddrs.add(termAddr);
        places.push({
          address: termAddr,
          channelId: binding.id,
          platform: 'terminal',
          name: '本地终端会话 (pots chat)',
          kind: 'dm',
          description: '本机 terminal 通道，直连 pots chat --bot 本地交互',
          inWakeFromList: true,
          updatedAt: BASE_NOW_MS - 16 * MIN,
          threads: [],
        });
        messages.push({
          id: `msg-${bot.id}-term-1`,
          messageAddress: `${termAddr}/m-101`,
          botId: bot.id,
          channelId: binding.id,
          platform: 'terminal',
          placeAddress: termAddr,
          eventKind: 'message',
          timestamp: BASE_NOW_MS - 16 * MIN,
          senderName: 'Lead-Dev (Terminal)',
          senderAddress: 'terminal:@local_user',
          senderIsBot: false,
          fromMe: false,
          mentionsMe: true,
          wakeDecision: 'dm',
          text: `pots chat --bot ${bot.id} -m "检查当前上下文水位与最近一次例程执行状态"`,
          rawJsonPreview: JSON.stringify(
            {
              event_id: `evt_${bot.id}_term_101`,
              channel: 'terminal',
              place: termAddr,
              wake: 'dm',
            },
            null,
            2,
          ),
        });
      }
      return;
    }

    const endpointIds = binding.endpointIds && binding.endpointIds.length > 0 ? binding.endpointIds : [];
    const targets =
      endpointIds.length > 0
        ? endpointIds.map((id) => CHANNEL_BY_ID.get(id)).filter((ch): ch is NonNullable<typeof ch> => Boolean(ch))
        : [];

    const resolvedEntries =
      targets.length > 0
        ? targets.map((ep) => ({
            endpointId: ep.id,
            placeAddress: ep.placeAddress,
            placeName: ep.displayName,
            kind: ep.endpointKind === 'mailbox' || ep.endpointKind === 'dm' ? ('dm' as const) : ep.endpointKind === 'group' ? ('group' as const) : ('channel' as const),
          }))
        : [
            {
              endpointId: `${binding.type}-default`,
              placeAddress: binding.wakeFrom?.[0] ?? `${binding.type}:#${bot.hostId}-main`,
              placeName: binding.id,
              kind: binding.type === 'wechat' || binding.type === 'email' ? ('dm' as const) : ('channel' as const),
            },
          ];

    resolvedEntries.forEach((entry, epIdx) => {
      if (addedPlaceAddrs.has(entry.placeAddress)) return;
      addedPlaceAddrs.add(entry.placeAddress);

      const copy = getEndpointMessageCopy(entry.endpointId, bot);
      const threadAddr = `${entry.placeAddress}/th-20261212`;
      const hasThread =
        binding.type === 'discord' || binding.type === 'slack' || binding.type === 'feishu' || binding.type === 'email';

      places.push({
        address: entry.placeAddress,
        channelId: binding.id,
        platform: binding.type,
        name: entry.placeName,
        kind: entry.kind,
        description: `${binding.type.toUpperCase()} 具名端点（已纳入 wakeFrom 白名单）`,
        inWakeFromList: true,
        updatedAt: BASE_NOW_MS - (chIdx + epIdx + 1) * 2 * MIN,
        threads: hasThread
          ? [
              {
                address: threadAddr,
                name: copy.threadTitle,
                updatedAt: BASE_NOW_MS - 4 * MIN,
              },
            ]
          : [],
      });

      const secondaryPlaceAddr = `${binding.type}:#unlisted-${bot.id}-${chIdx}-${epIdx}`;
      if (binding.wakeFrom && binding.wakeFrom.length > 0 && epIdx === 0) {
        places.push({
          address: secondaryPlaceAddr,
          channelId: binding.id,
          platform: binding.type,
          name: binding.type === 'email' ? 'newsletter@external.example' : '#random-announcements',
          kind: binding.type === 'email' ? 'dm' : 'group',
          description: '未列入 wakeFrom 白名单，Gateway 仅记录元数据并略去正文',
          inWakeFromList: false,
          updatedAt: BASE_NOW_MS - 27 * MIN,
          threads: [],
        });
      }

      const idPrefix = `msg-${bot.id}-${chIdx}-${epIdx}`;
      messages.push(
        {
          id: `${idPrefix}-1`,
          messageAddress: `${entry.placeAddress}/m-9401`,
          botId: bot.id,
          channelId: binding.id,
          platform: binding.type,
          placeAddress: entry.placeAddress,
          threadAddress: hasThread ? threadAddr : undefined,
          eventKind: 'message',
          timestamp: BASE_NOW_MS - (4 + chIdx * 3) * MIN,
          senderName: copy.senderName,
          senderAddress: copy.senderAddress,
          senderIsBot: copy.senderIsBot,
          fromMe: false,
          mentionsMe: true,
          wakeDecision: 'mention',
          text: copy.mentionText,
          rawJsonPreview: JSON.stringify(
            {
              event_id: `evt_${bot.id}_9401`,
              channel: binding.id,
              place: entry.placeAddress,
              mentions: [binding.selfAddress ?? `@${bot.id}`],
              token: '[secret]',
            },
            null,
            2,
          ),
        },
        {
          id: `${idPrefix}-2`,
          messageAddress: `${entry.placeAddress}/m-9402`,
          botId: bot.id,
          channelId: binding.id,
          platform: binding.type,
          placeAddress: entry.placeAddress,
          threadAddress: hasThread ? threadAddr : undefined,
          eventKind: 'outbox_notice',
          timestamp: BASE_NOW_MS - (3 + chIdx * 3) * MIN,
          senderName: bot.name,
          senderAddress: binding.selfAddress ?? `${binding.type}:@${bot.id}`,
          senderIsBot: true,
          fromMe: true,
          mentionsMe: false,
          wakeDecision: 'self',
          text: copy.replyText,
          sendState: 'sent',
          rawJsonPreview: JSON.stringify(
            {
              send_id: `snd_${bot.id}_9402`,
              to_address: entry.placeAddress,
              state: 'sent',
              sent_at: BASE_NOW_MS - (3 + chIdx * 3) * MIN,
            },
            null,
            2,
          ),
        },
        {
          id: `${idPrefix}-3`,
          botId: bot.id,
          channelId: binding.id,
          platform: binding.type,
          placeAddress: entry.placeAddress,
          eventKind: binding.type === 'discord' ? 'update' : 'message',
          timestamp: BASE_NOW_MS - (14 + chIdx * 2) * MIN,
          senderName: 'dev-observer',
          senderAddress: `${binding.type}:@human_dev02`,
          senderIsBot: false,
          fromMe: false,
          mentionsMe: false,
          wakeDecision: bot.judge === 'off' ? 'heard' : 'relevant',
          text: copy.relevantText,
          rawJsonPreview: JSON.stringify(
            {
              event_id: `evt_${bot.id}_9385`,
              kind: binding.type === 'discord' ? 'update' : 'message',
              judge: bot.judge,
              related: 0.9142,
              respond: 0.8731,
              decision: bot.judge === 'off' ? 'heard' : 'relevant',
            },
            null,
            2,
          ),
        },
        {
          id: `${idPrefix}-4`,
          botId: bot.id,
          channelId: binding.id,
          platform: binding.type,
          placeAddress: entry.placeAddress,
          eventKind: binding.type === 'slack' ? 'delete' : 'reaction_added',
          timestamp: BASE_NOW_MS - (19 + chIdx * 2) * MIN,
          senderName: 'Lead-Dev',
          senderAddress: binding.type === 'discord' ? 'discord:@1901002003004005900' : `${binding.type}:@lead_dev`,
          senderIsBot: false,
          fromMe: false,
          mentionsMe: false,
          wakeDecision: binding.type === 'slack' ? 'log' : 'judge_no',
          text:
            binding.type === 'slack'
              ? '[delete] 已撤销一条重复草稿消息（仅归档日志）'
              : 'white_check_mark (reaction on m-9402)',
          rawJsonPreview: JSON.stringify(
            {
              kind: binding.type === 'slack' ? 'delete' : 'reaction_added',
              emoji: binding.type === 'slack' ? undefined : 'white_check_mark',
              target_message: `${entry.placeAddress}/m-9402`,
              related: 0.0841,
              respond: 0.0192,
              wake: binding.type === 'slack' ? 'log' : 'judge_no',
            },
            null,
            2,
          ),
        },
        {
          id: `${idPrefix}-5`,
          botId: bot.id,
          channelId: binding.id,
          platform: binding.type,
          placeAddress: entry.placeAddress,
          eventKind: 'message',
          timestamp: BASE_NOW_MS - (22 + chIdx * 2) * MIN,
          senderName: 'orchestrator-mba',
          senderAddress: `${binding.type}:@orchestrator`,
          senderIsBot: true,
          fromMe: false,
          mentionsMe: true,
          wakeDecision: 'steer',
          text: copy.steerText,
          rawJsonPreview: JSON.stringify(
            {
              kind: 'message',
              wake: 'steer',
              injected_while_busy: true,
            },
            null,
            2,
          ),
        },
      );

      if (binding.wakeFrom && binding.wakeFrom.length > 0 && epIdx === 0) {
        messages.push({
          id: `${idPrefix}-unlisted`,
          botId: bot.id,
          channelId: binding.id,
          platform: binding.type,
          placeAddress: secondaryPlaceAddr,
          eventKind: 'system',
          timestamp: BASE_NOW_MS - 27 * MIN,
          senderName: 'external-sender',
          senderAddress: `${binding.type}:@unlisted_user_09`,
          senderIsBot: false,
          fromMe: false,
          mentionsMe: false,
          wakeDecision: 'unlisted',
          text: '[unlisted] 来源不在 wakeFrom 白名单中，Gateway 已略去消息正文与附件，仅保留事件元数据。',
          rawJsonPreview: JSON.stringify(
            {
              kind: 'message',
              wake: 'unlisted',
              place: secondaryPlaceAddr,
              body_omitted: true,
            },
            null,
            2,
          ),
        });
      }
    });
  });

  return { places, messages };
}

export function createBotDetailBundle(bot: Bot, host: Host): BotDetailBundle {
  const traces = buildTraces(bot);
  const { places, messages } = buildChannelPlacesAndMessages(bot);
  const primaryPlace = getPrimaryPlaceAddress(bot);

  const recentWakes: readonly BotWakeRecord[] = [
    ...(bot.status === 'waiting' || bot.status === 'error'
      ? [
          {
            id: `wk-${bot.id}-pending`,
            at: BASE_NOW_MS - 28 * SEC,
            reason: bot.status === 'error' ? ('model' as const) : ('timer' as const),
            place: primaryPlace,
            submissionId: '1125',
            pendingDelivery: true,
            summaryText:
              bot.status === 'error'
                ? '待投递：等待模型冷却窗口结束或配置修复后重新拉起'
                : '待投递：排队唤醒等待主会话空闲槽位',
            traceId: traces[0]?.traceId,
          },
        ]
      : []),
    {
      id: `wk-${bot.id}-1`,
      at: BASE_NOW_MS - 5 * MIN,
      reason: bot.id === 'feishu-oncall' ? 'routine' : 'mention',
      place: primaryPlace,
      submissionId: '1124',
      pendingDelivery: false,
      summaryText: bot.statusReason ?? '处理最新频道提及并更新上下文摘要',
      traceId: traces[0]?.traceId,
    },
    {
      id: `wk-${bot.id}-2`,
      at: BASE_NOW_MS - 32 * MIN,
      reason: bot.judge === 'off' ? 'timer' : 'relevant',
      place: primaryPlace,
      submissionId: '1112',
      pendingDelivery: false,
      summaryText:
        bot.judge === 'off'
          ? '定时自检唤醒：核对子任务状态与缓存效率'
          : `前置判断器 ${bot.judge} 判定高相关（relevant），唤醒同步进展`,
      traceId: traces[1]?.traceId,
    },
    {
      id: `wk-${bot.id}-3`,
      at: BASE_NOW_MS - 68 * MIN,
      reason: bot.judge === 'off' ? 'routine' : 'heard',
      place: primaryPlace,
      submissionId: '1098',
      pendingDelivery: false,
      summaryText:
        bot.judge === 'off'
          ? 'look 例程巡检：无高优先级阻塞项，快速归档结束'
          : '前置分类器拦截低相关噪音（judge_no），零主模型 Token 消耗',
      traceId: traces[2]?.traceId,
    },
  ];

  const liveSession: LiveSession = {
    botId: bot.id,
    workingTyping:
      bot.status === 'working'
        ? {
            submissionId: '#1124',
            place: primaryPlace,
            since: BASE_NOW_MS - 42 * SEC,
          }
        : undefined,
    modelHold:
      bot.id === 'feishu-oncall' && bot.status === 'error'
        ? {
            model: bot.model,
            cause: 'quota',
            since: BASE_NOW_MS - 18 * MIN,
            until: BASE_NOW_MS + 15 * MIN,
            nextCheckAt: BASE_NOW_MS + 15 * MIN,
            lastError:
              '429 Resource has been exhausted: quota window exceeded for magpie/google/gemini-4-hydrogen',
          }
        : undefined,
    promptCachePageStats: {
      requests: Math.max(6, Math.round(bot.tokenSummary24h.requestsCount * 0.45)),
      totalInputTokens: Math.round(bot.tokenSummary24h.totalInputTokens * 0.42),
      cacheReadTokens: Math.round(bot.tokenSummary24h.cacheReadTokens * 0.42),
      costUsd: Number((bot.tokenSummary24h.costUsd * 0.42).toFixed(2)),
      missedHalfCacheCount: bot.status === 'error' ? 5 : 2,
      missedHalfCacheCostUsd: bot.model.startsWith('ollama/')
        ? 0
        : Number((bot.tokenSummary24h.costUsd * (bot.status === 'error' ? 0.22 : 0.08)).toFixed(2)),
    },
    activeChildren: buildActiveChildren(bot),
    pendingTimers: buildTimers(bot),
    routines: buildRoutines(bot),
    recentWakes,
  };

  const relatedInterBot = GLOBAL_INTER_BOT_MESSAGES.filter(
    (msg) => msg.fromBotId === bot.id || msg.toBotId === bot.id,
  );
  const deepDataset = buildBotDeepDataset(bot, host);

  return {
    liveSession,
    history: buildHistory(bot),
    traces,
    tokenUsage: buildTokenUsageForBot(bot),
    config: buildConfigBundle(bot, host),
    interBotMessages: relatedInterBot,
    channelPlaces: places,
    channelMessages: messages,
    subagentTree: deepDataset.subagentTree,
    submissions: deepDataset.allSubmissions,
  };
}

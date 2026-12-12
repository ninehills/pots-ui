import type {
  Bot,
  ConversationEntryDetail,
  ConversationEntryFilterKind,
  ConversationPageDetail,
  ConversationPageMeta,
  ConversationPageQuery,
  ConversationToolCallDetail,
  DurableTaskRecordItem,
  Host,
  SpanNode,
  SpanTrace,
  SubagentBreadcrumbItem,
  SubagentSessionDetail,
  SubagentTaskNode,
  SubagentTreeFilter,
  SubmissionQueueItem,
} from '../types/pots';
import { BASE_NOW_MS } from '../utils/format';

const SEC = 1_000;
const MIN = 60 * SEC;
const HOUR = 60 * MIN;

interface SubagentDetailRecord {
  readonly node: SubagentTaskNode;
  readonly entries: readonly ConversationEntryDetail[];
  readonly submissions: readonly SubmissionQueueItem[];
  readonly tasks: readonly DurableTaskRecordItem[];
  readonly traces: readonly SpanTrace[];
}

export interface BotDeepDataset {
  readonly pages: readonly ConversationPageMeta[];
  readonly entriesByPage: ReadonlyMap<number, readonly ConversationEntryDetail[]>;
  readonly submissionsByPage: ReadonlyMap<number, readonly SubmissionQueueItem[]>;
  readonly currentNotesMd: string;
  readonly subagentTree: readonly SubagentTaskNode[];
  readonly subagentDetails: ReadonlyMap<string, SubagentDetailRecord>;
  readonly allSubmissions: readonly SubmissionQueueItem[];
}

function hashText(input: string): number {
  let acc = 0;
  for (let i = 0; i < input.length; i += 1) {
    acc = (acc * 31 + input.charCodeAt(i)) % 10_007;
  }
  return acc;
}

function getPrimaryPlace(bot: Bot): string {
  for (const ch of bot.channels) {
    if (ch.type === 'terminal') continue;
    if (ch.wakeFrom?.[0]) return ch.wakeFrom[0];
  }
  return 'discord:#1901002003004005001';
}

function computeFilterCategories(entry: {
  readonly kind: string;
  readonly thinkingText?: string;
  readonly toolCalls: readonly ConversationToolCallDetail[];
  readonly isError: boolean;
  readonly stopReason?: string;
  readonly submission?: SubmissionQueueItem;
}): readonly Exclude<ConversationEntryFilterKind, 'all'>[] {
  const categories = new Set<Exclude<ConversationEntryFilterKind, 'all'>>();
  if (entry.kind === 'bot.wake' || entry.kind === 'bot.brief' || entry.kind === 'pi.user') {
    categories.add('user');
  }
  if (entry.thinkingText && entry.thinkingText.trim().length > 0) {
    categories.add('thinking');
  }
  if (
    entry.toolCalls.length > 0 ||
    entry.kind === 'pi.tool-result' ||
    entry.kind === 'pi.tool_result'
  ) {
    categories.add('tool');
  }
  if (
    entry.kind === 'pi.system' ||
    entry.kind === 'pi.reset' ||
    entry.kind === 'pi.compaction' ||
    entry.kind === 'bot.model-back' ||
    entry.kind === 'bot.wake'
  ) {
    categories.add('system');
  }
  if (
    entry.isError ||
    entry.stopReason === 'error' ||
    entry.submission?.uiStatus === 'failed' ||
    entry.toolCalls.some((call) => call.isError)
  ) {
    categories.add('error');
  }
  return Array.from(categories);
}

function buildLongSystemPrompt(bot: Bot, host: Host): string {
  return [
    `# Runtime Context Injection · ${bot.name}`,
    `host: ${host.alias} (${host.hostname}, ${host.osDescription})`,
    `pots_home: ${host.potsHome}`,
    `bot_folder: ${host.potsHome}/bots/${bot.folderId ?? bot.id}`,
    `model: ${bot.model} (thinking=${bot.thinking}, judge=${bot.judge})`,
    `gateway_version: v${host.gateway.version} (pid=${host.gateway.pid ?? '-'}, service=${host.gateway.serviceKind})`,
    '',
    '## Active Extensions & Capabilities',
    '- npm:@pots/pi-agy (native file/command tool bridge)',
    '- ~/.pots/extensions/google-decisions/index.js (pre-wake classifier)',
    '- pi-durable SQLite WAL storage (read-only observer safe)',
    '',
    '## Security & Redaction Guardrails',
    '- All secret references in ~/.pots/secrets/*.env are masked as [secret]',
    '- External channel allowlist enforced via wakeFrom; non-whitelisted traffic logged as unlisted',
    '- Turn Page recommended threshold: 400,000 tokens; auto compaction threshold: ' +
      `${bot.context.compactAtTokens.toLocaleString('en-US')} tokens`,
    '- Child agent concurrency cap: settings.maxChildren = ' +
      `${bot.id === 'orchestrator-mba' ? 6 : 4}`,
  ].join('\n');
}

function buildMultilineCommandOutput(bot: Bot, host: Host): string {
  return [
    `Command exited with code 0`,
    `[probe] pots_home=${host.potsHome} host=${host.alias} pid=${host.gateway.pid ?? 4115}`,
    `[probe] sqlite_mode=WAL read_only_snapshot=ok busy_timeout_ms=3000`,
    `[probe] control_sock=~/.pots/bots/${bot.folderId ?? bot.id}/control.sock latency=6ms`,
    `[context] page=#${bot.context.pageIndex} used=${bot.context.usedTokens} window=${bot.context.windowTokens}`,
    `[context] compact_at=${bot.context.compactAtTokens} turn_page_recommended=400000`,
    `[judge] classifier=${bot.judge} threshold=0.65 context_messages=12`,
    `[channels] bound=${bot.channels.length} connected=${bot.channels.filter((c) => c.connected).length}`,
    `[secrets] scanned=${bot.channels.filter((c) => c.type !== 'terminal').length} mode=stat-only payload=[secret]`,
    `[tasks] active_children=${bot.activeChildrenCount} pending_timers=${bot.pendingTimersCount}`,
    `[usage_24h] requests=${bot.tokenSummary24h.requestsCount} input=${bot.tokenSummary24h.totalInputTokens}`,
    `[usage_24h] cache_read=${bot.tokenSummary24h.cacheReadTokens} cache_write=${bot.tokenSummary24h.cacheWriteTokens}`,
    `[usage_24h] output=${bot.tokenSummary24h.outputTokens} equivalent_cost_usd=${bot.tokenSummary24h.costUsd.toFixed(2)}`,
    `[spans_7d] table=gw_spans rows=482 linked_children=ok`,
    `[result] readonly_health_check=PASS warnings=0`,
  ].join('\n');
}

function buildMainPages(bot: Bot, host: Host): {
  readonly pages: readonly ConversationPageMeta[];
  readonly entriesByPage: ReadonlyMap<number, readonly ConversationEntryDetail[]>;
  readonly submissionsByPage: ReadonlyMap<number, readonly SubmissionQueueItem[]>;
  readonly currentNotesMd: string;
  readonly allSubmissions: readonly SubmissionQueueItem[];
} {
  const currentPageIndex = Math.max(2, bot.context.pageIndex);
  const prevPageIndex = currentPageIndex - 1;
  const archivePageIndex = Math.max(1, prevPageIndex - 1);
  const hasThreePages = currentPageIndex >= 3;
  const place = getPrimaryPlace(bot);
  const hash = hashText(bot.id);
  const baseId = 400 + (hash % 300);
  const isLocalModel = bot.model.startsWith('ollama/');
  const isErrorBot = bot.status === 'error';

  const currentNotesMd = [
    `# Handoff Notes (Page #${currentPageIndex})`,
    '',
    `- 最近翻页时间：${new Date(bot.context.lastTurnPageAt ?? BASE_NOW_MS - 3 * HOUR).toISOString()}`,
    `- 当前跟踪事项：${bot.statusReason ?? '常驻监听已绑定外部频道与例程调度'}`,
    `- 关联通道数：${bot.channels.length}（含 terminal 本地通道），活跃子任务：${bot.activeChildrenCount}，待触发定时器：${bot.pendingTimersCount}`,
    `- 脱敏约定：所有凭据引用保持 [secret]，示例域名仅使用 *.example`,
    `- 下一步计划：持续监控 Prompt Cache 命中率与跨主机拓扑健康状态`,
  ].join('\n');

  const prevNotesMd = [
    `# Handoff Notes (Page #${prevPageIndex})`,
    '',
    `- 上一周期上下文达到 386,400 tokens，达到 400k 推荐翻页阈值前主动执行 pots turn-page`,
    `- 已归档 24 条核心工具调用与 3 条完整 gw_spans 追踪链路`,
    `- 待续事项：验证多级子 Agent 树下钻与双源工具调用解析准确性`,
  ].join('\n');

  const sub1118: SubmissionQueueItem = {
    id: 1118,
    conversationId: 1,
    requestId: `req-${bot.id}-1118`,
    submissionType: 'input',
    rawStatus: 'done',
    uiStatus: 'completed',
    entryId: baseId + 3,
    answerEntryId: baseId + 4,
    traceparent: `00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01`,
    timestamp: BASE_NOW_MS - 26 * MIN,
  };

  const sub1122: SubmissionQueueItem = {
    id: 1122,
    conversationId: 1,
    requestId: `req-${bot.id}-1122`,
    submissionType: 'continue',
    rawStatus: 'unanswered',
    uiStatus: isErrorBot ? 'failed' : 'aborted',
    entryId: baseId + 5,
    failureReason: isErrorBot ? 'model_error' : 'aborted',
    failureDetail: isErrorBot
      ? 'HTTP 429 Resource has been exhausted (model hold active)'
      : '被更新的高优先级 steer 指令中断，自动合并至下一提交',
    timestamp: BASE_NOW_MS - 14 * MIN,
  };

  const sub1124: SubmissionQueueItem = {
    id: 1124,
    conversationId: 1,
    requestId: `req-${bot.id}-1124`,
    submissionType: 'input',
    rawStatus: bot.status === 'working' ? 'placed' : isErrorBot ? 'unanswered' : 'done',
    uiStatus: bot.status === 'working' ? 'running' : isErrorBot ? 'failed' : 'completed',
    entryId: baseId + 6,
    answerEntryId: baseId + 7,
    failureReason: isErrorBot ? 'model_error' : undefined,
    failureDetail: isErrorBot
      ? bot.hasDefinitionError
        ? 'bot.json schema validation failed on channels[1]: missing TG_MIRROR_TOKEN'
        : 'model hold active: quota window exceeded'
      : undefined,
    timestamp: BASE_NOW_MS - 5 * MIN,
  };

  const sub1125: SubmissionQueueItem = {
    id: 1125,
    conversationId: 1,
    requestId: `req-${bot.id}-1125`,
    submissionType: 'input',
    rawStatus: 'queued',
    uiStatus: 'queued',
    timestamp: BASE_NOW_MS - 22 * SEC,
  };

  const currentSubmissions: readonly SubmissionQueueItem[] =
    bot.status === 'working' || bot.status === 'waiting' || isErrorBot
      ? [sub1125, sub1124, sub1122, sub1118]
      : [sub1124, sub1122, sub1118];

  const resetFullText = [
    `[turned the page] A new context starts here.`,
    ``,
    `## What you wrote to yourself when you turned the page`,
    `任务结项清空上下文，待命接续跨主机可观测性控制台任务并保持 ${place} 通道同步。`,
    ``,
    `## Full notes (${host.potsHome}/bots/${bot.folderId ?? bot.id}/notes.md)`,
    currentNotesMd,
  ].join('\n');

  const toolCalls1: readonly ConversationToolCallDetail[] = [
    {
      callId: `agy-${baseId}-read`,
      toolName: 'read_file',
      source: 'agy-native',
      argsJson: JSON.stringify(
        {
          Path: 'docs/rfc/pots-ui-electron-rfc.md',
          StartLine: 152,
          EndLine: 260,
        },
        null,
        2,
      ),
      argsPreview: '{"Path": "docs/rfc/pots-ui-electron-rfc.md", "StartLine": 152, "EndLine": 260}',
      status: 'completed',
      isError: false,
      durationMs: 42,
      resultText: [
        'Showing lines 152-260 of 828',
        '152: ## 3. 冻结共享类型与 IPC / `PotsHostAdapter` 契约',
        '158: export const POTS_IPC_CHANNELS = {',
        '159:   RUNTIME_GET_CONFIG: "pots:runtime:get-config",',
        '166:   BOT_GET_CONVERSATION_PAGE: "pots:bot:get-conversation-page",',
        '168:   BOT_GET_SUBAGENT_SESSION: "pots:bot:get-subagent-session",',
        '176:   EVENT_CLUSTER_UPDATED: "pots:event:cluster-updated",',
        '177: } as const;',
      ].join('\n'),
      resultPreview: '读取 109 行，核对 POTS_IPC_CHANNELS 与冻结共享类型契约。',
    },
    {
      callId: `agy-${baseId}-cmd`,
      toolName: 'run_command',
      source: 'agy-native',
      argsJson: JSON.stringify(
        {
          CommandLine: 'pots context && pots routine list && pots wake --list',
          WaitMsBeforeAsync: 5000,
          toolSummary: 'Inspect pots context and schedules',
        },
        null,
        2,
      ),
      argsPreview: '{"CommandLine": "pots context && pots routine list && pots wake --list"}',
      status: 'completed',
      exitCode: 0,
      isError: false,
      durationMs: 318,
      resultText: buildMultilineCommandOutput(bot, host),
      resultPreview: `exit 0 · page=#${bot.context.pageIndex} used=${bot.context.usedTokens} readonly_health_check=PASS`,
    },
    {
      callId: `pi-${baseId}-send`,
      toolName: 'send',
      source: 'pi-tool',
      argsJson: JSON.stringify(
        {
          to: place,
          text: `[STATUS] ${bot.name} 只读巡检完成：上下文 ${Math.round((bot.context.usedTokens / bot.context.windowTokens) * 100)}%，Prompt Cache 命中稳定，零异常项。`,
          toolSummary: 'Send status summary to channel',
        },
        null,
        2,
      ),
      argsPreview: `{"to": "${place}", "text": "[STATUS] ${bot.name} 只读巡检完成..."}`,
      status: 'completed',
      isError: false,
      durationMs: 285,
      resultText: JSON.stringify(
        {
          ok: true,
          messageAddress: `${place}/m-9402`,
          sendId: `snd_${bot.id}_1118`,
          state: 'sent',
        },
        null,
        2,
      ),
      resultPreview: `message sent (${place}/m-9402)`,
    },
  ];

  const toolCalls2: readonly ConversationToolCallDetail[] = [
    {
      callId: `pi-${baseId}-task`,
      toolName: 'task',
      source: 'pi-tool',
      argsJson: JSON.stringify(
        {
          action: 'list',
          toolSummary: 'List active child agents',
        },
        null,
        2,
      ),
      argsPreview: '{"action": "list"}',
      status: isErrorBot ? 'failed' : 'completed',
      exitCode: isErrorBot ? 1 : 0,
      isError: isErrorBot,
      durationMs: 112,
      resultText: isErrorBot
        ? [
            'Error: model hold active (HTTP 429 Resource has been exhausted)',
            '  at DurableAgentRunner.requestModel (dist/agent/runner.js:418:15)',
            '  at async DurableAgentRunner.step (dist/agent/runner.js:271:9)',
            `  at async Bot.handleSubmission (dist/bot/bot.js:612:7) [bot=${bot.id}]`,
          ].join('\n')
        : JSON.stringify(
            {
              activeChildren: bot.activeChildrenCount,
              pendingTimers: bot.pendingTimersCount,
              status: bot.status,
            },
            null,
            2,
          ),
      resultPreview: isErrorBot
        ? 'Error: model hold active (HTTP 429 Resource has been exhausted)'
        : `activeChildren=${bot.activeChildrenCount}, pendingTimers=${bot.pendingTimersCount}`,
    },
  ];

  const systemPromptFull = buildLongSystemPrompt(bot, host);

  const rawCurrentEntries: Omit<ConversationEntryDetail, 'filterCategories'>[] = [
    {
      id: baseId + 1,
      conversationId: 1,
      commitSeq: 410 + (hash % 40),
      kind: 'pi.reset',
      role: 'system',
      timestamp: bot.context.lastTurnPageAt ?? BASE_NOW_MS - 3 * HOUR,
      head: baseId + 1,
      summary: `Turn Page 至 Page #${currentPageIndex}（加载交接笔记 ${currentNotesMd.length} 字符，head = entry #${baseId + 1}）`,
      fullText: resetFullText,
      toolCalls: [],
      isError: false,
    },
    {
      id: baseId + 2,
      conversationId: 1,
      commitSeq: 411 + (hash % 40),
      kind: 'pi.system',
      role: 'system',
      timestamp: (bot.context.lastTurnPageAt ?? BASE_NOW_MS - 3 * HOUR) + 12 * SEC,
      summary: `系统上下文注入（${host.alias} · ${bot.model} · 安全脱敏与扩展配置）`,
      fullText: systemPromptFull,
      toolCalls: [],
      isError: false,
    },
    {
      id: baseId + 3,
      conversationId: 1,
      commitSeq: 418 + (hash % 40),
      kind: 'bot.wake',
      role: 'user',
      timestamp: BASE_NOW_MS - 26 * MIN,
      wakeMeta: {
        reason: 'mention',
        place,
      },
      submission: sub1118,
      summary: `[wake] mention · ${place} · 核对当前契约版本、SQLite 只读快照健康度并同步状态摘要。`,
      fullText: [
        `[wake] someone mentioned you`,
        `Place: ${place}`,
        `From: orchestrator-mba`,
        `Text: @${bot.id} 请核对当前 RFC 冻结契约、本地只读 SQLite 健康度及上下文缓存效率，完成后在频道回报状态摘要。`,
      ].join('\n'),
      toolCalls: [],
      isError: false,
    },
    {
      id: baseId + 4,
      conversationId: 1,
      commitSeq: 422 + (hash % 40),
      kind: 'pi.assistant',
      role: 'assistant',
      timestamp: BASE_NOW_MS - 24 * MIN,
      submission: sub1118,
      model: bot.model,
      thinkingLevel: bot.thinking,
      stopReason: 'stop',
      durationMs: 4_820,
      summary: `已完成只读契约核验与运行态健康检查（exit 0，零告警），摘要已投递至 ${place}。`,
      fullText: [
        `已完成 ${bot.name} 只读核验：`,
        `1. 契约检查：已对照 docs/rfc/pots-ui-electron-rfc.md 确认 IPC 通道与冻结共享类型一致。`,
        `2. 宿主探针：control.sock 延迟 6ms，SQLite WAL 只读快照无锁冲突，凭据路径统一以 [secret] 脱敏展示。`,
        `3. 频道回报：结果已投递至 ${place}/m-9402。`,
      ].join('\n'),
      thinkingSummary:
        '1. 对照冻结 RFC 校验共享类型与通道名；2. 通过只读命令采集 context 与 routine 状态；3. 按平实技术文档语体向频道发送结果。',
      thinkingText: [
        `1. 首先读取 docs/rfc/pots-ui-electron-rfc.md 第 3 节，核对 POTS_IPC_CHANNELS 与 PotsHostAdapter 签名，确保不存在字段漂移。`,
        `2. 执行只读状态命令采集当前上下文水位（${bot.context.usedTokens} / ${bot.context.windowTokens}）、Prompt Cache 命中率与定时例程队列。`,
        `3. 检查所有返回输出是否包含未脱敏凭据或绝对路径，确认全部符合 [secret] 与 ~ 规范后通过 send 工具回传 ${place}。`,
      ].join('\n'),
      toolCalls: toolCalls1,
      usage: {
        uncachedInput: 6_420,
        cacheRead: 138_900,
        cacheWrite: 3_800,
        totalInput: 149_120,
        output: 2_460,
        reasoningTokens: 1_180,
        totalTokens: 151_580,
        costUsd: isLocalModel ? 0 : 0.098,
      },
      isError: false,
    },
    {
      id: baseId + 5,
      conversationId: 1,
      commitSeq: 429 + (hash % 40),
      kind: 'bot.wake',
      role: 'user',
      timestamp: BASE_NOW_MS - 14 * MIN,
      wakeMeta: {
        reason: isErrorBot ? 'routine' : 'steer',
        place,
      },
      submission: sub1122,
      summary: isErrorBot
        ? `[wake] routine (alert-probe) · 触发周期探测，遭遇模型配额限流（429）。`
        : `[wake] steer · 运行中追单合并：补充采集子 Agent 树与单步 Token 分项。`,
      fullText: isErrorBot
        ? `[wake] routine alert-probe\n检测到周期告警探测任务触发，尝试调用 ${bot.model} 汇总状态时返回 HTTP 429 Resource has been exhausted。`
        : `[wake] steer\n运行中追单：请一并核对多级子 Agent 树与近 7 日 gw_spans 关联链路。`,
      toolCalls: [],
      isError: isErrorBot,
      errorText: isErrorBot
        ? 'HTTP 429 Resource has been exhausted: quota window exceeded for current provider.'
        : undefined,
    },
    {
      id: baseId + 6,
      conversationId: 1,
      commitSeq: 434 + (hash % 40),
      kind: 'bot.wake',
      role: 'user',
      timestamp: BASE_NOW_MS - 5 * MIN,
      wakeMeta: {
        reason: isErrorBot ? 'model' : 'mention',
        place,
      },
      submission: sub1124,
      summary: isErrorBot
        ? `[wake] model-retry · 冷却窗口复测并检查待投递队列状态。`
        : `[wake] mention · 实时追踪子任务并行进度并同步最新上下文统计。`,
      fullText: isErrorBot
        ? `[wake] model retry\n尝试在模型冷却窗口到期后重新消费积压提交 #1124。`
        : `[wake] mention · ${place}\n请核查当前运行中的子 Agent 状态、待触发定时器与最近一次 Prompt Cache 命中率。`,
      toolCalls: [],
      isError: false,
    },
    {
      id: baseId + 7,
      conversationId: 1,
      commitSeq: 438 + (hash % 40),
      kind: 'pi.assistant',
      role: 'assistant',
      timestamp: BASE_NOW_MS - 4 * MIN,
      submission: sub1124,
      model: bot.model,
      thinkingLevel: bot.thinking,
      stopReason: isErrorBot ? 'error' : 'stop',
      durationMs: 2_640,
      summary: bot.statusReason ?? '运行正常，已完成子任务状态与上下文缓存核查。',
      fullText: isErrorBot
        ? `执行受阻：${bot.statusReason ?? '模型配额受限或配置存在校验错误'}。已保留上次有效状态等待恢复。`
        : `实时核查完成：${bot.statusReason ?? '运行平稳'}。活跃子 Agent ${bot.activeChildrenCount} 个，待触发定时器 ${bot.pendingTimersCount} 项。`,
      thinkingSummary: '核对活跃子 Agent 列表、待触发定时器以及本页 Prompt Cache 命中趋势。',
      thinkingText: [
        `检查当前子任务并发状态与等待消息队列，确认无僵尸子任务。`,
        `核对本页上下文水位（${Math.round((bot.context.usedTokens / bot.context.windowTokens) * 100)}%），决定维持当前页继续执行还是准备 Turn Page。`,
      ].join('\n'),
      toolCalls: toolCalls2,
      usage: {
        uncachedInput: 4_800,
        cacheRead: 146_200,
        cacheWrite: 1_900,
        totalInput: 152_900,
        output: 1_840,
        reasoningTokens: 740,
        totalTokens: 154_740,
        costUsd: isLocalModel ? 0 : 0.076,
      },
      isError: isErrorBot,
      errorText: isErrorBot ? sub1124.failureDetail : undefined,
    },
  ];

  const currentEntries: readonly ConversationEntryDetail[] = rawCurrentEntries.map((entry) => ({
    ...entry,
    filterCategories: computeFilterCategories(entry),
  }));

  const prevSub1042: SubmissionQueueItem = {
    id: 1042,
    conversationId: 1,
    requestId: `req-${bot.id}-1042`,
    submissionType: 'input',
    rawStatus: 'done',
    uiStatus: 'completed',
    entryId: 243,
    answerEntryId: 244,
    timestamp: BASE_NOW_MS - 8 * HOUR,
  };

  const prevToolCalls: readonly ConversationToolCallDetail[] = [
    {
      callId: `agy-${baseId}-turnpage`,
      toolName: 'run_command',
      source: 'agy-native',
      argsJson: JSON.stringify(
        {
          CommandLine: 'pots turn-page --note "归档上一阶段上下文，待命"',
          WaitMsBeforeAsync: 5000,
        },
        null,
        2,
      ),
      argsPreview: '{"CommandLine": "pots turn-page --note \\"归档上一阶段上下文，待命\\""}',
      status: 'completed',
      exitCode: 0,
      isError: false,
      durationMs: 194,
      resultText: `Command exited with code 0\nturned to page #${currentPageIndex} (notes persisted: ${prevNotesMd.length} chars)`,
      resultPreview: `turned to page #${currentPageIndex}`,
    },
  ];

  const rawPrevEntries: Omit<ConversationEntryDetail, 'filterCategories'>[] = [
    {
      id: 241,
      conversationId: 1,
      commitSeq: 290,
      kind: 'pi.compaction',
      role: 'system',
      timestamp: BASE_NOW_MS - 10 * HOUR,
      head: 238,
      summary: '自动上下文压缩（pi.compaction）：保留最近 64,000 tokens，释放 210,400 tokens 历史工具输出。',
      fullText:
        'Compaction completed: kept recent 64,000 tokens (head = entry #238), summarized 28 prior turns and released 210,400 tokens of historical tool stdout.',
      toolCalls: [],
      isError: false,
    },
    {
      id: 242,
      conversationId: 1,
      commitSeq: 295,
      kind: 'pi.system',
      role: 'system',
      timestamp: BASE_NOW_MS - 9 * HOUR,
      summary: '系统上下文重载：同步 ~/.pots/settings.json 与扩展路由。',
      fullText: systemPromptFull,
      toolCalls: [],
      isError: false,
    },
    {
      id: 243,
      conversationId: 1,
      commitSeq: 301,
      kind: 'bot.wake',
      role: 'user',
      timestamp: BASE_NOW_MS - 8 * HOUR,
      wakeMeta: {
        reason: 'routine',
        place,
      },
      submission: prevSub1042,
      summary: '[wake] routine (look) · 定时巡检未读线程与配置健康状态。',
      fullText: `[wake] routine look\n定时巡检任务触发：核查 ${place} 未读消息与上下文占用水位。`,
      toolCalls: [],
      isError: false,
    },
    {
      id: 244,
      conversationId: 1,
      commitSeq: 304,
      kind: 'pi.assistant',
      role: 'assistant',
      timestamp: BASE_NOW_MS - 7 * HOUR - 58 * MIN,
      submission: prevSub1042,
      model: bot.model,
      thinkingLevel: bot.thinking,
      stopReason: 'stop',
      durationMs: 3_120,
      summary: '完成例程巡检并执行 Turn Page，避免上下文缓存过期后触发全量重写。',
      fullText: `例程巡检无高优先级阻塞项。上下文已达 386k tokens，已写入交接笔记并切换至 Page #${currentPageIndex}。`,
      thinkingSummary: '上下文接近 400k 推荐翻页阈值，写入交接摘要后触发 pots turn-page。',
      thinkingText:
        '检查当前上下文水位为 386,400 tokens，继续累积会导致缓存失效后重写成本显著上升，因此先归档交接笔记至 notes.md 并执行翻页。',
      toolCalls: prevToolCalls,
      usage: {
        uncachedInput: 3_200,
        cacheRead: 342_000,
        cacheWrite: 0,
        totalInput: 345_200,
        output: 920,
        reasoningTokens: 410,
        totalTokens: 346_120,
        costUsd: isLocalModel ? 0 : 0.052,
      },
      isError: false,
    },
  ];

  const prevEntries: readonly ConversationEntryDetail[] = rawPrevEntries.map((entry) => ({
    ...entry,
    filterCategories: computeFilterCategories(entry),
  }));

  const archiveSub988: SubmissionQueueItem = {
    id: 988,
    conversationId: 1,
    requestId: `req-${bot.id}-988`,
    submissionType: 'input',
    rawStatus: 'done',
    uiStatus: 'completed',
    entryId: 102,
    answerEntryId: 103,
    timestamp: BASE_NOW_MS - 26 * HOUR,
  };

  const archiveEntries: readonly ConversationEntryDetail[] = [
    {
      id: 101,
      conversationId: 1,
      commitSeq: 120,
      kind: 'pi.system',
      role: 'system',
      timestamp: BASE_NOW_MS - 28 * HOUR,
      summary: '会话初始化完成，绑定频道白名单并建立只读追踪上下文。',
      fullText: systemPromptFull,
      toolCalls: [],
      isError: false,
      filterCategories: ['system'],
    },
    {
      id: 102,
      conversationId: 1,
      commitSeq: 125,
      kind: 'bot.wake',
      role: 'user',
      timestamp: BASE_NOW_MS - 26 * HOUR,
      wakeMeta: { reason: 'dm', place: 'terminal:dm-local' },
      submission: archiveSub988,
      summary: '[wake] dm · terminal:dm-local · 启动首轮自检并验证所有通道连接。',
      fullText: '[wake] dm · terminal:dm-local\npots chat 启动自检：验证渠道连接、判断器阈值与记忆索引。',
      toolCalls: [],
      isError: false,
      filterCategories: ['user', 'system'],
    },
    {
      id: 103,
      conversationId: 1,
      commitSeq: 128,
      kind: 'pi.assistant',
      role: 'assistant',
      timestamp: BASE_NOW_MS - 25 * HOUR - 59 * MIN,
      submission: archiveSub988,
      model: bot.model,
      thinkingLevel: bot.thinking,
      stopReason: 'stop',
      durationMs: 1_940,
      summary: '首轮自检通过，所有绑定渠道处于监听就绪态。',
      fullText: '首轮自检完成：channels 绑定正常，记忆索引可读，等待后续频道事件唤醒。',
      thinkingSummary: '确认渠道绑定与记忆索引路径无误后回复就绪状态。',
      thinkingText: '核验 bot.json 定义与 MEMORY.md 索引完整性，确认全部就绪。',
      toolCalls: [],
      usage: {
        uncachedInput: 18_400,
        cacheRead: 0,
        cacheWrite: 18_400,
        totalInput: 36_800,
        output: 460,
        totalTokens: 37_260,
        costUsd: isLocalModel ? 0 : 0.031,
      },
      isError: false,
      filterCategories: ['thinking'],
    },
  ];

  const summarizePage = (
    pageIndex: number,
    entries: readonly ConversationEntryDetail[],
    isCurrent: boolean,
    startedAt: number,
    endedAt: number | undefined,
    handoffNote: string,
    handoffNotesMd: string,
  ): ConversationPageMeta => {
    let toolCallCount = 0;
    let totalInputTokens = 0;
    let cacheReadTokens = 0;
    let outputTokens = 0;
    let totalCostUsd = 0;
    for (const entry of entries) {
      toolCallCount += entry.toolCalls.length;
      if (entry.usage) {
        totalInputTokens += entry.usage.totalInput;
        cacheReadTokens += entry.usage.cacheRead;
        outputTokens += entry.usage.output;
        totalCostUsd += entry.usage.costUsd;
      }
    }
    return {
      pageIndex,
      startEntryId: entries[0]?.id ?? 1,
      endEntryId: entries[entries.length - 1]?.id,
      startedAt,
      endedAt,
      isCurrent,
      handoffNote,
      handoffNotesMd,
      notesChars: handoffNotesMd.length,
      entryCount: entries.length,
      toolCallCount,
      totalInputTokens,
      cacheReadTokens,
      outputTokens,
      totalCostUsd: Number(totalCostUsd.toFixed(3)),
    };
  };

  const currentMeta = summarizePage(
    currentPageIndex,
    currentEntries,
    true,
    bot.context.lastTurnPageAt ?? BASE_NOW_MS - 3 * HOUR,
    undefined,
    `任务结项清空上下文，待命接续跨主机可观测性控制台任务并保持 ${place} 通道同步。`,
    currentNotesMd,
  );

  const prevMeta = summarizePage(
    prevPageIndex,
    prevEntries,
    false,
    BASE_NOW_MS - 14 * HOUR,
    bot.context.lastTurnPageAt ?? BASE_NOW_MS - 3 * HOUR,
    '上一周期上下文达到 386k tokens，在翻页前归档任务状态至 notes.md。',
    prevNotesMd,
  );

  const pages: ConversationPageMeta[] = [currentMeta, prevMeta];
  const entriesByPage = new Map<number, readonly ConversationEntryDetail[]>([
    [currentPageIndex, currentEntries],
    [prevPageIndex, prevEntries],
  ]);
  const submissionsByPage = new Map<number, readonly SubmissionQueueItem[]>([
    [currentPageIndex, currentSubmissions],
    [prevPageIndex, [prevSub1042]],
  ]);

  const allSubmissions: SubmissionQueueItem[] = [...currentSubmissions, prevSub1042];

  if (hasThreePages && archivePageIndex !== prevPageIndex) {
    const archiveMeta = summarizePage(
      archivePageIndex,
      archiveEntries,
      false,
      BASE_NOW_MS - 28 * HOUR,
      BASE_NOW_MS - 14 * HOUR,
      '初始会话页归档，完成首次渠道绑定与例程注册。',
      '# Archive Notes\n\n- 首次初始化完成并验证全部渠道只读连通。',
    );
    pages.push(archiveMeta);
    entriesByPage.set(archivePageIndex, archiveEntries);
    submissionsByPage.set(archivePageIndex, [archiveSub988]);
    allSubmissions.push(archiveSub988);
  }

  return {
    pages,
    entriesByPage,
    submissionsByPage,
    currentNotesMd,
    allSubmissions,
  };
}

function buildSubagentTrace(
  bot: Bot,
  childId: string,
  conversationId: number,
  startedAt: number,
  durationMs: number,
  isFailed: boolean,
  toolName: string,
  commandSummary: string,
  totalTokens: number,
  costUsd: number,
): SpanTrace {
  const traceId = `tr-${bot.id}-${childId}`;
  const endAt = startedAt + Math.max(1_200, durationMs);
  const p = (ratio: number) => startedAt + Math.round((endAt - startedAt) * ratio);
  const spans: SpanNode[] = [
    {
      spanId: `${traceId}-s01`,
      traceId,
      parentId: null,
      name: `pi.durable.submit (conv #${conversationId})`,
      category: 'agent-submit',
      startAt: startedAt,
      endAt,
      status: isFailed ? 'error' : 'ok',
      error: isFailed ? 'subagent tool execution returned non-zero exit code' : undefined,
      attributes: {
        'conversation.id': conversationId,
        childId,
        model: bot.model,
      },
    },
    {
      spanId: `${traceId}-s02`,
      traceId,
      parentId: `${traceId}-s01`,
      name: 'pi.durable.phase (request)',
      category: 'agent-phase',
      startAt: p(0.05),
      endAt: p(0.45),
      status: 'ok',
      attributes: {
        phase: 'request',
        turnIndex: 1,
      },
    },
    {
      spanId: `${traceId}-s03`,
      traceId,
      parentId: `${traceId}-s02`,
      name: 'pi.ai.request (stop=toolUse)',
      category: 'ai-request',
      startAt: p(0.08),
      endAt: p(0.43),
      status: 'ok',
      attributes: {
        model: bot.model,
        'usage.input': Math.round(totalTokens * 0.94),
        'usage.cache_read': Math.round(totalTokens * 0.82),
        'usage.output': Math.round(totalTokens * 0.06),
        'cost.total': costUsd,
      },
    },
    {
      spanId: `${traceId}-s04`,
      traceId,
      parentId: `${traceId}-s01`,
      name: `agy.tool (${toolName})`,
      category: 'tool-exec',
      startAt: p(0.47),
      endAt: p(0.86),
      status: isFailed ? 'error' : 'ok',
      error: isFailed ? 'SQLITE_BUSY timeout exceeded during simulated WAL contention' : undefined,
      attributes: {
        tool: toolName,
        command: commandSummary,
        exitCode: isFailed ? 1 : 0,
      },
    },
    {
      spanId: `${traceId}-s05`,
      traceId,
      parentId: `${traceId}-s01`,
      name: 'bot.child-reporter',
      category: 'child-run',
      startAt: p(0.88),
      endAt: p(0.98),
      status: isFailed ? 'error' : 'ok',
      attributes: {
        childId,
        reported: !isFailed,
      },
    },
  ];

  return {
    traceId,
    botId: bot.id,
    wakeReason: `child:${childId}`,
    place: getPrimaryPlace(bot),
    startAt: startedAt,
    endAt,
    totalTokens,
    cacheHitRatio: 0.87,
    totalCostUsd: costUsd,
    hasError: isFailed,
    spans,
  };
}

function buildSubagentEntries(
  node: SubagentTaskNode,
  toolName: string,
  toolArgs: Record<string, unknown>,
  toolOutput: string,
): {
  readonly entries: readonly ConversationEntryDetail[];
  readonly submissions: readonly SubmissionQueueItem[];
  readonly tasks: readonly DurableTaskRecordItem[];
} {
  const convId = node.conversationId;
  const sub1: SubmissionQueueItem = {
    id: convId * 10 + 1,
    conversationId: convId,
    requestId: `child-${node.childId}-brief`,
    submissionType: 'input',
    rawStatus: node.isActive ? 'placed' : node.status === 'failed' ? 'unanswered' : 'done',
    uiStatus: node.isActive
      ? 'running'
      : node.status === 'failed'
        ? 'failed'
        : node.status === 'aborted' || node.status === 'stopped'
          ? 'aborted'
          : 'completed',
    entryId: convId * 100 + 1,
    answerEntryId: convId * 100 + 2,
    failureReason: node.status === 'failed' ? 'tool_error' : undefined,
    failureDetail: node.errorText,
    timestamp: node.startedAt,
  };

  const toolDetail: ConversationToolCallDetail = {
    callId: `call-${node.childId}-1`,
    toolName,
    source: toolName === 'codemode' || toolName === 'task' ? 'pi-tool' : 'agy-native',
    argsJson: JSON.stringify(toolArgs, null, 2),
    argsPreview: JSON.stringify(toolArgs),
    status:
      node.status === 'running'
        ? 'running'
        : node.status === 'failed'
          ? 'failed'
          : node.status === 'aborted' || node.status === 'stopped'
            ? 'aborted'
            : 'completed',
    exitCode: node.status === 'failed' ? 1 : node.status === 'running' ? undefined : 0,
    isError: node.status === 'failed',
    durationMs: Math.min(node.durationMs, 4_250),
    resultText: toolOutput,
    resultPreview: toolOutput.split('\n')[0] ?? toolOutput.slice(0, 120),
  };

  const isFailed = node.status === 'failed';
  const rawEntries: Omit<ConversationEntryDetail, 'filterCategories'>[] = [
    {
      id: convId * 100 + 1,
      conversationId: convId,
      commitSeq: 1,
      kind: 'bot.brief',
      role: 'user',
      timestamp: node.startedAt,
      byTaskId: node.ownerTaskId,
      submission: sub1,
      wakeMeta: {
        reason: node.routine ? `routine:${node.routine}` : 'child.brief',
        place: node.place,
      },
      summary: node.brief.split('\n')[0] ?? node.title,
      fullText: node.brief,
      toolCalls: [],
      isError: false,
    },
    {
      id: convId * 100 + 2,
      conversationId: convId,
      commitSeq: 2,
      kind: 'pi.assistant',
      role: 'assistant',
      timestamp: node.startedAt + Math.min(node.durationMs, 8_000),
      byTaskId: node.taskId,
      submission: sub1,
      model: node.model,
      thinkingLevel: node.thinking,
      stopReason: isFailed ? 'error' : node.isActive ? 'toolUse' : 'stop',
      durationMs: Math.min(node.durationMs, 6_400),
      summary:
        node.errorText ??
        node.resultPreview ??
        node.latestProgressSummary ??
        `子任务 ${node.childId} 正在执行 ${toolName}`,
      fullText:
        node.resultText ??
        node.errorText ??
        `子 Agent ${node.childId}（${node.title}）执行中，当前阶段：${node.latestProgressSummary ?? '运行工具探针'}。`,
      thinkingSummary: `拆解子任务 ${node.childId} 目标，先执行只读校验工具并汇总结构化结果回传父会话。`,
      thinkingText: [
        `子任务 ${node.childId} 接收指令：${node.title}`,
        `1. 确认所有访问操作均遵循只读边界与 [secret] 脱敏约束。`,
        `2. 执行 ${toolName} 采集原始状态，并验证输出中无异常退出码。`,
        `3. 提炼结构化结论写入最终汇报，供父级会话（conv #${node.ownerConversationId}）继续决策。`,
      ].join('\n'),
      toolCalls: [toolDetail],
      usage: {
        uncachedInput: Math.max(
          800,
          node.tokenUsage.totalInputTokens -
            node.tokenUsage.cacheReadTokens -
            node.tokenUsage.cacheWriteTokens,
        ),
        cacheRead: node.tokenUsage.cacheReadTokens,
        cacheWrite: node.tokenUsage.cacheWriteTokens,
        totalInput: node.tokenUsage.totalInputTokens,
        output: node.tokenUsage.outputTokens,
        reasoningTokens: Math.round(node.tokenUsage.outputTokens * 0.42),
        totalTokens: node.tokenUsage.totalTokens,
        costUsd: node.tokenUsage.costUsd,
      },
      isError: isFailed,
      errorText: node.errorText,
    },
  ];

  const entries: readonly ConversationEntryDetail[] = rawEntries.map((entry) => ({
    ...entry,
    filterCategories: computeFilterCategories(entry),
  }));

  const tasks: readonly DurableTaskRecordItem[] = [
    {
      id: node.ownerTaskId ?? convId * 10,
      conversationId: node.ownerConversationId,
      kind: 'bot.child-anchor',
      status: node.isActive ? 'waiting' : 'terminal',
      abortRequested: node.abortRequested,
      background: node.background,
      startedAt: node.startedAt,
      endedAt: node.endedAt ?? node.stoppedAt,
      outcomeStatus: node.isActive
        ? undefined
        : node.status === 'failed'
          ? 'failed'
          : node.status === 'aborted' || node.status === 'stopped'
            ? 'aborted'
            : 'completed',
      errorText: node.errorText,
    },
    {
      id: node.taskId ?? convId * 10 + 1,
      conversationId: convId,
      ownerTaskId: node.ownerTaskId,
      kind: node.kind,
      status: node.rawTaskStatus,
      abortRequested: node.abortRequested,
      background: node.background,
      startedAt: node.startedAt,
      endedAt: node.endedAt ?? node.stoppedAt,
      outcomeStatus: node.isActive
        ? undefined
        : node.status === 'failed'
          ? 'failed'
          : node.status === 'aborted' || node.status === 'stopped'
            ? 'aborted'
            : 'completed',
      errorText: node.errorText,
    },
  ];

  return { entries, submissions: [sub1], tasks };
}

function buildSubagentsForBot(
  bot: Bot,
  host: Host,
): {
  readonly tree: readonly SubagentTaskNode[];
  readonly details: ReadonlyMap<string, SubagentDetailRecord>;
} {
  const details = new Map<string, SubagentDetailRecord>();
  const place = getPrimaryPlace(bot);
  const isLocalModel = bot.model.startsWith('ollama/');

  const register = (
    node: SubagentTaskNode,
    toolName: string,
    toolArgs: Record<string, unknown>,
    toolOutput: string,
  ): SubagentTaskNode => {
    const { entries, submissions, tasks } = buildSubagentEntries(
      node,
      toolName,
      toolArgs,
      toolOutput,
    );
    const trace = buildSubagentTrace(
      bot,
      node.childId,
      node.conversationId,
      node.startedAt,
      node.durationMs,
      node.status === 'failed',
      toolName,
      JSON.stringify(toolArgs).slice(0, 96),
      node.tokenUsage.totalTokens,
      node.tokenUsage.costUsd,
    );
    const enriched: SubagentTaskNode = {
      ...node,
      linkedTraceIds: [trace.traceId],
    };
    details.set(node.childId, {
      node: enriched,
      entries,
      submissions,
      tasks,
      traces: [trace],
    });
    return enriched;
  };

  if (bot.id === 'orchestrator-mba') {
    const c211 = register(
      {
        childId: 'c-211',
        taskId: 8211,
        reporterTaskIds: [8212],
        conversationId: 211,
        ownerConversationId: 209,
        ownerTaskId: 8209,
        parentChildId: 'c-209',
        depth: 2,
        title: '采样 gw_spans 与 pi_entries 双源工具调用解析延迟',
        kind: 'bot.child-runner',
        status: 'waiting',
        rawTaskStatus: 'waiting',
        isActive: true,
        abortRequested: false,
        background: true,
        model: 'agy/gemini-4-hydrogen',
        thinking: 'medium',
        place,
        startedAt: BASE_NOW_MS - 26 * SEC,
        durationMs: 26 * SEC,
        brief:
          '在只读模式下核对 pi.assistant 内嵌 [agy] 块与独立 pi.tool-result 条目合并后的解析耗时，确认单页查询延迟低于 50ms。',
        followUpMessagesCount: 0,
        waitingMessagesCount: 1,
        currentTool: {
          toolName: 'run_command',
          commandPreview: 'node scripts/bench-sqlite-snapshot.mjs --read-only',
          runningSince: BASE_NOW_MS - 5 * SEC,
          lastOutputLine: 'p50=11.4ms p95=28.2ms agy_blocks=42 pi_tools=19 wal_busy=0',
          lastOutputAt: BASE_NOW_MS - 1 * SEC,
        },
        latestProgressSummary: '已采样 61 条双源工具调用，p95 延迟 28.2ms，等待父子任务汇总',
        tokenUsage: {
          totalInputTokens: 48_200,
          cacheReadTokens: 39_600,
          cacheWriteTokens: 2_800,
          outputTokens: 1_940,
          totalTokens: 50_140,
          costUsd: 0.042,
          requestsCount: 3,
          toolCallsCount: 4,
        },
        linkedTraceIds: [],
        children: [],
      },
      'run_command',
      { CommandLine: 'node scripts/bench-sqlite-snapshot.mjs --read-only', WaitMsBeforeAsync: 5000 },
      [
        'Command exited with code 0',
        'dataset=~/.pots/bots/orchestrator-mba/bot.sqlite',
        'open_mode=readOnly timeout=3000ms',
        'entries_scanned=184 pages=5',
        'agy_native_blocks=42 pi_tool_calls=19 orphaned_results=0',
        'latency_p50_ms=11.4 latency_p95_ms=28.2 latency_max_ms=34.1',
        'wal_lock_conflicts=0',
      ].join('\n'),
    );

    const c209 = register(
      {
        childId: 'c-209',
        taskId: 8209,
        reporterTaskIds: [8210],
        conversationId: 209,
        ownerConversationId: 208,
        ownerTaskId: 8208,
        parentChildId: 'c-208',
        depth: 1,
        title: '校验 prototype 脱敏正则与 18140 端口健康探针',
        kind: 'bot.child-runner',
        status: 'running',
        rawTaskStatus: 'running',
        isActive: true,
        abortRequested: false,
        background: true,
        model: 'agy/gemini-4-hydrogen',
        thinking: 'high',
        place,
        startedAt: BASE_NOW_MS - 46 * SEC,
        durationMs: 46 * SEC,
        brief:
          '扫描工作树全部待提交文件与演示数据，确保零个人绝对路径、零真实密钥、零非 RFC 5737 内网 IP，并验证 18140 端口监听健康。',
        followUpMessagesCount: 1,
        waitingMessagesCount: 0,
        currentTool: {
          toolName: 'run_command',
          commandPreview: 'lsof -i:18140-18149 -n -P && rg -n "sk-|xoxb-|ghp_" src/',
          runningSince: BASE_NOW_MS - 8 * SEC,
          lastOutputLine: 'port 18140 listening (pots-ui preview, 0 leaks, 0 conflicts)',
          lastOutputAt: BASE_NOW_MS - 2 * SEC,
        },
        latestProgressSummary: '18140 端口健康，6 类脱敏正则扫描 0 命中，已派发 c-211 复测解析延迟',
        tokenUsage: {
          totalInputTokens: 96_400,
          cacheReadTokens: 81_200,
          cacheWriteTokens: 4_100,
          outputTokens: 3_420,
          totalTokens: 99_820,
          costUsd: 0.088,
          requestsCount: 5,
          toolCallsCount: 7,
        },
        linkedTraceIds: [],
        children: [c211],
      },
      'run_command',
      { CommandLine: 'lsof -i:18140-18149 -n -P && node scripts/check-redaction.mjs' },
      [
        'Command exited with code 0',
        'LISTEN 127.0.0.1:18140 (vite renderer dev server)',
        '[redaction-gate] rule=personal_home_path matches=0',
        '[redaction-gate] rule=api_tokens_and_pem matches=0',
        '[redaction-gate] rule=private_ipv4_non_rfc5737 matches=0',
        '[redaction-gate] rule=real_snowflake_ids matches=0',
        '[redaction-gate] rule=dot_agent_tracked matches=0',
        'STATUS: ALL 6 REDACTION GATES PASSED',
      ].join('\n'),
    );

    const c206 = register(
      {
        childId: 'c-206',
        taskId: 8206,
        reporterTaskIds: [8207],
        conversationId: 206,
        ownerConversationId: 208,
        ownerTaskId: 8208,
        parentChildId: 'c-208',
        depth: 1,
        title: '核对 Phase 1 RFC 冻结契约与前后端目录物理隔离边界',
        kind: 'bot.child-runner',
        status: 'completed',
        rawTaskStatus: 'terminal',
        isActive: false,
        abortRequested: false,
        background: false,
        model: 'agy/gemini-4-carbon',
        thinking: 'high',
        place,
        startedAt: BASE_NOW_MS - 19 * MIN,
        endedAt: BASE_NOW_MS - 16 * MIN - 12 * SEC,
        durationMs: 2 * MIN + 48 * SEC,
        brief:
          '对比 docs/rfc/pots-ui-electron-rfc.md 第 2.2 节与两份任务书，确认 wt-backend 与 wt-frontend 写目录零交叉。',
        followUpMessagesCount: 0,
        waitingMessagesCount: 0,
        resultPreview: '核对通过：backend 独占根目录配置与 src/main|preload|shared，frontend 独占 prototype/src 与 LICENSE/README，交集为空。',
        resultText: [
          'Phase 1 隔离边界核对结论：',
          '- wt-backend 独占：package.json、electron-builder.yml、tsconfig*.json、vite.config.ts、src/{shared,main,preload}/、tests/',
          '- wt-frontend 独占：prototype/index.html、prototype/src/**、LICENSE、README.md、README.zh-CN.md',
          '- 路径交集：0 个文件，Phase 2B 合并无预期冲突。',
        ].join('\n'),
        tokenUsage: {
          totalInputTokens: 132_000,
          cacheReadTokens: 114_800,
          cacheWriteTokens: 5_200,
          outputTokens: 4_180,
          totalTokens: 136_180,
          costUsd: 0.164,
          requestsCount: 6,
          toolCallsCount: 5,
        },
        linkedTraceIds: [],
        children: [],
      },
      'read_file',
      { Path: 'docs/rfc/pots-ui-electron-rfc.md', StartLine: 101, EndLine: 149 },
      'Showing lines 101-149: Phase 2A parallel boundaries verified with 0 overlapping write targets.',
    );

    const c208 = register(
      {
        childId: 'c-208',
        taskId: 8208,
        reporterTaskIds: [8209, 8215],
        conversationId: 208,
        ownerConversationId: 1,
        ownerTaskId: 8100,
        depth: 0,
        title: '编排 Phase 2A 双线研发进度与三关验收队列',
        kind: 'bot.child-runner',
        status: 'running',
        rawTaskStatus: 'running',
        isActive: true,
        abortRequested: false,
        background: true,
        model: 'agy/gemini-4-neon',
        thinking: 'xhigh',
        place,
        startedAt: BASE_NOW_MS - 142 * SEC,
        durationMs: 142 * SEC,
        brief:
          '持续追踪 developer-mba（wt-backend）与 ui-mba（wt-frontend）并行交付进展，汇总两份 reports/*.md 并在合并前完成边界与脱敏核验。',
        followUpMessagesCount: 1,
        waitingMessagesCount: 1,
        currentTool: {
          toolName: 'run_command',
          commandPreview: 'git worktree list && git status --short',
          runningSince: BASE_NOW_MS - 14 * SEC,
          lastOutputLine: 'awaiting ui.md & developer.md reports for Phase 2B merge',
          lastOutputAt: BASE_NOW_MS - 3 * SEC,
        },
        latestProgressSummary: '已派发 c-206（已完成）、c-209（运行中）与 c-211（等待中）协同核验',
        tokenUsage: {
          totalInputTokens: 184_500,
          cacheReadTokens: 158_200,
          cacheWriteTokens: 8_400,
          outputTokens: 6_120,
          totalTokens: 190_620,
          costUsd: 0.214,
          requestsCount: 8,
          toolCallsCount: 11,
        },
        linkedTraceIds: [],
        children: [c209, c206],
      },
      'run_command',
      { CommandLine: 'git worktree list && ls -la .agent/runs/20261212-run03-electron-oss/reports' },
      [
        'Command exited with code 0',
        'worktree: main (clean)',
        'worktree: wt-backend [feat/run03-backend]',
        'worktree: wt-frontend [feat/run03-frontend]',
        'child c-206: completed (boundary check PASS)',
        'child c-209: running (redaction gate PASS)',
        'child c-211: waiting (sqlite benchmark p95=28.2ms)',
      ].join('\n'),
    );

    const c195 = register(
      {
        childId: 'c-195',
        taskId: 8195,
        reporterTaskIds: [8196],
        conversationId: 195,
        ownerConversationId: 1,
        ownerTaskId: 8095,
        depth: 0,
        title: '远端边缘节点 los02 旧版 SQLite WAL 并发压力回放',
        kind: 'bot.child-runner',
        status: 'failed',
        rawTaskStatus: 'terminal',
        isActive: false,
        abortRequested: false,
        background: false,
        model: 'agy/gemini-4-hydrogen',
        thinking: 'high',
        place,
        startedAt: BASE_NOW_MS - 52 * MIN,
        endedAt: BASE_NOW_MS - 49 * MIN - 40 * SEC,
        durationMs: 2 * MIN + 20 * SEC,
        brief:
          '模拟远端 SSH 节点 los02.edge.example 上高并发写入 WAL 时，验证只读快照在短超时（100ms）参数下的退避策略与降级提示。',
        followUpMessagesCount: 0,
        waitingMessagesCount: 0,
        errorText: [
          'ERR_SQLITE_BUSY: database is locked after 100ms synthetic timeout on los02.edge.example',
          '  at SqliteSnapshotReader.openReadOnly (src/main/collectors/sqliteReader.ts:64:11)',
          '  at SshCollector.fetchRemoteSnapshot (src/main/collectors/sshCollector.ts:218:19)',
          '建议修复：按 RFC 第 4.2 节统一将 readOnly timeout 提升至 3000ms 并保持短连接即用即关。',
        ].join('\n'),
        tokenUsage: {
          totalInputTokens: 74_800,
          cacheReadTokens: 61_400,
          cacheWriteTokens: 3_200,
          outputTokens: 2_310,
          totalTokens: 77_110,
          costUsd: 0.064,
          requestsCount: 4,
          toolCallsCount: 4,
        },
        linkedTraceIds: [],
        children: [],
      },
      'run_command',
      { CommandLine: 'node scripts/replay-wal-contention.mjs --host los02.edge.example --timeout-ms 100' },
      [
        'Command exited with code 1',
        'Connecting to los02.edge.example via /usr/bin/ssh (BatchMode=yes)...',
        'Opening remote snapshot ~/pots-edge/bots/community-tg/bot.sqlite (timeout=100ms)',
        'SqliteError: database is locked (SQLITE_BUSY)',
        'Reproduced contention under 100ms timeout; 3000ms timeout required by RFC 4.2.',
      ].join('\n'),
    );

    const c188 = register(
      {
        childId: 'c-188',
        taskId: 8188,
        reporterTaskIds: [8189],
        conversationId: 188,
        ownerConversationId: 1,
        ownerTaskId: 8088,
        depth: 0,
        title: '例程巡检：跨频道低噪音线程归档（已手动中止）',
        kind: 'bot.child-runner',
        status: 'stopped',
        rawTaskStatus: 'terminal',
        isActive: false,
        abortRequested: true,
        background: true,
        model: 'agy/gemini-4-hydrogen',
        thinking: 'low',
        place,
        routine: 'look',
        startedAt: BASE_NOW_MS - 94 * MIN,
        endedAt: BASE_NOW_MS - 92 * MIN - 30 * SEC,
        stoppedAt: BASE_NOW_MS - 92 * MIN - 30 * SEC,
        durationMs: 90 * SEC,
        brief: '由 look 定时例程触发，巡检近 3 小时频道未读线程并在发现阻塞时唤醒主会话。',
        followUpMessagesCount: 0,
        waitingMessagesCount: 0,
        resultPreview: '因主会话收到高优先级 Run 03 派发，父会话主动下发 abort_requested 停止本次后台巡检。',
        resultText:
          '子任务收到主会话停止信号（abort_requested=true），已安全释放只读句柄并退出，未产生副作用。',
        tokenUsage: {
          totalInputTokens: 31_200,
          cacheReadTokens: 27_400,
          cacheWriteTokens: 1_100,
          outputTokens: 680,
          totalTokens: 31_880,
          costUsd: 0.022,
          requestsCount: 2,
          toolCallsCount: 2,
        },
        linkedTraceIds: [],
        children: [],
      },
      'codemode',
      { query: 'check unread mentions in #develop-mba' },
      'Stopped gracefully on abort_requested=1 before emitting wake.',
    );

    return { tree: [c208, c195, c188], details };
  }

  if (bot.id === 'architect-mba') {
    const c115 = register(
      {
        childId: 'c-115',
        taskId: 7115,
        reporterTaskIds: [7116],
        conversationId: 115,
        ownerConversationId: 114,
        ownerTaskId: 7114,
        parentChildId: 'c-114',
        depth: 1,
        title: '复核 Chord Delta 7 类增量重放与原型污染防护',
        kind: 'bot.child-runner',
        status: 'completed',
        rawTaskStatus: 'terminal',
        isActive: false,
        abortRequested: false,
        background: false,
        model: 'agy/gemini-4-carbon',
        thinking: 'high',
        place,
        startedAt: BASE_NOW_MS - 18 * MIN,
        endedAt: BASE_NOW_MS - 15 * MIN,
        durationMs: 3 * MIN,
        brief:
          '核对 pi_documents / pi_document_revisions 的 7 类增量操作元组（r/s/d/a/t/p/m）与 __proto__/constructor 路径拦截边界。',
        followUpMessagesCount: 0,
        waitingMessagesCount: 0,
        resultPreview: '已确认 7 类操作元组与 pi-durable 实现逐字节对齐，且非法路径段在边界层全部拒绝。',
        resultText:
          '已完成 Chord Delta 重放算法复核：\n1. r/s/d/a/t/p/m 七类操作完整覆盖 bot.children 增量还原。\n2. 针对 __proto__、constructor、prototype 路径段已强制阻断。',
        tokenUsage: {
          totalInputTokens: 112_000,
          cacheReadTokens: 98_400,
          cacheWriteTokens: 4_800,
          outputTokens: 3_620,
          totalTokens: 115_620,
          costUsd: 0.148,
          requestsCount: 5,
          toolCallsCount: 4,
        },
        linkedTraceIds: [],
        children: [],
      },
      'read_file',
      { Path: 'docs/rfc/pots-ui-electron-rfc.md', StartLine: 572, EndLine: 636 },
      'Verified Chord Delta 7 opcodes and subagent tree reconstruction rules.',
    );

    const c114 = register(
      {
        childId: 'c-114',
        taskId: 7114,
        reporterTaskIds: [7115],
        conversationId: 114,
        ownerConversationId: 1,
        ownerTaskId: 7100,
        depth: 0,
        title: '核验展开式 Channel 拓扑重心排序与线段交叉数测算',
        kind: 'bot.child-runner',
        status: 'running',
        rawTaskStatus: 'running',
        isActive: true,
        abortRequested: false,
        background: true,
        model: 'agy/gemini-4-carbon',
        thinking: 'xhigh',
        place,
        startedAt: BASE_NOW_MS - 94 * SEC,
        durationMs: 94 * SEC,
        brief:
          '计算 3/4/5 主机扩展拓扑下的外部连线交叉数、HostHeader 避让间隙及 fitView 缩放比例，确保高密度场景零文字遮挡。',
        followUpMessagesCount: 0,
        waitingMessagesCount: 0,
        currentTool: {
          toolName: 'run_command',
          commandPreview: 'node scripts/check-barycenter-crossings.mjs',
          runningSince: BASE_NOW_MS - 18 * SEC,
          lastOutputLine: 'crossings reduced 60 -> 7 (-88.3%), fitView scale 85.0% @1440x900',
          lastOutputAt: BASE_NOW_MS - 4 * SEC,
        },
        latestProgressSummary: '交叉数 60 -> 7，3/4/5 主机碰撞计数均为 0',
        tokenUsage: {
          totalInputTokens: 164_000,
          cacheReadTokens: 141_000,
          cacheWriteTokens: 6_200,
          outputTokens: 5_240,
          totalTokens: 169_240,
          costUsd: 0.228,
          requestsCount: 7,
          toolCallsCount: 6,
        },
        linkedTraceIds: [],
        children: [c115],
      },
      'run_command',
      { CommandLine: 'node scripts/check-barycenter-crossings.mjs' },
      'Command exited with code 0\ncrossings=7 host_header_collisions=0 bot_card_collisions=0',
    );

    return { tree: [c114], details };
  }

  const activeChild: SubagentTaskNode | null =
    bot.id === 'ops-mba'
      ? register(
          {
            childId: 'c-131',
            taskId: 7131,
            reporterTaskIds: [7132],
            conversationId: 131,
            ownerConversationId: 1,
            ownerTaskId: 7130,
            depth: 0,
            title: '采样 ~/.pots/logs/gateway.log 最近 200 行分类器与心跳指标',
            kind: 'bot.child-runner',
            status: 'running',
            rawTaskStatus: 'running',
            isActive: true,
            abortRequested: false,
            background: true,
            model: 'agy/gemini-4-hydrogen',
            thinking: 'high',
            place,
            routine: 'gateway-health',
            startedAt: BASE_NOW_MS - 58 * SEC,
            durationMs: 58 * SEC,
            brief:
              '采集最近 200 行 gateway.log，提取 judge 耗时分位、control.sock 响应延迟与磁盘可用空间，异常时回报主会话。',
            followUpMessagesCount: 0,
            waitingMessagesCount: 0,
            currentTool: {
              toolName: 'run_command',
              commandPreview: 'tail -n 200 ~/.pots/logs/gateway.log | grep -E "judge|agent idle|hold"',
              runningSince: BASE_NOW_MS - 11 * SEC,
              lastOutputLine: '{"bot":"orchestrator-mba","message":"judge","related":0.2138,"respond":0.0523}',
              lastOutputAt: BASE_NOW_MS - 2 * SEC,
            },
            latestProgressSummary: '9/9 control.sock 响应 < 12ms，无异常 hold 告警',
            tokenUsage: {
              totalInputTokens: 64_200,
              cacheReadTokens: 54_800,
              cacheWriteTokens: 2_400,
              outputTokens: 1_890,
              totalTokens: 66_090,
              costUsd: isLocalModel ? 0 : 0.054,
              requestsCount: 3,
              toolCallsCount: 4,
            },
            linkedTraceIds: [],
            children: [],
          },
          'run_command',
          { CommandLine: 'tail -n 200 ~/.pots/logs/gateway.log | grep -E "judge|hold"' },
          'Command exited with code 0\n9/9 sockets healthy, judge p95=780ms, 0 holds.',
        )
      : bot.id === 'exec-assistant'
        ? register(
            {
              childId: 'c-152',
              taskId: 7152,
              reporterTaskIds: [7153],
              conversationId: 152,
              ownerConversationId: 1,
              ownerTaskId: 7150,
              depth: 0,
              title: '聚合产研周会协同群议题并起草 exec@ninehills.example 邮件回执',
              kind: 'bot.child-runner',
              status: 'running',
              rawTaskStatus: 'running',
              isActive: true,
              abortRequested: false,
              background: true,
              model: 'agy/claude-opus-5-5',
              thinking: 'high',
              place: 'feishu:#oc_rd_weekly_01',
              startedAt: BASE_NOW_MS - 76 * SEC,
              durationMs: 76 * SEC,
              brief:
                '汇总飞书产研周会协同群最近 20 条讨论与 mail-triage 转交的 2 封账单摘要，起草结构化会议纪要与邮件回执草稿。',
              followUpMessagesCount: 1,
              waitingMessagesCount: 2,
              currentTool: {
                toolName: 'codemode',
                commandPreview: 'await tools.read("docs/weekly/2026-w50.md")',
                runningSince: BASE_NOW_MS - 9 * SEC,
                lastOutputLine: 'extracted 6 action items from 21 feishu messages & 3 emails',
                lastOutputAt: BASE_NOW_MS - 3 * SEC,
              },
              latestProgressSummary: '已提取 6 项周会行动项并关联 2 封高优先级账单邮件',
              tokenUsage: {
                totalInputTokens: 118_400,
                cacheReadTokens: 102_100,
                cacheWriteTokens: 5_400,
                outputTokens: 4_310,
                totalTokens: 122_710,
                costUsd: 0.196,
                requestsCount: 4,
                toolCallsCount: 6,
              },
              linkedTraceIds: [],
              children: [],
            },
            'codemode',
            { script: 'await tools.read("docs/weekly/2026-w50.md")' },
            'Extracted 6 action items and drafted summary for exec@ninehills.example.',
          )
        : null;

  const lookHistory = register(
    {
      childId: 'c-88',
      taskId: 6088,
      reporterTaskIds: [6089],
      conversationId: 88,
      ownerConversationId: 1,
      ownerTaskId: 6080,
      depth: 0,
      title: `例程巡检：检查 ${bot.name} 未读提及与记忆索引健康度`,
      kind: 'bot.child-runner',
      status: 'completed',
      rawTaskStatus: 'terminal',
      isActive: false,
      abortRequested: false,
      background: true,
      model: bot.model,
      thinking: 'low',
      place,
      routine: 'look',
      startedAt: BASE_NOW_MS - 45 * MIN,
      endedAt: BASE_NOW_MS - 44 * MIN - 38 * SEC,
      durationMs: 22 * SEC,
      brief: `定时例程 look 触发：只读巡检 ${bot.name} 绑定的外部渠道未处理提及与 MEMORY.md 过期条目，无紧急项则静默退出。`,
      followUpMessagesCount: 0,
      waitingMessagesCount: 0,
      resultPreview: '巡检完成：0 条未处理高优提及，MEMORY.md 索引无过期冲突，无需唤醒主会话。',
      resultText: [
        `look 例程静默巡检报告（${bot.name} @ ${host.alias}）：`,
        `- 渠道未读检查：0 条高优先级未处理 @mention`,
        `- 记忆索引检查：MEMORY.md 行数正常，无已过期需清理条目`,
        `- 结论：静默结束，未向主会话发送 pots wake`,
      ].join('\n'),
      tokenUsage: {
        totalInputTokens: 28_600,
        cacheReadTokens: 24_900,
        cacheWriteTokens: 900,
        outputTokens: 540,
        totalTokens: 29_140,
        costUsd: isLocalModel ? 0 : 0.019,
        requestsCount: 2,
        toolCallsCount: 2,
      },
      linkedTraceIds: [],
      children: [],
    },
    'run_command',
    { CommandLine: 'pots context && ls -la memory/' },
    'Command exited with code 0\n0 urgent mentions, memory index valid.',
  );

  const secondaryHistory = register(
    {
      childId: 'c-73',
      taskId: 6073,
      reporterTaskIds: [6074],
      conversationId: 73,
      ownerConversationId: 1,
      ownerTaskId: 6070,
      depth: 0,
      title:
        bot.status === 'error'
          ? '故障自检：复核模型配额冷却窗口与最近报错栈'
          : `阶段归档：汇总 ${bot.name} 近 24h Prompt Cache 命中分布`,
      kind: 'bot.child-runner',
      status: bot.status === 'error' ? 'failed' : 'completed',
      rawTaskStatus: 'terminal',
      isActive: false,
      abortRequested: false,
      background: false,
      model: bot.model,
      thinking: 'medium',
      place,
      startedAt: BASE_NOW_MS - 3 * HOUR - 45 * MIN,
      endedAt: BASE_NOW_MS - 3 * HOUR - 44 * MIN - 12 * SEC,
      durationMs: 48 * SEC,
      brief:
        bot.status === 'error'
          ? '复测当前模型接口配额状态，若仍处于限流窗口则输出完整报错栈并等待下一周期重试。'
          : '统计最近 24 小时输入/缓存读取/输出分项与低命中请求原因，生成归档摘要。',
      followUpMessagesCount: 0,
      waitingMessagesCount: 0,
      resultPreview:
        bot.status === 'error'
          ? undefined
          : '近 24h 缓存命中率稳定 > 86%，低缓存请求集中于 Turn Page 后的首轮冷启动。',
      resultText:
        bot.status === 'error'
          ? undefined
          : '近 24h Prompt Cache 统计完成：平均命中率 > 86%，无异常缓存雪崩。',
      errorText:
        bot.status === 'error'
          ? 'HTTP 429 Resource has been exhausted (model hold active; retry scheduled after cooldown)'
          : undefined,
      tokenUsage: {
        totalInputTokens: 42_100,
        cacheReadTokens: 35_400,
        cacheWriteTokens: 1_800,
        outputTokens: 1_120,
        totalTokens: 43_220,
        costUsd: isLocalModel ? 0 : 0.036,
        requestsCount: 2,
        toolCallsCount: 3,
      },
      linkedTraceIds: [],
      children: [],
    },
    'run_command',
    { CommandLine: 'pots context --json' },
    bot.status === 'error'
      ? 'Command exited with code 1\nERR 429 Resource has been exhausted'
      : 'Command exited with code 0\ncache_hit_ratio=0.892 low_cache_requests=2',
  );

  const tree: SubagentTaskNode[] = activeChild
    ? [activeChild, lookHistory, secondaryHistory]
    : [lookHistory, secondaryHistory];

  return { tree, details };
}

export function buildBotDeepDataset(bot: Bot, host: Host): BotDeepDataset {
  const main = buildMainPages(bot, host);
  const subagents = buildSubagentsForBot(bot, host);
  return {
    pages: main.pages,
    entriesByPage: main.entriesByPage,
    submissionsByPage: main.submissionsByPage,
    currentNotesMd: main.currentNotesMd,
    subagentTree: subagents.tree,
    subagentDetails: subagents.details,
    allSubmissions: main.allSubmissions,
  };
}

export function countSubagentNodes(tree: readonly SubagentTaskNode[]): number {
  let count = 0;
  for (const node of tree) {
    count += 1 + countSubagentNodes(node.children);
  }
  return count;
}

export function flattenSubagentNodes(tree: readonly SubagentTaskNode[]): readonly SubagentTaskNode[] {
  const result: SubagentTaskNode[] = [];
  const walk = (nodes: readonly SubagentTaskNode[]) => {
    for (const node of nodes) {
      result.push(node);
      walk(node.children);
    }
  };
  walk(tree);
  return result;
}

export function filterSubagentTree(
  tree: readonly SubagentTaskNode[],
  filter?: SubagentTreeFilter,
): readonly SubagentTaskNode[] {
  const scope = filter?.scope ?? 'all';
  const keyword = filter?.searchQuery?.trim().toLowerCase() ?? '';

  const matchesSelf = (node: SubagentTaskNode): boolean => {
    const scopeOk =
      scope === 'all' || (scope === 'active' ? node.isActive : !node.isActive);
    if (!scopeOk) return false;
    if (!keyword) return true;
    const haystack = [
      node.childId,
      node.title,
      node.brief,
      node.model,
      node.status,
      node.place ?? '',
      node.routine ?? '',
      node.resultPreview ?? '',
      node.errorText ?? '',
    ]
      .join(' ')
      .toLowerCase();
    return haystack.includes(keyword);
  };

  const walk = (nodes: readonly SubagentTaskNode[]): SubagentTaskNode[] => {
    const kept: SubagentTaskNode[] = [];
    for (const node of nodes) {
      const keptChildren = walk(node.children);
      if (matchesSelf(node) || keptChildren.length > 0) {
        kept.push({ ...node, children: keptChildren });
      }
    }
    return kept;
  };

  return walk(tree);
}

export function matchesConversationEntry(
  entry: ConversationEntryDetail,
  filterKind: ConversationEntryFilterKind,
  searchQuery: string,
): boolean {
  if (filterKind !== 'all' && !entry.filterCategories.includes(filterKind)) {
    return false;
  }
  const keyword = searchQuery.trim().toLowerCase();
  if (!keyword) return true;

  const toolHaystack = entry.toolCalls
    .map((c) => `${c.toolName} ${c.callId} ${c.argsJson} ${c.resultText}`)
    .join(' ');
  const haystack = [
    String(entry.id),
    entry.kind,
    entry.summary,
    entry.fullText,
    entry.thinkingText ?? '',
    entry.thinkingSummary ?? '',
    entry.wakeMeta?.reason ?? '',
    entry.wakeMeta?.place ?? '',
    entry.errorText ?? '',
    toolHaystack,
  ]
    .join(' ')
    .toLowerCase();
  return haystack.includes(keyword);
}

export function queryConversationPageDetail(
  bot: Bot,
  dataset: BotDeepDataset,
  query?: ConversationPageQuery,
): ConversationPageDetail {
  const sortedPages = [...dataset.pages].sort((a, b) => b.pageIndex - a.pageIndex);
  const defaultPage = sortedPages.find((p) => p.isCurrent) ?? sortedPages[0];
  const targetPageIndex = query?.pageIndex ?? defaultPage?.pageIndex ?? 1;
  const activePage =
    sortedPages.find((p) => p.pageIndex === targetPageIndex) ?? defaultPage;
  const rawEntries = activePage ? (dataset.entriesByPage.get(activePage.pageIndex) ?? []) : [];
  const filterKind = query?.filterKind ?? 'all';
  const searchQuery = query?.searchQuery ?? '';

  const filtered = rawEntries.filter((entry) =>
    matchesConversationEntry(entry, filterKind, searchQuery),
  );
  const offset = query?.cursor ?? 0;
  const limit = query?.limit ?? filtered.length;
  const paged = filtered.slice(offset, offset + Math.max(1, limit));
  const nextCursor = offset + paged.length < filtered.length ? offset + paged.length : undefined;

  return {
    botId: bot.id,
    conversationId: 1,
    pages: sortedPages,
    activePage,
    contextWindow: {
      usedTokens: bot.context.usedTokens,
      windowTokens: bot.context.windowTokens,
      compactAtTokens: bot.context.compactAtTokens,
      turnPageRecommendedTokens: 400_000,
    },
    currentNotesMd: dataset.currentNotesMd,
    submissions: activePage ? (dataset.submissionsByPage.get(activePage.pageIndex) ?? []) : [],
    entries: paged,
    totalMatchedEntries: filtered.length,
    nextCursor,
  };
}

export function querySubagentSessionDetail(
  botId: string,
  childId: string,
  dataset: BotDeepDataset,
): SubagentSessionDetail {
  const record = dataset.subagentDetails.get(childId);
  if (!record) {
    throw new Error(`[ERR_NOT_FOUND] Subagent not found: ${botId}/${childId}`);
  }

  const ancestry: SubagentBreadcrumbItem[] = [];
  let cursor: SubagentTaskNode | undefined = record.node;
  const visited = new Set<string>();
  while (cursor && !visited.has(cursor.childId)) {
    visited.add(cursor.childId);
    ancestry.unshift({
      label: `${cursor.childId} "${cursor.title}"`,
      childId: cursor.childId,
      conversationId: cursor.conversationId,
    });
    cursor = cursor.parentChildId
      ? dataset.subagentDetails.get(cursor.parentChildId)?.node
      : undefined;
  }
  ancestry.unshift({
    label: '主会话 #1',
    conversationId: 1,
  });

  return {
    botId,
    node: record.node,
    ancestryBreadcrumbs: ancestry,
    entries: record.entries,
    submissions: record.submissions,
    tasks: record.tasks,
    traces: record.traces,
  };
}

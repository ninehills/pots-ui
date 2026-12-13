import type { PotsIpcErrorCode } from '../ipcChannels.js';

export type CostSource = 'native' | 'models_dev' | 'fallback' | 'local_free' | 'unknown';

export type ModelBillingKind = 'subscription' | 'api-key' | 'local';

export type EdgeRecencyTier = 'active' | 'recent' | 'dormant' | 'idle';

export type TopologyEdgeInteractionMode =
  | 'external-message'
  | 'shared-channel-mention'
  | 'pots-wake'
  | 'pots-chat-relay';

export type HostConnectionMode = 'local' | 'ssh';
export type HostReachability = 'online' | 'degraded' | 'offline';
export type HostCollectionStatus = 'ok' | 'degraded' | 'error';
export type ServiceManagerKind = 'launchd' | 'systemd' | 'systemd --user' | 'Task Scheduler';

export interface HostCollectionError {
  readonly code: PotsIpcErrorCode;
  readonly summary: string;
  readonly detail?: string;
  readonly at: number;
}

export type WindowActivityState = 'active' | 'unfocused' | 'hidden';

export interface WindowActivitySnapshot {
  readonly state: WindowActivityState;
  readonly isVisible: boolean;
  readonly isMinimized: boolean;
  readonly isFocused: boolean;
  readonly updatedAt: number;
}

export type BotRuntimeStatus = 'working' | 'waiting' | 'idle' | 'error' | 'offline' | 'restarting';

export type ThinkingLevel = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export type ChannelPlatform =
  | 'slack'
  | 'discord'
  | 'telegram'
  | 'feishu'
  | 'wechat'
  | 'email'
  | 'teams'
  | 'whatsapp'
  | 'terminal';

export type WakeDecision =
  | 'self'
  | 'log'
  | 'unlisted'
  | 'mention'
  | 'dm'
  | 'relevant'
  | 'judge_no'
  | 'heard'
  | 'interaction'
  | 'steer'
  | null;

export interface Host {
  readonly id: string;
  readonly alias: string;
  readonly hostname: string;
  readonly osDescription: string;
  readonly connectionMode: HostConnectionMode;
  readonly sshConfig?: {
    readonly host: string;
    readonly port: number;
    readonly user: string;
    readonly authMethod: 'ssh-agent' | 'identity-file';
    readonly identityFile?: string;
    readonly fromSshConfig: boolean;
    readonly latencyMs?: number;
  };
  readonly potsHome: string;
  readonly reachability: HostReachability;
  readonly collectionStatus?: HostCollectionStatus;
  readonly collectionError?: HostCollectionError;
  readonly gateway: {
    readonly running: boolean;
    readonly pid?: number;
    readonly version: string;
    readonly serviceInstalled: boolean;
    readonly serviceKind: ServiceManagerKind;
    readonly pageServerPort?: number;
    readonly lastScanAt: number;
    readonly lastAliveAt?: number;
  };
}

export interface BotChannelBinding {
  readonly id: string;
  readonly type: ChannelPlatform;
  readonly selfAddress?: string;
  readonly connected: boolean;
  readonly secretsMasked?: string;
  readonly endpointIds?: readonly string[];
  readonly wakeFrom?: readonly string[];
  readonly statusNote?: string;
}

export interface Bot {
  readonly id: string;
  readonly folderId?: string;
  readonly hostId: string;
  readonly name: string;
  readonly status: BotRuntimeStatus;
  readonly statusReason?: string;
  readonly model: string;
  readonly thinking: ThinkingLevel;
  readonly judge: 'off' | 'main' | string;
  readonly context: {
    readonly usedTokens: number;
    readonly windowTokens: number;
    readonly compactAtTokens: number;
    readonly pageIndex: number;
    readonly lastTurnPageAt?: number;
  };
  readonly activeChildrenCount: number;
  readonly totalSubagentsCount?: number;
  readonly pendingTimersCount: number;
  readonly tokenSummary24h: {
    readonly totalInputTokens: number;
    readonly cacheReadTokens: number;
    readonly cacheWriteTokens: number;
    readonly outputTokens: number;
    readonly costUsd: number;
    readonly costSource?: CostSource;
    readonly requestsCount: number;
  };
  readonly channels: readonly BotChannelBinding[];
  readonly hasDefinitionError: boolean;
}

export type ChannelEndpointKind = 'channel' | 'group' | 'dm' | 'mailbox';

export interface Channel {
  readonly id: string;
  readonly platform: ChannelPlatform;
  readonly displayName: string;
  readonly workspaceOrServerName: string;
  readonly endpointKind: ChannelEndpointKind;
  readonly placeAddress: string;
  readonly connectedBotIds: readonly string[];
  readonly healthy: boolean;
  readonly messagesPerHour: number;
  readonly wakesPerHour: number;
  readonly statusDetail?: string;
}

export interface ChannelPlatformGroup {
  readonly id: string;
  readonly platform: ChannelPlatform;
  readonly label: string;
  readonly subtitle: string;
  readonly endpointIds: readonly string[];
  readonly connectedBotCount: number;
  readonly totalMessagesPerHour: number;
  readonly healthy: boolean;
}

export type TopologyEdgeKind = 'channel-to-bot' | 'bot-to-bot';

export interface TopologyEdge {
  readonly id: string;
  readonly kind: TopologyEdgeKind;
  readonly sourceId: string;
  readonly targetId: string;
  readonly channelPlatform?: ChannelPlatform;
  readonly placeName?: string;
  readonly interactionMode: TopologyEdgeInteractionMode;
  readonly lastMessageAt: number | null;
  readonly recencyTier: EdgeRecencyTier;
  readonly messageCount24h: number;
  readonly totalMessageCount: number;
  readonly messages24h: number;
  readonly wakes24h: number;
  readonly lastActiveAt: number;
  readonly activeNow: boolean;
  readonly hasError?: boolean;
}

export interface ActiveChildTask {
  readonly id: string;
  readonly conversationId: string;
  readonly parentChildId?: string;
  readonly title: string;
  readonly model: string;
  readonly thinking: ThinkingLevel;
  readonly status: 'running' | 'waiting' | 'sleeping' | 'ended' | 'failed' | 'stopped';
  readonly startedAt: number;
  readonly place?: string;
  readonly routine?: string;
  readonly currentTool?: {
    readonly toolName: string;
    readonly commandPreview: string;
    readonly runningSince: number;
    readonly lastOutputLine?: string;
    readonly lastOutputAt?: number;
  };
  readonly waitingMessagesCount: number;
  readonly failureReason?: string;
}

export interface BotTimerRecord {
  readonly id: number;
  readonly dueAt: number;
  readonly note: string;
  readonly state: 'pending' | 'fired' | 'cancelled' | 'replaced';
  readonly setBy: 'agent' | 'routine';
  readonly source?: string;
  readonly requestId?: string;
  readonly childId?: string;
  readonly createdAt: number;
  readonly firedAt?: number;
}

export interface BotRoutineRunRecord {
  readonly id: number;
  readonly routine: string;
  readonly startedAt: number;
  readonly endedAt?: number;
  readonly result: 'running' | 'exit' | 'timeout' | 'error' | 'stopped' | 'woke' | 'child';
  readonly exitCode?: number;
  readonly outputTail: string;
}

export interface BotRoutineRecord {
  readonly name: string;
  readonly scheduleExpr: string;
  readonly mode: 'note' | 'run' | 'child';
  readonly targetSummary: string;
  readonly timeoutMs: number;
  readonly nextAt: number;
  readonly failing: boolean;
  readonly recentRuns: readonly BotRoutineRunRecord[];
}

export interface BotWakeRecord {
  readonly id: string;
  readonly at: number;
  readonly reason: 'mention' | 'dm' | 'relevant' | 'heard' | 'interaction' | 'steer' | 'timer' | 'routine' | 'child' | 'model';
  readonly place?: string;
  readonly submissionId?: string;
  readonly pendingDelivery: boolean;
  readonly summaryText: string;
  readonly traceId?: string;
}

export interface LiveSession {
  readonly botId: string;
  readonly workingTyping?: {
    readonly submissionId: string;
    readonly place: string;
    readonly since: number;
  };
  readonly modelHold?: {
    readonly model: string;
    readonly cause: 'quota' | 'rate_limit' | 'login' | 'provider_down';
    readonly since: number;
    readonly until?: number;
    readonly nextCheckAt?: number;
    readonly lastError: string;
  };
  readonly promptCachePageStats: {
    readonly requests: number;
    readonly totalInputTokens: number;
    readonly cacheReadTokens: number;
    readonly costUsd: number;
    readonly costSource?: CostSource;
    readonly missedHalfCacheCount: number;
    readonly missedHalfCacheCostUsd: number;
  };
  readonly activeChildren: readonly ActiveChildTask[];
  readonly pendingTimers: readonly BotTimerRecord[];
  readonly routines: readonly BotRoutineRecord[];
  readonly recentWakes: readonly BotWakeRecord[];
}

export interface ConversationEntryItem {
  readonly id: number;
  readonly kind:
    | 'bot.wake'
    | 'pi.assistant'
    | 'pi.tool_result'
    | 'pi.tool-result'
    | 'pi.system'
    | 'pi.reset'
    | 'pi.compaction';
  readonly timestamp: number;
  readonly submissionId?: number;
  readonly submissionStatus?: 'queued' | 'placed' | 'done' | 'unanswered';
  readonly summary: string;
  readonly thinkingSummary?: string;
  readonly toolCalls?: readonly {
    readonly callId: string;
    readonly toolName: string;
    readonly argsPreview: string;
    readonly resultPreview: string;
    readonly durationMs: number;
    readonly isError?: boolean;
  }[];
  readonly usage?: {
    readonly uncachedInput: number;
    readonly cacheRead: number;
    readonly cacheWrite: number;
    readonly output: number;
    readonly costUsd: number;
  };
}

export interface ConversationPageSegment {
  readonly pageIndex: number;
  readonly startedAt: number;
  readonly endedAt?: number;
  readonly isCurrent: boolean;
  readonly handoffNote?: string;
  readonly notesChars?: number;
  readonly entries: readonly ConversationEntryItem[];
}

export interface ConversationHistory {
  readonly botId: string;
  readonly rootConversationId: number;
  readonly pages: readonly ConversationPageSegment[];
}

export interface SpanNode {
  readonly spanId: string;
  readonly traceId: string;
  readonly parentId: string | null;
  readonly name: string;
  readonly category:
    | 'gateway-wake'
    | 'gateway-judge'
    | 'agent-submit'
    | 'agent-phase'
    | 'ai-request'
    | 'tool-exec'
    | 'child-run'
    | 'channel-send';
  readonly startAt: number;
  readonly endAt: number;
  readonly status: 'ok' | 'error' | 'interrupted';
  readonly error?: string;
  readonly attributes: Readonly<Record<string, string | number | boolean>>;
  readonly linkedTraceIds?: readonly string[];
}

export interface SpanTrace {
  readonly traceId: string;
  readonly botId: string;
  readonly wakeReason: string;
  readonly place?: string;
  readonly startAt: number;
  readonly endAt: number;
  readonly totalTokens: number;
  readonly cacheHitRatio: number;
  readonly totalCostUsd: number;
  readonly costSource?: CostSource;
  readonly hasError: boolean;
  readonly spans: readonly SpanNode[];
}

export interface TraceReasonCount {
  readonly reason: string;
  readonly count: number;
}

export interface TraceSummary {
  readonly totalTraces: number;
  readonly errorTraces: number;
  readonly availableReasons: readonly TraceReasonCount[];
}

export interface TracePageQuery {
  readonly page?: number;
  readonly pageSize?: number;
  readonly reason?: string;
  readonly status?: 'all' | 'error';
  readonly searchQuery?: string;
  readonly focusTraceId?: string;
}

export interface TracePageResult {
  readonly botId: string;
  readonly items: readonly SpanTrace[];
  readonly total: number;
  readonly errorTotal: number;
  readonly page: number;
  readonly pageSize: number;
  readonly totalPages: number;
  readonly availableReasons: readonly TraceReasonCount[];
  readonly focusedTrace?: SpanTrace;
}

export interface TokenUsageBucket {
  readonly bucketLabel: string;
  readonly timestamp: number;
  readonly botId?: string;
  readonly model: string;
  readonly requests: number;
  readonly uncachedInputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly outputTokens: number;
  readonly costUsd: number;
  readonly lowCacheRequests: number;
  readonly lowCacheCostUsd: number;
}

export interface ModelTokenDistribution {
  readonly model: string;
  readonly billingKind: ModelBillingKind;
  readonly requests: number;
  readonly uncachedInputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly outputTokens: number;
  readonly equivalentCostUsd: number;
  readonly costSource?: CostSource;
}

export interface TokenUsageMetric {
  readonly hourly24h: readonly TokenUsageBucket[];
  readonly daily7d: readonly TokenUsageBucket[];
  readonly daily30d: readonly TokenUsageBucket[];
  readonly byModel: readonly ModelTokenDistribution[];
  readonly byBot?: Readonly<Record<string, TokenUsageMetric>>;
}

export interface MemoryIndexItem {
  readonly title: string;
  readonly fileName: string;
  readonly summary: string;
  readonly scope: 'bot' | 'shared';
  readonly expires?: string;
}

export interface BotConfigBundle {
  readonly botId: string;
  readonly folderPath: string;
  readonly definitionError?: string;
  readonly rawBotJson: string;
  readonly parsedBotJson: {
    readonly name: string;
    readonly model: string;
    readonly thinking: ThinkingLevel;
    readonly judge: string;
    readonly channels: readonly BotChannelBinding[];
    readonly screen?: Readonly<Record<string, string>>;
    readonly vnc?: { readonly port: number; readonly passwordFileMasked?: string };
    readonly outage?: Readonly<Record<string, string>>;
    readonly settings: {
      readonly debounceMs: number;
      readonly debounceMaxMs: number;
      readonly judgeThreshold: number;
      readonly judgeContextMessages: number;
      readonly maxChildren: number;
      readonly autoMemory: boolean;
      readonly memoryExtraction: boolean;
      readonly memoryTidy: boolean;
      readonly compaction: {
        readonly reserveTokens?: number;
        readonly keepRecentTokens?: number;
        readonly backgroundTokens?: number;
      };
    };
  };
  readonly agentsMd: string;
  readonly responsibilitiesMd: string;
  readonly notesMd: string;
  readonly memoryIndex: readonly MemoryIndexItem[];
  readonly rawMemoryMd: string;
}

export interface InterBotMessage {
  readonly id: string;
  readonly workflowId: string;
  readonly workflowTitle: string;
  readonly timestamp: number;
  readonly fromBotId: string;
  readonly toBotId: string;
  readonly viaChannel: ChannelPlatform | 'pots-cli';
  readonly placeAddress: string;
  readonly placeDisplayName: string;
  readonly dispatchTag?: 'DISPATCH' | 'DONE' | 'PASS' | 'FAIL' | 'BLOCKED' | 'WAKE';
  readonly wakeDecision: WakeDecision;
  readonly contentPreview: string;
  readonly traceId?: string;
  readonly traceOwnerBotId?: string;
}

export interface ChannelPlaceItem {
  readonly address: string;
  readonly channelId: string;
  readonly platform: ChannelPlatform;
  readonly name: string;
  readonly kind: 'channel' | 'group' | 'dm';
  readonly description?: string;
  readonly inWakeFromList: boolean;
  readonly updatedAt: number;
  readonly threads: readonly {
    readonly address: string;
    readonly name: string;
    readonly updatedAt: number;
  }[];
}

export interface ChannelMessage {
  readonly id: string;
  readonly messageAddress?: string;
  readonly botId: string;
  readonly channelId: string;
  readonly platform: ChannelPlatform;
  readonly placeAddress: string;
  readonly threadAddress?: string;
  readonly eventKind:
    | 'message'
    | 'edit'
    | 'delete'
    | 'update'
    | 'reaction_added'
    | 'interaction'
    | 'form'
    | 'system'
    | 'outbox_notice';
  readonly timestamp: number;
  readonly senderName: string;
  readonly senderAddress: string;
  readonly senderIsBot: boolean;
  readonly fromMe: boolean;
  readonly mentionsMe: boolean;
  readonly wakeDecision: WakeDecision;
  readonly text: string;
  readonly sendState?: 'sending' | 'sent';
  readonly rawJsonPreview: string;
}

export interface SshCandidateHost {
  readonly alias: string;
  readonly host: string;
  readonly port: number;
  readonly user: string;
  readonly authMethod: 'ssh-agent' | 'identity-file';
  readonly identityFile?: string;
  readonly potsHome: string;
  readonly osDescription: string;
  readonly latencyMs: number;
  readonly gatewayPid: number;
  readonly gatewayVersion: string;
  readonly discoveredBotNames: readonly string[];
}

export interface SshConnectionInput {
  readonly alias: string;
  readonly host: string;
  readonly port: number;
  readonly user: string;
  readonly authMethod: 'ssh-agent' | 'identity-file';
  readonly identityFile?: string;
  readonly potsHome: string;
  readonly fromSshConfig: boolean;
}

export interface SshTestStep {
  readonly step: number;
  readonly label: string;
  readonly detail: string;
  readonly status: 'ok' | 'error';
}

export interface SshTestResult {
  readonly ok: boolean;
  readonly latencyMs: number;
  readonly gatewayPid: number;
  readonly gatewayVersion: string;
  readonly osDescription: string;
  readonly discoveredBotNames: readonly string[];
  readonly steps: readonly SshTestStep[];
}

export interface LocalHomeProbeSummary {
  readonly hostId: string;
  readonly potsHome: string;
  readonly displayPath: string;
  readonly exists: boolean;
  readonly gatewayRunning: boolean;
  readonly botCount: number;
}

export type PotsRuntimeKind = 'electron' | 'server';

export type StartupBootstrapStage =
  | 'probing-session'
  | 'loading-config'
  | 'collecting-cluster'
  | 'finalizing';

export type StartupGateState =
  | {
      readonly kind: 'authenticating';
      readonly authError?: string;
      readonly submitting: boolean;
    }
  | {
      readonly kind: 'bootstrapping';
      readonly attempt: number;
      readonly startedAt: number;
      readonly stage: StartupBootstrapStage;
      readonly completedSteps: number;
      readonly totalSteps: number;
    }
  | {
      readonly kind: 'ready';
      readonly readyAt: number;
    }
  | {
      readonly kind: 'error';
      readonly attempt: number;
      readonly code?: PotsIpcErrorCode;
      readonly summary: string;
      readonly detail?: string;
      readonly timedOut: boolean;
    };

export interface ServerAuthSessionStatus {
  readonly authRequired: boolean;
  readonly authenticated: boolean;
  readonly readOnly: boolean;
}

export interface AppRuntimeConfig {
  readonly localPotsHomes: readonly string[];
  readonly effectiveLocalHomes: readonly LocalHomeProbeSummary[];
  readonly pollIntervalMs: number;
  readonly isTestMode: boolean;
  readonly protectedRealHome: boolean;
  readonly readOnly?: boolean;
  readonly runtimeKind?: PotsRuntimeKind;
  readonly authRequired?: boolean;
}

export interface AppRuntimeConfigPatch {
  readonly localPotsHomes?: readonly string[];
  readonly pollIntervalMs?: number;
}

export type SubmissionRawStatus = 'queued' | 'placed' | 'done' | 'unanswered';
export type SubmissionUiStatus = 'queued' | 'running' | 'completed' | 'failed' | 'aborted';

export interface SubmissionQueueItem {
  readonly id: number;
  readonly conversationId: number;
  readonly requestId?: string;
  readonly submissionType: 'input' | 'write' | 'continue';
  readonly rawStatus: SubmissionRawStatus;
  readonly uiStatus: SubmissionUiStatus;
  readonly entryId?: number;
  readonly answerEntryId?: number;
  readonly failureReason?: string;
  readonly failureDetail?: string;
  readonly traceparent?: string;
  readonly timestamp?: number;
}

export type ConversationEntryFilterKind =
  | 'all'
  | 'user'
  | 'thinking'
  | 'tool'
  | 'system'
  | 'error';

export type ToolCallExecutionSource = 'pi-tool' | 'agy-native';

export interface ConversationToolCallDetail {
  readonly callId: string;
  readonly toolName: string;
  readonly source: ToolCallExecutionSource;
  readonly argsJson: string;
  readonly argsPreview: string;
  readonly status: 'running' | 'completed' | 'failed' | 'aborted';
  readonly exitCode?: number;
  readonly isError: boolean;
  readonly durationMs: number;
  readonly resultText: string;
  readonly resultPreview: string;
}

export interface EntryTokenUsageDetail {
  readonly uncachedInput: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly totalInput: number;
  readonly output: number;
  readonly reasoningTokens?: number;
  readonly totalTokens: number;
  readonly costUsd: number;
  readonly costSource?: CostSource;
}

export interface ConversationEntryDetail {
  readonly id: number;
  readonly conversationId: number;
  readonly commitSeq: number;
  readonly kind:
    | 'bot.wake'
    | 'bot.brief'
    | 'bot.model-back'
    | 'pi.user'
    | 'pi.assistant'
    | 'pi.tool-result'
    | 'pi.tool_result'
    | 'pi.system'
    | 'pi.reset'
    | 'pi.compaction'
    | (string & {});
  readonly role: 'user' | 'assistant' | 'toolResult' | 'system';
  readonly filterCategories: readonly Exclude<ConversationEntryFilterKind, 'all'>[];
  readonly timestamp: number;
  readonly head?: number;
  readonly byTaskId?: number;
  readonly wakeMeta?: {
    readonly reason: string;
    readonly place?: string;
  };
  readonly submission?: SubmissionQueueItem;
  readonly model?: string;
  readonly thinkingLevel?: string;
  readonly stopReason?: string;
  readonly durationMs?: number;
  readonly summary: string;
  readonly fullText: string;
  readonly thinkingSummary?: string;
  readonly thinkingText?: string;
  readonly toolCalls: readonly ConversationToolCallDetail[];
  readonly usage?: EntryTokenUsageDetail;
  readonly isError: boolean;
  readonly errorText?: string;
}

export interface ConversationPageMeta {
  readonly pageIndex: number;
  readonly startEntryId: number;
  readonly endEntryId?: number;
  readonly startedAt: number;
  readonly endedAt?: number;
  readonly isCurrent: boolean;
  readonly handoffNote?: string;
  readonly handoffNotesMd?: string;
  readonly notesChars: number;
  readonly entryCount: number;
  readonly toolCallCount: number;
  readonly totalInputTokens: number;
  readonly cacheReadTokens: number;
  readonly outputTokens: number;
  readonly totalCostUsd: number;
  readonly costSource?: CostSource;
}

export interface ConversationPageQuery {
  readonly conversationId?: number;
  readonly pageIndex?: number;
  readonly filterKind?: ConversationEntryFilterKind;
  readonly searchQuery?: string;
  readonly limit?: number;
  readonly cursor?: number;
}

export interface ConversationPageDetail {
  readonly botId: string;
  readonly conversationId: number;
  readonly pages: readonly ConversationPageMeta[];
  readonly activePage: ConversationPageMeta;
  readonly contextWindow: {
    readonly usedTokens: number;
    readonly windowTokens: number;
    readonly compactAtTokens: number;
    readonly turnPageRecommendedTokens: number;
  };
  readonly currentNotesMd: string;
  readonly submissions: readonly SubmissionQueueItem[];
  readonly entries: readonly ConversationEntryDetail[];
  readonly totalMatchedEntries: number;
  readonly nextCursor?: number;
}

export type SubagentStatus =
  | 'running'
  | 'waiting'
  | 'sleeping'
  | 'completed'
  | 'failed'
  | 'aborted'
  | 'stopped';

export type DurableRawTaskStatus =
  | 'pending'
  | 'running'
  | 'waiting'
  | 'sleeping'
  | 'completing'
  | 'terminal';

export interface SubagentTokenUsageSummary {
  readonly totalInputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly outputTokens: number;
  readonly totalTokens: number;
  readonly costUsd: number;
  readonly costSource?: CostSource;
  readonly requestsCount: number;
  readonly toolCallsCount: number;
}

export interface SubagentTaskNode {
  readonly childId: string;
  readonly taskId?: number;
  readonly reporterTaskIds: readonly number[];
  readonly conversationId: number;
  readonly ownerConversationId: number;
  readonly ownerTaskId?: number;
  readonly parentChildId?: string;
  readonly depth: number;
  readonly title: string;
  readonly kind: string;
  readonly status: SubagentStatus;
  readonly rawTaskStatus: DurableRawTaskStatus;
  readonly isActive: boolean;
  readonly abortRequested: boolean;
  readonly background: boolean;
  readonly model: string;
  readonly thinking: ThinkingLevel;
  readonly place?: string;
  readonly routine?: string;
  readonly startedAt: number;
  readonly endedAt?: number;
  readonly stoppedAt?: number;
  readonly lastActivityAt: number;
  readonly durationMs: number;
  readonly brief: string;
  readonly followUpMessagesCount: number;
  readonly waitingMessagesCount: number;
  readonly currentTool?: ActiveChildTask['currentTool'];
  readonly latestProgressSummary?: string;
  readonly resultText?: string;
  readonly resultPreview?: string;
  readonly errorText?: string;
  readonly tokenUsage: SubagentTokenUsageSummary;
  readonly linkedTraceIds: readonly string[];
  readonly children: readonly SubagentTaskNode[];
}

export interface SubagentTreeFilter {
  readonly scope?: 'all' | 'active' | 'history';
  readonly searchQuery?: string;
}

export interface DurableTaskRecordItem {
  readonly id: number;
  readonly conversationId: number;
  readonly ownerTaskId?: number;
  readonly kind: string;
  readonly status: DurableRawTaskStatus;
  readonly abortRequested: boolean;
  readonly background: boolean;
  readonly startedAt?: number;
  readonly endedAt?: number;
  readonly outcomeStatus?: 'completed' | 'failed' | 'aborted' | 'orphaned' | 'faulted';
  readonly errorText?: string;
}

export interface SubagentBreadcrumbItem {
  readonly label: string;
  readonly childId?: string;
  readonly conversationId: number;
}

export interface SubagentSessionDetail {
  readonly botId: string;
  readonly node: SubagentTaskNode;
  readonly ancestryBreadcrumbs: readonly SubagentBreadcrumbItem[];
  readonly entries: readonly ConversationEntryDetail[];
  readonly submissions: readonly SubmissionQueueItem[];
  readonly tasks: readonly DurableTaskRecordItem[];
  readonly traces: readonly SpanTrace[];
}

export interface SubagentFocusIntent {
  readonly intentSeq: number;
  readonly childId: string;
  readonly sourceTab: 'live' | 'history';
}

export interface BotDetailBundle {
  readonly liveSession: LiveSession;
  readonly history: ConversationHistory;
  readonly traces: readonly SpanTrace[];
  readonly traceSummary: TraceSummary;
  readonly tokenUsage: TokenUsageMetric;
  readonly config: BotConfigBundle;
  readonly interBotMessages: readonly InterBotMessage[];
  readonly channelPlaces: readonly ChannelPlaceItem[];
  readonly channelMessages: readonly ChannelMessage[];
  readonly subagentTree: readonly SubagentTaskNode[];
  readonly submissions: readonly SubmissionQueueItem[];
}

export interface ChannelOverviewBundle {
  readonly channel: Channel;
  readonly siblingEndpoints: readonly Channel[];
  readonly bindings: readonly {
    readonly bot: Bot;
    readonly hostAlias: string;
    readonly binding: BotChannelBinding;
  }[];
  readonly places: readonly ChannelPlaceItem[];
  readonly recentMessages: readonly ChannelMessage[];
}

export interface GlobalClusterSnapshot {
  readonly hosts: readonly Host[];
  readonly bots: readonly Bot[];
  readonly channels: readonly Channel[];
  readonly edges: readonly TopologyEdge[];
}

export interface ClusterUpdatedEvent {
  readonly updatedAt: number;
  readonly reason: 'poll' | 'scan' | 'ops' | 'config';
}

export interface PotsHostAdapter {
  getRuntimeConfig(): Promise<AppRuntimeConfig>;
  updateRuntimeConfig(patch: AppRuntimeConfigPatch): Promise<AppRuntimeConfig>;
  getClusterSnapshot(): Promise<GlobalClusterSnapshot>;
  getBotDetail(botId: string): Promise<BotDetailBundle>;
  getConversationPageDetail(
    botId: string,
    query?: ConversationPageQuery,
  ): Promise<ConversationPageDetail>;
  getBotTracePage(
    botId: string,
    query?: TracePageQuery,
  ): Promise<TracePageResult>;
  getSubagentTree(
    botId: string,
    filter?: SubagentTreeFilter,
  ): Promise<readonly SubagentTaskNode[]>;
  getSubagentSessionDetail(botId: string, childId: string): Promise<SubagentSessionDetail>;
  getAllInterBotMessages(): Promise<readonly InterBotMessage[]>;
  getChannelOverview(channelId: string): Promise<ChannelOverviewBundle>;
  getGlobalTokensMetric(): Promise<TokenUsageMetric>;
  getSshCandidates(): Promise<readonly SshCandidateHost[]>;
  scanLocalPots(hostId?: string): Promise<{ readonly host: Host; readonly scannedBots: number }>;
  testSshConnection(input: SshConnectionInput): Promise<SshTestResult>;
  addSshHost(input: SshConnectionInput): Promise<{
    readonly host: Host;
    readonly addedBots: readonly Bot[];
    readonly addedEdges: readonly TopologyEdge[];
  }>;
  removeSshHost(hostId: string): Promise<void>;
  restartBot(botId: string): Promise<Bot>;
  restartHostGateway(hostId: string): Promise<{
    readonly host: Host;
    readonly updatedBots: readonly Bot[];
  }>;
  onClusterUpdated?(listener: (event: ClusterUpdatedEvent) => void): () => void;
  getWindowActivity?(): Promise<WindowActivitySnapshot>;
  onWindowActivityChanged?(listener: (snapshot: WindowActivitySnapshot) => void): () => void;
}

export type ThemeMode = 'light' | 'dark';
export type PrimaryViewMode = 'topology' | 'global-tokens';
export type DetailTabKey = 'live' | 'history' | 'tokens' | 'config' | 'messages';
export type TokenTimeRange = '24h' | '7d' | '30d';

export interface TopologyFilters {
  readonly hostId: string | 'all';
  readonly channelPlatform: ChannelPlatform | 'all';
  readonly status: BotRuntimeStatus | 'all';
  readonly showChannelEdges: boolean;
  readonly showInterBotEdges: boolean;
  readonly hideZeroTrafficEdges: boolean;
}

export interface TraceFocusIntent {
  readonly intentSeq: number;
  readonly traceId: string;
}

export interface TraceReturnContext {
  readonly sourceBotId: string;
  readonly sourceBotName: string;
  readonly sourceTab: 'live' | 'messages';
  readonly sourceSubTab?: 'interbot' | 'channel';
}

export interface MessageFilterIntent {
  readonly intentSeq: number;
  readonly subTab: 'interbot' | 'channel';
  readonly peerBotId?: string;
  readonly channelPlatform?: ChannelPlatform;
  readonly channelEndpointId?: string;
  readonly placeAddress?: string;
}

export interface ToastMessage {
  readonly id: string;
  readonly tone: 'success' | 'info' | 'error';
  readonly title: string;
  readonly description?: string;
}

declare global {
  interface Window {
    readonly potsApi?: PotsHostAdapter;
  }
}

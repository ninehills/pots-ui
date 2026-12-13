import {
  Activity,
  BarChart3,
  FileCode2,
  Loader2,
  Maximize2,
  MessageSquare,
  Minimize2,
  Radio,
  RotateCcw,
  X,
} from 'lucide-react';
import type {
  Bot,
  BotDetailBundle,
  DetailTabKey,
  Host,
  InterBotMessage,
  MessageFilterIntent,
  SubagentFocusIntent,
  TokenUsageMetric,
  TraceFocusIntent,
  TraceReturnContext,
  WindowActivityState,
} from '../../types/pots';
import { StatusPill } from '../common/StatusBadge';
import { HistoryAndTraceTab } from './HistoryAndTraceTab';
import { LiveSessionTab } from './LiveSessionTab';
import { MessagesAndEventsTab } from './MessagesAndEventsTab';
import { ReadonlyConfigTab } from './ReadonlyConfigTab';
import { TokensAnalyticsTab } from './TokensAnalyticsTab';

interface BotDetailWorkspaceProps {
  readonly bot: Bot;
  readonly host: Host;
  readonly detail: BotDetailBundle | null;
  readonly allHosts: readonly Host[];
  readonly allBots: readonly Bot[];
  readonly allInterBotMessages: readonly InterBotMessage[];
  readonly globalTokenUsage: TokenUsageMetric;
  readonly windowActivity: WindowActivityState;
  readonly readOnly: boolean;
  readonly activeTab: DetailTabKey;
  readonly fullWidth: boolean;
  readonly widthPx: number;
  readonly traceFocusIntent: TraceFocusIntent | null;
  readonly traceReturnContext: TraceReturnContext | null;
  readonly subagentFocusIntent: SubagentFocusIntent | null;
  readonly subagentCameFromLive: boolean;
  readonly messageFilterIntent: MessageFilterIntent | null;
  readonly onChangeTab: (tab: DetailTabKey) => void;
  readonly onToggleFullWidth: () => void;
  readonly onClose: () => void;
  readonly onRequestRestartBot: (botId: string) => void;
  readonly onJumpToTrace: (
    traceId: string,
    sourceContext?: {
      readonly sourceTab: 'live' | 'messages';
      readonly sourceSubTab?: 'interbot' | 'channel';
      readonly ownerBotId?: string;
    },
  ) => void;
  readonly onInspectSubagent: (childId: string) => void;
  readonly onReturnFromTrace: () => void;
  readonly onReturnFromSubagentToLive: () => void;
  readonly onConsumeTraceFocusIntent: (seq: number) => void;
  readonly onConsumeSubagentFocusIntent: (seq: number) => void;
  readonly onConsumeMessageFilterIntent: (seq: number) => void;
  readonly onSelectBot: (botId: string) => void;
}

const TABS: readonly {
  readonly key: DetailTabKey;
  readonly label: string;
  readonly icon: typeof Radio;
}[] = [
  { key: 'live', label: '实时 Session', icon: Radio },
  { key: 'history', label: '会话历史与追踪', icon: Activity },
  { key: 'tokens', label: 'Tokens 统计', icon: BarChart3 },
  { key: 'config', label: '只读配置', icon: FileCode2 },
  { key: 'messages', label: '消息与事件流', icon: MessageSquare },
];

export function BotDetailWorkspace({
  bot,
  host,
  detail,
  allHosts,
  allBots,
  allInterBotMessages,
  globalTokenUsage,
  windowActivity,
  readOnly,
  activeTab,
  fullWidth,
  widthPx,
  traceFocusIntent,
  traceReturnContext,
  subagentFocusIntent,
  subagentCameFromLive,
  messageFilterIntent,
  onChangeTab,
  onToggleFullWidth,
  onClose,
  onRequestRestartBot,
  onJumpToTrace,
  onInspectSubagent,
  onReturnFromTrace,
  onReturnFromSubagentToLive,
  onConsumeTraceFocusIntent,
  onConsumeSubagentFocusIntent,
  onConsumeMessageFilterIntent,
  onSelectBot,
}: BotDetailWorkspaceProps) {
  const isRestarting = bot.status === 'restarting';
  const isDetailReady = Boolean(detail && detail.liveSession.botId === bot.id);
  const compactTabs = !fullWidth && widthPx <= 580;

  return (
    <section
      className="h-full flex flex-col shrink-0 min-w-0"
      style={{
        width: fullWidth ? '100%' : widthPx,
        flex: fullWidth ? '1 1 0%' : '0 0 auto',
        backgroundColor: 'var(--bg-app)',
        borderLeft: '1px solid var(--border-default)',
      }}
      aria-label={`${bot.name} 详情工作区`}
    >
      <header
        className="px-4 py-2.5 flex flex-col gap-1.5 shrink-0"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderBottom: '1px solid var(--border-subtle)',
        }}
      >
        <div className="flex items-center justify-between gap-2 min-w-0">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <span
              className="font-mono-tech text-[11px] font-semibold px-1.5 py-0.5 rounded shrink-0"
              style={{
                backgroundColor: 'var(--bg-surface-subtle)',
                border: '1px solid var(--border-default)',
                color: 'var(--text-secondary)',
              }}
            >
              {host.alias}
            </span>
            <h2
              className="m-0 font-mono-tech text-sm font-semibold ellipsis-line"
              style={{ color: 'var(--text-primary)' }}
              title={bot.name}
            >
              {bot.name}
            </h2>
            <StatusPill status={bot.status} />
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              disabled={isRestarting || readOnly}
              onClick={() => {
                if (readOnly) return;
                onRequestRestartBot(bot.id);
              }}
              data-testid="detail-restart-bot-button"
              className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              style={{
                backgroundColor: 'var(--bg-surface-subtle)',
                border: '1px solid var(--border-default)',
                color: 'var(--text-primary)',
              }}
              title={
                readOnly
                  ? '当前实例处于只读锁定模式（POTS_UI_READ_ONLY=1）'
                  : `重启 Bot: ${bot.name}`
              }
            >
              {isRestarting ? <Loader2 size={13} className="animate-spin" /> : <RotateCcw size={13} />}
              {isRestarting ? '重启中...' : '重启 Bot'}
            </button>

            <button
              type="button"
              onClick={onToggleFullWidth}
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium cursor-pointer"
              style={{
                backgroundColor: 'var(--bg-surface-subtle)',
                border: '1px solid var(--border-default)',
                color: 'var(--text-secondary)',
              }}
              title={fullWidth ? '恢复分栏模式' : '展开全宽沉浸模式'}
              aria-label={fullWidth ? '恢复分栏模式' : '展开全宽沉浸模式'}
            >
              {fullWidth ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
              <span className="hidden xl:inline">{fullWidth ? '分栏' : '全宽'}</span>
            </button>

            <button
              type="button"
              onClick={onClose}
              className="rounded-md p-1 cursor-pointer hover:opacity-80"
              style={{ color: 'var(--text-secondary)' }}
              title="关闭详情面板"
              aria-label="关闭详情面板"
            >
              <X size={16} />
            </button>
          </div>
        </div>

        <div className="flex items-center gap-2 font-mono-tech text-[11px] min-w-0" style={{ color: 'var(--text-secondary)' }}>
          <span className="ellipsis-line min-w-0" title={bot.model}>
            {bot.model}
          </span>
          <span className="shrink-0" style={{ color: 'var(--border-default)' }}>|</span>
          <span className="shrink-0">thinking: {bot.thinking}</span>
          <span className="shrink-0" style={{ color: 'var(--border-default)' }}>|</span>
          <span className="shrink-0 ellipsis-line max-w-[180px]" title={bot.judge}>
            judge: {bot.judge}
          </span>
        </div>
      </header>

      <nav
        className={`${compactTabs ? 'px-2.5 gap-0.5' : 'px-3 gap-1'} flex items-center shrink-0 overflow-x-auto no-scrollbar`}
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderBottom: '1px solid var(--border-subtle)',
        }}
        role="tablist"
        aria-label="Bot 详情主视图"
      >
        {TABS.map(({ key, label, icon: Icon }) => {
          const active = activeTab === key;
          return (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => onChangeTab(key)}
              className={`relative inline-flex items-center ${compactTabs ? 'gap-1 px-2 text-[12px]' : 'gap-1.5 px-2.5 text-xs'} py-2.5 font-medium whitespace-nowrap shrink-0 cursor-pointer transition-colors`}
              style={{
                color: active ? 'var(--accent-primary)' : 'var(--text-secondary)',
              }}
            >
              <Icon size={compactTabs ? 12 : 13} />
              {label}
              {active && (
                <span
                  className="absolute left-2 right-2 bottom-0 h-[2px] rounded-full"
                  style={{ backgroundColor: 'var(--accent-primary)' }}
                />
              )}
            </button>
          );
        })}
      </nav>

      <div className="flex-1 overflow-y-auto p-4 pb-16 @container">
        {!isDetailReady || !detail ? (
          <div className="flex items-center justify-center py-12 gap-2 text-xs" style={{ color: 'var(--text-muted)' }}>
            <Loader2 size={15} className="animate-spin" />
            正在读取 {bot.name} 只读观测数据...
          </div>
        ) : (
          <div key={bot.id}>
            {activeTab === 'live' && (
              <LiveSessionTab
                bot={bot}
                liveSession={detail.liveSession}
                subagentTree={detail.subagentTree}
                windowActivity={windowActivity}
                definitionError={detail.config.definitionError}
                onJumpToTrace={(traceId) => onJumpToTrace(traceId, { sourceTab: 'live' })}
                onInspectSubagent={onInspectSubagent}
                onOpenConfigTab={() => onChangeTab('config')}
              />
            )}
            {activeTab === 'history' && (
              <HistoryAndTraceTab
                botId={bot.id}
                history={detail.history}
                traces={detail.traces}
                traceSummary={detail.traceSummary}
                subagentTree={detail.subagentTree}
                submissions={detail.submissions}
                traceFocusIntent={traceFocusIntent}
                traceReturnContext={traceReturnContext}
                subagentFocusIntent={subagentFocusIntent}
                subagentCameFromLive={subagentCameFromLive}
                onConsumeTraceFocusIntent={onConsumeTraceFocusIntent}
                onConsumeSubagentFocusIntent={onConsumeSubagentFocusIntent}
                onReturnFromTrace={onReturnFromTrace}
                onReturnFromSubagentToLive={onReturnFromSubagentToLive}
              />
            )}
            {activeTab === 'tokens' && (
              <TokensAnalyticsTab
                scope="bot"
                bot={bot}
                botMetric={detail.tokenUsage}
                globalMetric={globalTokenUsage}
                hosts={allHosts}
                bots={allBots}
                allowScopeSwitch
                compactLayout={!fullWidth}
                onSelectBotFromGlobal={onSelectBot}
              />
            )}
            {activeTab === 'config' && <ReadonlyConfigTab config={detail.config} />}
            {activeTab === 'messages' && (
              <MessagesAndEventsTab
                bot={bot}
                interBotMessages={detail.interBotMessages}
                allInterBotMessages={allInterBotMessages}
                channelPlaces={detail.channelPlaces}
                channelMessages={detail.channelMessages}
                filterIntent={messageFilterIntent}
                compactLayout={!fullWidth}
                onConsumeFilterIntent={onConsumeMessageFilterIntent}
                onJumpToTrace={(traceId, sourceSubTab, ownerBotId) =>
                  onJumpToTrace(traceId, {
                    sourceTab: 'messages',
                    sourceSubTab,
                    ownerBotId,
                  })
                }
              />
            )}
          </div>
        )}
      </div>
    </section>
  );
}

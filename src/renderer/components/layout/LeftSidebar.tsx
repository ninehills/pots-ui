import { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, PanelLeftClose, PanelLeftOpen, Search, Server } from 'lucide-react';
import type { Bot, BotRuntimeStatus, Host, PrimaryViewMode } from '../../types/pots';
import { getContextUsageMetrics } from '../../utils/format';
import { resolveHostCollectionPresentation } from '../../utils/hostCollection';
import { StatusDot } from '../common/StatusBadge';

interface LeftSidebarProps {
  readonly hosts: readonly Host[];
  readonly bots: readonly Bot[];
  readonly selectedBotId: string | null;
  readonly viewMode: PrimaryViewMode;
  readonly statusFilter: BotRuntimeStatus | 'all';
  readonly collapsed: boolean;
  readonly widthPx: number;
  readonly onToggleCollapse: () => void;
  readonly onSelectBot: (botId: string) => void;
  readonly onChangeStatusFilter: (status: BotRuntimeStatus | 'all') => void;
}

const STATUS_FILTER_OPTIONS: readonly { readonly value: BotRuntimeStatus | 'all'; readonly label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'working', label: '运行' },
  { value: 'waiting', label: '等待' },
  { value: 'idle', label: '休眠' },
  { value: 'error', label: '异常' },
  { value: 'offline', label: '离线' },
];

function getBotAbbreviation(name: string, hostId: string): string {
  const parts = name.split(/[-_]+/).filter(Boolean);
  if (parts.length >= 2 && parts[1] !== hostId) {
    return `${parts[0][0] ?? ''}${parts[1][0] ?? ''}`.toUpperCase();
  }
  return (parts[0] ?? name).slice(0, 2).toUpperCase();
}

function getHostRailLabel(alias: string): string {
  const firstSegment = alias.split(/[-_]+/)[0] ?? alias;
  return firstSegment.slice(0, 3).toLowerCase();
}

export function LeftSidebar({
  hosts,
  bots,
  selectedBotId,
  viewMode,
  statusFilter,
  collapsed,
  widthPx,
  onToggleCollapse,
  onSelectBot,
  onChangeStatusFilter,
}: LeftSidebarProps) {
  const [query, setQuery] = useState('');
  const [collapsedHostIds, setCollapsedHostIds] = useState<ReadonlySet<string>>(new Set());

  const botsByHost = useMemo(() => {
    const map = new Map<string, Bot[]>();
    for (const host of hosts) {
      map.set(host.id, []);
    }
    for (const bot of bots) {
      const list = map.get(bot.hostId);
      if (list) list.push(bot);
    }
    return map;
  }, [hosts, bots]);

  const filteredBotsByHost = useMemo(() => {
    const q = query.trim().toLowerCase();
    const map = new Map<string, Bot[]>();
    for (const host of hosts) {
      map.set(host.id, []);
    }
    for (const bot of bots) {
      if (statusFilter !== 'all' && bot.status !== statusFilter) continue;
      if (q && !bot.name.toLowerCase().includes(q) && !bot.model.toLowerCase().includes(q)) continue;
      const list = map.get(bot.hostId);
      if (list) list.push(bot);
    }
    return map;
  }, [hosts, bots, query, statusFilter]);

  const toggleHost = (hostId: string) => {
    setCollapsedHostIds((prev) => {
      const next = new Set(prev);
      if (next.has(hostId)) {
        next.delete(hostId);
      } else {
        next.add(hostId);
      }
      return next;
    });
  };

  if (collapsed) {
    return (
      <aside
        className="w-[48px] shrink-0 h-full flex flex-col items-center py-2 gap-2 select-none overflow-y-auto no-scrollbar"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderRight: '1px solid var(--border-subtle)',
        }}
        aria-label="Bot 紧凑导航轨"
      >
        <button
          type="button"
          onClick={onToggleCollapse}
          className="w-8 h-8 rounded-md flex items-center justify-center shrink-0 hover:opacity-80 cursor-pointer"
          style={{
            backgroundColor: 'var(--bg-surface-subtle)',
            border: '1px solid var(--border-subtle)',
            color: 'var(--text-secondary)',
          }}
          title="展开主机与 Bot 目录树"
          aria-label="展开主机与 Bot 目录树"
        >
          <PanelLeftOpen size={15} />
        </button>

        <div className="flex flex-col items-center gap-2 w-full px-1">
          {hosts.map((host) => {
            const hostBots = botsByHost.get(host.id) ?? [];
            const collection = resolveHostCollectionPresentation(host);
            if (hostBots.length === 0 && !collection.isError) return null;
            return (
              <div key={host.id} className="w-full flex flex-col items-center gap-1">
                <div
                  className="w-full text-center font-mono-tech text-[9px] font-semibold leading-none py-0.5 rounded"
                  style={{
                    backgroundColor: collection.isError
                      ? 'var(--status-error-bg)'
                      : collection.isDegraded
                        ? 'var(--status-waiting-bg)'
                        : 'var(--bg-surface-subtle)',
                    color: collection.isError
                      ? 'var(--status-error)'
                      : collection.isDegraded
                        ? 'var(--status-waiting)'
                        : 'var(--text-muted)',
                  }}
                  title={
                    collection.isError
                      ? `主机 ${host.alias} 采集失败：${collection.tooltip}`
                      : collection.isDegraded
                        ? `主机 ${host.alias} 同步异常（缓存 ${hostBots.length} Bots）：${collection.tooltip}`
                        : `主机 ${host.alias} (${hostBots.length} Bots)`
                  }
                >
                  {getHostRailLabel(host.alias)}
                </div>
                {hostBots.map((bot) => {
                  const isSelected = viewMode === 'topology' && bot.id === selectedBotId;
                  const dimmed = statusFilter !== 'all' && bot.status !== statusFilter;
                  return (
                    <button
                      key={bot.id}
                      type="button"
                      onClick={() => onSelectBot(bot.id)}
                      className="group w-8 h-8 rounded-md flex flex-col items-center justify-center gap-0.5 cursor-pointer transition-all"
                      style={{
                        backgroundColor: isSelected ? 'var(--accent-subtle)' : 'transparent',
                        border: isSelected ? '1px solid var(--accent-primary)' : '1px solid transparent',
                        opacity: dimmed ? 0.3 : 1,
                      }}
                      title={`${bot.name} (${host.alias}) · ${bot.model}`}
                    >
                      <StatusDot status={bot.status} size={7} />
                      <span
                        className="font-mono-tech text-[9px] font-semibold uppercase leading-none"
                        style={{ color: isSelected ? 'var(--accent-primary)' : 'var(--text-secondary)' }}
                      >
                        {getBotAbbreviation(bot.name, bot.hostId)}
                      </span>
                    </button>
                  );
                })}
              </div>
            );
          })}
        </div>
      </aside>
    );
  }

  return (
    <aside
      className="shrink-0 h-full flex flex-col select-none"
      style={{
        width: widthPx,
        backgroundColor: 'var(--bg-surface)',
        borderRight: '1px solid var(--border-subtle)',
      }}
      aria-label="主机与 Bot 目录树"
    >
      <div
        className="px-3 py-2.5 flex items-center justify-between gap-2 shrink-0"
        style={{ borderBottom: '1px solid var(--border-subtle)' }}
      >
        <span className="text-xs font-semibold tracking-wide" style={{ color: 'var(--text-primary)' }}>
          主机与 Bot 目录
        </span>
        <button
          type="button"
          onClick={onToggleCollapse}
          className="rounded p-1 hover:opacity-80 cursor-pointer"
          style={{ color: 'var(--text-secondary)' }}
          title="折叠目录树"
          aria-label="折叠目录树"
        >
          <PanelLeftClose size={15} />
        </button>
      </div>

      <div className="p-2.5 space-y-2 shrink-0" style={{ borderBottom: '1px solid var(--border-subtle)' }}>
        <div
          className="flex items-center gap-1.5 rounded-md px-2 py-1.5"
          style={{
            backgroundColor: 'var(--bg-surface-subtle)',
            border: '1px solid var(--border-default)',
          }}
        >
          <Search size={13} style={{ color: 'var(--text-muted)' }} className="shrink-0" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="检索 Bot 名称或模型..."
            aria-label="检索 Bot 名称或模型"
            className="w-full bg-transparent text-xs outline-none"
            style={{ color: 'var(--text-primary)' }}
          />
        </div>

        <div className="grid grid-cols-3 gap-1">
          {STATUS_FILTER_OPTIONS.map((opt) => {
            const active = statusFilter === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                onClick={() => onChangeStatusFilter(opt.value)}
                className="rounded px-1.5 py-0.5 text-[11px] font-medium text-center cursor-pointer transition-colors"
                style={{
                  backgroundColor: active ? 'var(--accent-subtle)' : 'var(--bg-surface-subtle)',
                  color: active ? 'var(--accent-primary)' : 'var(--text-secondary)',
                  border: active ? '1px solid var(--accent-primary)' : '1px solid var(--border-subtle)',
                }}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-2 space-y-2">
        {hosts.map((host) => {
          const hostBots = filteredBotsByHost.get(host.id) ?? [];
          const isCollapsed = collapsedHostIds.has(host.id);
          const collection = resolveHostCollectionPresentation(host);
          return (
            <div key={host.id} data-host-collection-status={collection.status}>
              <button
                type="button"
                onClick={() => toggleHost(host.id)}
                className="w-full flex items-center justify-between gap-1.5 rounded-md px-1.5 py-1 text-left cursor-pointer hover:opacity-90"
                style={{ color: 'var(--text-secondary)' }}
                title={collection.isError || collection.isDegraded ? collection.tooltip : undefined}
              >
                <span className="flex items-center gap-1 min-w-0">
                  {isCollapsed ? <ChevronRight size={13} className="shrink-0" /> : <ChevronDown size={13} className="shrink-0" />}
                  {collection.isError ? (
                    <span
                      className="w-2 h-2 rounded-full shrink-0"
                      style={{ backgroundColor: 'var(--status-error)' }}
                      aria-hidden="true"
                    />
                  ) : (
                    <Server size={12} className="shrink-0" />
                  )}
                  <span className="font-mono-tech text-xs font-semibold ellipsis-line" style={{ color: 'var(--text-primary)' }}>
                    {host.alias}
                  </span>
                  <span className="text-[10px] shrink-0" style={{ color: 'var(--text-muted)' }}>
                    {host.connectionMode === 'local' ? '本机' : 'SSH'}
                  </span>
                </span>
                {collection.isError ? (
                  <span
                    className="text-[10px] font-medium px-1.5 py-0.5 rounded shrink-0"
                    style={{
                      backgroundColor: 'var(--status-error-bg)',
                      color: 'var(--status-error)',
                    }}
                    title={collection.tooltip}
                  >
                    采集失败
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 shrink-0">
                    {collection.isDegraded && (
                      <span
                        className="text-[10px] font-medium px-1 py-0.5 rounded leading-none shrink-0"
                        style={{
                          backgroundColor: 'var(--status-waiting-bg)',
                          color: 'var(--status-waiting)',
                        }}
                        title={collection.tooltip}
                      >
                        同步异常
                      </span>
                    )}
                    <span
                      className="font-mono-tech text-[10px] px-1.5 py-0.5 rounded shrink-0"
                      style={{
                        backgroundColor: 'var(--bg-surface-subtle)',
                        color: 'var(--text-secondary)',
                      }}
                    >
                      {hostBots.length}
                    </span>
                  </span>
                )}
              </button>

              {!isCollapsed && (
                <div className="mt-1 space-y-0.5 pl-2">
                  {hostBots.length === 0 ? (
                    collection.isError ? (
                      <div
                        className="rounded-md px-2 py-1.5 text-[11px] leading-snug"
                        style={{
                          backgroundColor: 'var(--status-error-bg)',
                          border: '1px solid var(--status-error)',
                          color: 'var(--status-error)',
                        }}
                        title={collection.tooltip}
                      >
                        采集失败：{collection.summary}
                      </div>
                    ) : (
                      <div className="px-2 py-1 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        无匹配 Bot
                      </div>
                    )
                  ) : (
                    hostBots.map((bot) => {
                      const isSelected = viewMode === 'topology' && bot.id === selectedBotId;
                      const { percentRounded, barColor } = getContextUsageMetrics(
                        bot.context.usedTokens,
                        bot.context.windowTokens,
                      );
                      const pctColor = percentRounded >= 75 ? barColor : 'var(--text-secondary)';
                      return (
                        <button
                          key={bot.id}
                          type="button"
                          onClick={() => onSelectBot(bot.id)}
                          className="group w-full flex items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left cursor-pointer transition-colors"
                          style={{
                            backgroundColor: isSelected ? 'var(--accent-subtle)' : 'transparent',
                            border: isSelected ? '1px solid var(--accent-primary)' : '1px solid transparent',
                          }}
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <StatusDot status={bot.status} size={7} />
                            <div className="min-w-0">
                              <div
                                className="font-mono-tech text-xs font-medium ellipsis-line"
                                style={{ color: isSelected ? 'var(--accent-primary)' : 'var(--text-primary)' }}
                                title={bot.name}
                              >
                                {bot.name}
                              </div>
                              <div
                                className="font-mono-tech text-[10px] ellipsis-line"
                                style={{ color: 'var(--text-muted)' }}
                                title={bot.model}
                              >
                                {bot.model}
                              </div>
                            </div>
                          </div>
                          <span
                            className="font-mono-tech text-[10px] shrink-0"
                            style={{ color: pctColor }}
                            title="上下文窗口占用率"
                          >
                            {Math.round(percentRounded)}%
                          </span>
                        </button>
                      );
                    })
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </aside>
  );
}
